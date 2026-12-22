#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const DEFAULT_ENV_FILE = path.join(ROOT_DIR, 'apps', 'api', '.env');

/**
 * Normalizes a Colab / vLLM / OpenAI-compatible base URL so it always ends cleanly with `/v1`.
 */
export function normalizeOpenAiBaseUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    throw new Error('Missing URL. Usage: npm run llm:use-url -- https://<slug>.trycloudflare.com [model]');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid URL: "${trimmed}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Use http:// or https://.`);
  }
  parsed.search = '';
  parsed.hash = '';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = cleanPath.endsWith('/v1') ? cleanPath : `${cleanPath}/v1`;
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Updates `.env` key/value pairs in place while preserving existing comments, blank lines,
 * and unrelated keys such as `LLM_FALLBACK_URL` and `LLM_TIMEOUT_MS`.
 */
export function updateEnvContent(existingContent, updates) {
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  const remaining = new Map(
    Object.entries(updates).filter(([, value]) => typeof value === 'string' && value.length > 0),
  );

  const out = lines.map((line) => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!match) return line;
    const key = match[1];
    if (!remaining.has(key)) return line;
    const nextVal = remaining.get(key);
    remaining.delete(key);
    return `${key}=${nextVal}`;
  });

  if (remaining.size > 0) {
    if (out.length > 0 && out[out.length - 1] !== '') out.push('');
    for (const [key, value] of remaining.entries()) {
      out.push(`${key}=${value}`);
    }
  }

  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

export function readEnvValue(content, key) {
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (match?.[1] === key) {
      return match[2].replace(/^['"]|['"]$/g, '').trim();
    }
  }
  return '';
}

export function parseCliArgs(argv) {
  const positional = [];
  let apiKey;
  let envFile = DEFAULT_ENV_FILE;
  let probe = true;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--api-key' && argv[i + 1]) {
      apiKey = argv[++i];
    } else if (arg.startsWith('--api-key=')) {
      apiKey = arg.slice('--api-key='.length);
    } else if (arg === '--target-env' && argv[i + 1]) {
      envFile = path.resolve(argv[++i]);
    } else if (arg.startsWith('--target-env=')) {
      envFile = path.resolve(arg.slice('--target-env='.length));
    } else if (arg === '--no-probe') {
      probe = false;
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }

  return {
    help,
    rawUrl: positional[0] ?? '',
    model: positional[1],
    apiKey,
    envFile,
    probe,
  };
}

async function probeModelsEndpoint(baseUrl, apiKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: { authorization: `Bearer ${apiKey || 'local'}` },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, models: [] };
    }
    const payload = await res.json().catch(() => null);
    const models = Array.isArray(payload?.data)
      ? payload.data.map((m) => String(m?.id ?? '')).filter(Boolean)
      : [];
    return { ok: true, status: res.status, models };
  } catch {
    return { ok: false, status: 0, models: [] };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      'Usage: npm run llm:use-url -- <url> [model] [--api-key <token>] [--target-env <path>] [--no-probe]',
    );
    return;
  }
  const baseUrl = normalizeOpenAiBaseUrl(args.rawUrl);
  const prev = fs.existsSync(args.envFile) ? fs.readFileSync(args.envFile, 'utf8') : '';

  const effectiveModel = args.model?.trim() || readEnvValue(prev, 'LLM_MODEL') || 'Qwen/Qwen2.5-Coder-7B-Instruct-AWQ';
  const effectiveKey = args.apiKey?.trim() || readEnvValue(prev, 'LLM_API_KEY') || 'colab-local';

  const updated = updateEnvContent(prev, {
    LLM_PROVIDER: 'openai',
    LLM_BASE_URL: baseUrl,
    LLM_MODEL: effectiveModel,
    LLM_API_KEY: effectiveKey,
  });

  fs.mkdirSync(path.dirname(args.envFile), { recursive: true });
  fs.writeFileSync(args.envFile, updated, 'utf8');

  console.log(`Updated ${path.relative(ROOT_DIR, args.envFile) || args.envFile}:`);
  console.log(`  LLM_PROVIDER=openai`);
  console.log(`  LLM_BASE_URL=${baseUrl}`);
  console.log(`  LLM_MODEL=${effectiveModel}`);
  if (args.apiKey) {
    console.log(`  LLM_API_KEY=(updated)`);
  }

  if (args.probe) {
    const check = await probeModelsEndpoint(baseUrl, effectiveKey);
    if (check.ok) {
      console.log(`Verified live endpoint (${check.models.join(', ') || 'HTTP 200'}). Ready to run \`npm run dev\`.`);
    } else {
      console.warn(
        `Saved configuration, but GET ${baseUrl}/models returned HTTP ${check.status || 'network error'}. ` +
          `Make sure Colab Step 4 is running and check your token.`,
      );
    }
  }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
