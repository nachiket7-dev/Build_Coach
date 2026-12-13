import { Node, Project, SyntaxKind } from 'ts-morph';
import { normalizePath } from '../normalize.js';
import type { ProjectFiles } from '../types.js';
import type { EndpointFacts, RouteFact } from './endpoints.js';
import { AUTH_NAME_RE, VERIFY_RE, type GuardVerdict } from './guards.js';
import { createTsProject } from './ts-project.js';

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

function nextSegmentsToRoute(segments: string[]): string {
  const mapped = segments
    .filter((s) => !(s.startsWith('(') && s.endsWith(')'))) // strip (route-groups)
    .map((s) => {
      if (s.startsWith('[') && s.endsWith(']')) return ':param';
      return s;
    });
  return normalizePath('/' + mapped.join('/'));
}

function guardFromText(text: string): GuardVerdict {
  if (VERIFY_RE.test(text) || /\bauth\s*\(\s*\)|\bcurrentUser\s*\(\s*\)|\brequireAuth\b/.test(text)) {
    return { kind: 'verified', via: 'route handler auth check' };
  }
  if (AUTH_NAME_RE.test(text)) {
    return { kind: 'name', via: 'auth helper in handler' };
  }
  return { kind: 'none' };
}

/**
 * Extracts API routes from Next.js App Router (`app/.../route.ts`) and
 * Pages Router (`pages/api/.../*.ts`). Checks Next.js `middleware.ts` and
 * handler bodies for authentication guards.
 */
export function extractNextEndpoints(files: ProjectFiles, existingProject?: Project): EndpointFacts {
  const project = existingProject ?? createTsProject(files);
  const routes: RouteFact[] = [];
  let sawApp = false;

  // Check middleware.ts for global/matcher auth protection.
  const mwFile = Object.entries(files).find(([p]) => /(^|\/)middleware\.(ts|js|mjs)$/i.test(p));
  const mwHasAuth = mwFile ? (VERIFY_RE.test(mwFile[1]) || /clerkMiddleware|withAuth/.test(mwFile[1])) : false;
  const mwMatcherAll = mwFile ? /\/api\//.test(mwFile[1]) : false;

  for (const sf of project.getSourceFiles()) {
    const filePath = sf.getFilePath().replace(/^\//, '');

    // 1. App Router: (monorepo-root/)?(src/)?app/.../route.(ts|js|tsx|jsx|mjs)
    const appMatch = filePath.match(/^(?:(?:frontend|web|client|apps\/[^/]+)\/)?(?:src\/)?app\/(.+)\/route\.(ts|tsx|js|jsx|mjs)$/i);
    if (appMatch) {
      sawApp = true;
      const routePath = nextSegmentsToRoute(appMatch[1]!.split('/'));
      const fullText = sf.getFullText();

      for (const fn of sf.getFunctions()) {
        const name = fn.getName();
        if (!name || !HTTP_METHODS.has(name) || !fn.isExported()) continue;
        const guard = mwHasAuth && mwMatcherAll ? { kind: 'verified' as const, via: 'middleware' } : guardFromText(fn.getText());
        routes.push({
          method: name,
          path: routePath,
          display: routePath,
          file: filePath,
          line: fn.getStartLineNumber(),
          mounted: true,
          guard,
          confidence: 'high',
        });
      }
      for (const vs of sf.getVariableStatements()) {
        if (!vs.isExported()) continue;
        for (const decl of vs.getDeclarations()) {
          const name = decl.getName();
          if (!HTTP_METHODS.has(name)) continue;
          const guard = mwHasAuth && mwMatcherAll ? { kind: 'verified' as const, via: 'middleware' } : guardFromText(decl.getText() || fullText);
          routes.push({
            method: name,
            path: routePath,
            display: routePath,
            file: filePath,
            line: decl.getStartLineNumber(),
            mounted: true,
            guard,
            confidence: 'high',
          });
        }
      }
      continue;
    }

    // 2. Pages Router: (monorepo-root/)?(src/)?pages/api/.../*.ts
    const pagesMatch = filePath.match(/^(?:(?:frontend|web|client|apps\/[^/]+)\/)?(?:src\/)?pages\/api\/(.+)\.(ts|tsx|js|jsx|mjs)$/i);
    if (pagesMatch) {
      sawApp = true;
      const rawSegs = ['api', ...pagesMatch[1]!.split('/')];
      if (rawSegs[rawSegs.length - 1] === 'index') rawSegs.pop();
      const routePath = nextSegmentsToRoute(rawSegs);
      const text = sf.getFullText();
      const guard = mwHasAuth && mwMatcherAll ? { kind: 'verified' as const, via: 'middleware' } : guardFromText(text);

      const detectedMethods = new Set<string>();
      for (const lit of sf.getDescendantsOfKind(SyntaxKind.StringLiteral)) {
        const val = lit.getLiteralText().toUpperCase();
        if (HTTP_METHODS.has(val)) detectedMethods.add(val);
      }
      if (detectedMethods.size === 0) {
        // Default handler without explicit req.method check
        routes.push({
          method: 'GET',
          path: routePath,
          display: routePath,
          file: filePath,
          line: 1,
          mounted: true,
          guard,
          confidence: 'medium',
        });
      } else {
        for (const m of detectedMethods) {
          routes.push({
            method: m,
            path: routePath,
            display: routePath,
            file: filePath,
            line: 1,
            mounted: true,
            guard,
            confidence: 'medium',
          });
        }
      }
    }
  }

  return { routes, unresolved: 0, sawApp: sawApp || routes.length > 0, sawRouter: false };
}
