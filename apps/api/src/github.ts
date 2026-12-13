import { UploadRejected } from './zip.js';

export interface GitHubRepoRef {
  owner: string;
  repo: string;
  ref?: string;
}

const SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/;
const REF_RE = /^[A-Za-z0-9_./-]{1,120}$/;

/**
 * Parses a GitHub repository URL into owner, repo, and optional branch/tag.
 * Only accepts github.com HTTPS URLs or owner/repo shorthand to prevent SSRF.
 */
export function parseGitHubRepo(input: string, refOverride?: string): GitHubRepoRef {
  const trimmed = input.trim();
  if (!trimmed) throw new UploadRejected('Enter a GitHub repository URL, like https://github.com/owner/repo.');

  let owner = '';
  let repo = '';
  let parsedRef: string | undefined;

  if (/^[^/\s]+\/[^/\s]+$/.test(trimmed)) {
    const [o, r] = trimmed.split('/');
    owner = o ?? '';
    repo = (r ?? '').replace(/\.git$/i, '');
  } else {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new UploadRejected('That does not look like a valid GitHub URL.');
    }
    if (url.protocol !== 'https:' || (url.hostname !== 'github.com' && url.hostname !== 'www.github.com')) {
      throw new UploadRejected('Only https://github.com repositories are supported.');
    }
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length < 2) {
      throw new UploadRejected('Include both the owner and repository name, like https://github.com/owner/repo.');
    }
    owner = parts[0] ?? '';
    repo = (parts[1] ?? '').replace(/\.git$/i, '');
    if (parts[2] === 'tree' && parts[3]) parsedRef = parts.slice(3).join('/');
  }

  if (!SEGMENT.test(owner) || !SEGMENT.test(repo) || owner === '.' || owner === '..' || repo === '.' || repo === '..') {
    throw new UploadRejected('The GitHub owner or repository name contains invalid characters.');
  }

  const ref = refOverride?.trim() || parsedRef;
  if (ref && (!REF_RE.test(ref) || ref.includes('..'))) {
    throw new UploadRejected('The branch or tag name is not valid.');
  }

  return ref ? { owner, repo, ref } : { owner, repo };
}

/**
 * Downloads a GitHub repository archive ZIP into memory, enforcing maxBytes and timeoutMs.
 */
export async function fetchGitHubZip(
  repoInput: string,
  options: { ref?: string | undefined; maxBytes: number; timeoutMs?: number; token?: string | undefined },
): Promise<Buffer> {
  const { owner, repo, ref } = parseGitHubRepo(repoInput, options.ref);
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/zipball/${ref ? encodeURIComponent(ref) : ''}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);

  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'build-coach',
    };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;

    const res = await fetch(endpoint, { headers, signal: controller.signal, redirect: 'follow' });
    if (res.status === 404) {
      throw new UploadRejected('That GitHub repository or branch was not found. Make sure it is public and spelled right.');
    }
    if (res.status === 403 || res.status === 429) {
      throw new UploadRejected('GitHub is temporarily limiting downloads. Try again in a few minutes or upload a ZIP instead.');
    }
    if (!res.ok) {
      throw new UploadRejected(`Could not download from GitHub (status ${res.status}).`);
    }

    const lenHeader = res.headers.get('content-length');
    if (lenHeader && Number(lenHeader) > options.maxBytes) {
      const mb = Math.round(options.maxBytes / 1024 / 1024);
      throw new UploadRejected(`That repository archive is larger than ${mb} MB. Upload a smaller ZIP without large assets.`);
    }

    if (!res.body) throw new UploadRejected('GitHub returned an empty response.');
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > options.maxBytes) {
          await reader.cancel();
          const mb = Math.round(options.maxBytes / 1024 / 1024);
          throw new UploadRejected(`That repository archive is larger than ${mb} MB. Upload a smaller ZIP without large assets.`);
        }
        chunks.push(value);
      }
    }

    return Buffer.concat(chunks.map((c) => Buffer.from(c)));
  } catch (err) {
    if (err instanceof UploadRejected) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new UploadRejected('Downloading from GitHub took too long. Try again or upload a ZIP.');
    }
    throw new UploadRejected('Could not reach GitHub. Check your connection or upload a ZIP instead.');
  } finally {
    clearTimeout(timer);
  }
}
