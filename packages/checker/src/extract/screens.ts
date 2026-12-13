import { Node, Project, SyntaxKind } from 'ts-morph';
import { normalizePath } from '../normalize.js';
import type { ProjectFiles } from '../types.js';
import { createTsProject } from './ts-project.js';

export interface ScreenFact {
  /** Normalized route path like /checkout or /products */
  path: string;
  file: string;
  line: number;
  apiCalls: string[];
}

export interface ScreenFacts {
  routes: ScreenFact[];
  /** Normalized screen name key (e.g. `orders`, `product-list`) -> screen component fact. */
  componentNames: Map<string, ScreenFact>;
  allApiCalls: Set<string>;
  hasFrontend: boolean;
}

const API_CALL_RE = /(?:fetch|axios\.(?:get|post|put|patch|delete))\s*\(\s*[`'"]([^`'"]+)[`'"]/g;
const NEXT_APP_RE = /^(?:(?:frontend|web|client|apps\/[^/]+)\/)?(?:src\/)?app(?:\/(.+))?\/page\.(tsx|jsx|ts|js)$/i;
const NEXT_PAGES_RE = /^(?:(?:frontend|web|client|apps\/[^/]+)\/)?(?:src\/)?pages\/(.+)\.(tsx|jsx|ts|js)$/i;
const SCREEN_MODULE_RE = /(?:^|\/)(?:pages|components\/screens)\/([A-Za-z0-9_-]+)\.(tsx|jsx|ts|js)$/i;
const SCREEN_SUFFIX_RE = /(?:Page|View|Screen)$/i;

/**
 * Normalizes a screen or route name (camelCase, PascalCase, spaces, underscores, or route segments)
 * into a lowercase kebab-case lookup key such as `orders` or `product-list`.
 */
export function normalizeScreenName(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Strips trailing `Page` / `View` / `Screen` suffixes when a stem remains. */
export function stripScreenSuffix(raw: string): string {
  const trimmed = raw.trim();
  const stripped = trimmed.replace(SCREEN_SUFFIX_RE, '').trim();
  return stripped || trimmed;
}

function extractApiCallsFromText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(API_CALL_RE)) {
    const raw = m[1]!;
    if (raw.startsWith('/')) out.push(normalizePath(raw));
  }
  return out;
}

function nextSegmentsToRoute(segments: string[]): string {
  const segs = segments.filter((s) => s && !(s.startsWith('(') && s.endsWith(')')));
  return normalizePath('/' + segs.map((s) => (s.startsWith('[') ? ':param' : s)).join('/'));
}

function detectRoutingContext(files: ProjectFiles): { usesNext: boolean; usesReactRouter: boolean } {
  let usesNext = false;
  let usesReactRouter = false;

  for (const [path, text] of Object.entries(files)) {
    if (path === 'package.json' || path.endsWith('/package.json')) {
      try {
        const json = JSON.parse(text) as Record<string, unknown>;
        for (const section of ['dependencies', 'devDependencies']) {
          const block = json[section];
          if (!block || typeof block !== 'object') continue;
          if ('next' in block) usesNext = true;
          if ('react-router' in block || 'react-router-dom' in block) usesReactRouter = true;
        }
      } catch {
        // Ignore malformed package.json while scanning routing hints.
      }
      continue;
    }

    if (
      NEXT_APP_RE.test(path) ||
      /^(?:(?:frontend|web|client|apps\/[^/]+)\/)?(?:src\/)?app\/.+\/route\.(ts|tsx|js|jsx|mjs)$/i.test(path) ||
      /(?:^|\/)next\.config\./i.test(path) ||
      /from\s+['"]next(?:\/|['"])/.test(text)
    ) {
      usesNext = true;
    }
    if (/react-router/.test(text) || /<Route\b/.test(text)) {
      usesReactRouter = true;
    }
  }

  return { usesNext, usesReactRouter };
}

/**
 * Extracts frontend screens from Next.js App/Pages Router (`page.tsx`, `pages/*.tsx`),
 * React Router (`<Route path="...">`), and BuildX/React screen modules
 * (`pages/*Page.tsx`, `components/screens/*View.tsx`).
 */
export function extractScreens(files: ProjectFiles, existingProject?: Project): ScreenFacts {
  const project = existingProject ?? createTsProject(files);
  const routes: ScreenFact[] = [];
  const componentNames = new Map<string, ScreenFact>();
  const allApiCalls = new Set<string>();
  let hasFrontend = false;
  const { usesNext, usesReactRouter } = detectRoutingContext(files);

  const pushRoute = (fact: ScreenFact) => {
    if (!routes.some((r) => r.path === fact.path)) {
      routes.push(fact);
    }
  };

  for (const sf of project.getSourceFiles()) {
    const file = sf.getFilePath().replace(/^\//, '');
    const text = sf.getFullText();

    if (/\.(tsx|jsx)$/i.test(file) || /react-router|next\//i.test(text)) {
      hasFrontend = true;
    }

    const apiCalls = extractApiCallsFromText(text);
    for (const call of apiCalls) {
      allApiCalls.add(call);
    }

    // 1. Next.js App Router: (monorepo-root/)?(src/)?app/.../page.tsx
    const nextApp = file.match(NEXT_APP_RE);
    if (nextApp) {
      hasFrontend = true;
      const routePath = nextSegmentsToRoute((nextApp[1] ?? '').split('/'));
      pushRoute({ path: routePath, file, line: 1, apiCalls });
      continue;
    }

    // 2. Next.js Pages Router: (monorepo-root/)?(src/)?pages/.../*.tsx
    const nextPages = file.match(NEXT_PAGES_RE);
    if (nextPages) {
      const sub = nextPages[1]!;
      const segs = sub.split('/').filter(Boolean);
      const base = segs[segs.length - 1] ?? '';
      const isApiRoute = segs.length > 1 && /^api$/i.test(segs[0]!);
      const isSpecialNextFile = /^_(?:app|document|error)$/i.test(base);
      if (isApiRoute || isSpecialNextFile) {
        continue;
      }

      // React/BuildX component modules in `pages/` (e.g. OrdersPage.tsx) are indexed in
      // `componentNames` rather than treated as literal Next.js file-based routes.
      const hasScreenSuffix = SCREEN_SUFFIX_RE.test(base) && !/^(?:page|view|screen)$/i.test(base);
      const isPascalComponent = /^[A-Z]/.test(base) && !usesNext;
      const isFileBasedPagesRoute = !hasScreenSuffix && !isPascalComponent && !(usesReactRouter && !usesNext);
      if (isFileBasedPagesRoute) {
        hasFrontend = true;
        const cleaned = [...segs];
        if (cleaned[cleaned.length - 1]?.toLowerCase() === 'index') cleaned.pop();
        const routePath = nextSegmentsToRoute(cleaned);
        pushRoute({ path: routePath, file, line: 1, apiCalls });
      }
    }

    // 3. BuildX / React screen modules: pages/<Name>.tsx or components/screens/<Name>.tsx
    const screenMod = file.match(SCREEN_MODULE_RE);
    if (screenMod) {
      const rawName = screenMod[1]!;
      if (!/^_(?:app|document|error)$/i.test(rawName)) {
        hasFrontend = true;
        const key = normalizeScreenName(stripScreenSuffix(rawName));
        if (key) {
          const routePath = key === 'home' || key === 'index' ? '/' : `/${key}`;
          if (!componentNames.has(key)) {
            componentNames.set(key, { path: routePath, file, line: 1, apiCalls });
          }
        }
      }
    }

    // 4. React Router <Route path="/checkout" ... />
    for (const jsx of [...sf.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement), ...sf.getDescendantsOfKind(SyntaxKind.JsxOpeningElement)]) {
      if (jsx.getTagNameNode().getText() !== 'Route') continue;
      hasFrontend = true;
      const pathAttr = jsx.getAttribute('path');
      if (!pathAttr || !Node.isJsxAttribute(pathAttr)) continue;
      const init = pathAttr.getInitializer();
      if (init && Node.isStringLiteral(init)) {
        routes.push({
          path: normalizePath(init.getLiteralText()),
          file,
          line: jsx.getStartLineNumber(),
          apiCalls,
        });
      }
    }
  }

  return { routes, componentNames, allApiCalls, hasFrontend };
}
