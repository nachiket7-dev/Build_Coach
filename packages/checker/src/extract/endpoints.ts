import { Node, Project, SyntaxKind } from 'ts-morph';
import { joinPaths, normalizePath } from '../normalize.js';
import type { Confidence, ProjectFiles } from '../types.js';
import { evaluateGuard, type GuardVerdict } from './guards.js';
import { createModuleResolver, createTsProject } from './ts-project.js';

export type { GuardVerdict } from './guards.js';

/**
 * Reads Express code without running it. It finds:
 *   - apps (`express()`) and routers (`express.Router()`, `Router()`, `export default Router()`)
 *   - route calls (`router.get('/x', ...)`, `router.route('/x').get(...).post(...)`, `app.all(...)`)
 *   - mounts (`app.use('/api', router)`) across relative imports and tsconfig path aliases
 *   - the middleware that runs before each route, to spot login checks
 */

const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);
const MAX_MOUNT_DEPTH = 8;

export interface RouteFact {
  method: string;
  /** Full path, normalised for comparison. */
  path: string;
  /** The path as written in the code, joined across mounts. */
  display: string;
  file: string;
  line: number;
  /** False when the router is never mounted by an app we could see. */
  mounted: boolean;
  guard: GuardVerdict;
  confidence: Confidence;
}

export interface EndpointFacts {
  routes: RouteFact[];
  /** Route calls whose path could not be read (computed or dynamic). */
  unresolved: number;
  sawApp: boolean;
  sawRouter: boolean;
}

type Item =
  | { type: 'route'; pos: number; line: number; method: string; path: string | null; confidence: Confidence; args: Node[] }
  | { type: 'use'; pos: number; line: number; prefix: string | null; args: Node[] };

interface Decl {
  key: string;
  file: string;
  kind: 'app' | 'router';
  name: string;
  items: Item[];
}

interface MwEntry {
  prefix: string | null;
  node: Node;
}

const cleanPath = (p: string) => p.replace(/^\/+/, '');

function isExpressAppInit(callee: string): boolean {
  return callee === 'express' || /^require\(\s*['"]express['"]\s*\)$/.test(callee);
}

function isExpressRouterInit(callee: string): boolean {
  return callee === 'express.Router' || callee === 'Router' || /^require\(\s*['"]express['"]\s*\)\.Router$/.test(callee);
}

/** Walks `router.route('/x').get(...).post(...)` back to the `.route('/x')` call. */
function findChainedRouteTarget(
  expr: Node,
): { targetName: string; pathNode: Node } | null {
  let cur: Node = expr;
  while (Node.isCallExpression(cur)) {
    const innerCallee = cur.getExpression();
    if (!Node.isPropertyAccessExpression(innerCallee)) return null;
    const name = innerCallee.getName();
    const receiver = innerCallee.getExpression();
    if (name === 'route') {
      const pathNode = cur.getArguments()[0];
      if (Node.isIdentifier(receiver) && pathNode) {
        return { targetName: receiver.getText(), pathNode };
      }
      return null;
    }
    if (ROUTE_METHODS.has(name)) {
      cur = receiver;
      continue;
    }
    return null;
  }
  return null;
}

export function extractEndpoints(files: ProjectFiles, existingProject?: Project): EndpointFacts {
  const project = existingProject ?? createTsProject(files);
  const resolveModule = createModuleResolver(project, files);

  const decls = new Map<string, Decl>();
  const byFile = new Map<string, Decl[]>();
  const keyOf = (file: string, name: string) => `${file}::${name}`;

  const registerDecl = (file: string, kind: 'app' | 'router', name: string) => {
    const key = keyOf(file, name);
    if (decls.has(key)) return;
    const decl: Decl = { key, file, kind, name, items: [] };
    decls.set(key, decl);
    byFile.set(file, [...(byFile.get(file) ?? []), decl]);
  };

  // 1. Find apps and routers (variables + anonymous default exports).
  for (const sf of project.getSourceFiles()) {
    const filePath = sf.getFilePath();
    for (const vd of sf.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
      const init = vd.getInitializer();
      if (!init || !Node.isCallExpression(init)) continue;
      const callee = init.getExpression().getText();
      const kind = isExpressAppInit(callee) ? 'app' : isExpressRouterInit(callee) ? 'router' : null;
      if (!kind) continue;
      registerDecl(filePath, kind, vd.getName());
    }
    for (const exp of sf.getDescendantsOfKind(SyntaxKind.ExportAssignment)) {
      const inner = exp.getExpression();
      if (Node.isCallExpression(inner) && isExpressRouterInit(inner.getExpression().getText())) {
        registerDecl(filePath, 'router', 'default');
      }
    }
  }

  let unresolved = 0;

  // 2. Collect route calls (including chained .route()) and use() calls for each app or router.
  for (const sf of project.getSourceFiles()) {
    const filePath = sf.getFilePath();
    if (!byFile.has(filePath)) continue;
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      if (!Node.isPropertyAccessExpression(callee)) continue;
      const method = callee.getName();
      const target = callee.getExpression();
      const args = call.getArguments();
      const pos = call.getStart();
      const line = call.getStartLineNumber();

      if (Node.isIdentifier(target)) {
        const decl = decls.get(keyOf(filePath, target.getText()));
        if (!decl) continue;

        if (ROUTE_METHODS.has(method)) {
          if (args.length < 2) continue; // app.get('setting') is not a route
          const read = readPath(args[0]!);
          if (read === 'not-a-path') continue;
          if (read === null) {
            unresolved++;
            continue;
          }
          const methods = method === 'all' ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] : [method.toUpperCase()];
          for (const m of methods) {
            decl.items.push({ type: 'route', pos, line, method: m, path: read.value, confidence: read.confidence, args: args.slice(1) });
          }
        } else if (method === 'use') {
          const first = args[0];
          const prefix = first ? readPath(first) : null;
          if (prefix && prefix !== 'not-a-path') {
            decl.items.push({ type: 'use', pos, line, prefix: prefix.value, args: args.slice(1) });
          } else {
            decl.items.push({ type: 'use', pos, line, prefix: null, args });
          }
        }
      } else if (ROUTE_METHODS.has(method)) {
        const chained = findChainedRouteTarget(target);
        if (!chained) continue;
        const decl = decls.get(keyOf(filePath, chained.targetName));
        if (!decl || args.length < 1) continue;
        const read = readPath(chained.pathNode);
        if (read === 'not-a-path') continue;
        if (read === null) {
          unresolved++;
          continue;
        }
        const methods = method === 'all' ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] : [method.toUpperCase()];
        for (const m of methods) {
          decl.items.push({ type: 'route', pos, line, method: m, path: read.value, confidence: read.confidence, args });
        }
      }
    }
  }

  // 3. Resolving which router an expression points to.
  const routerInFile = (file: string, preferredName?: string): string | null => {
    const inFile = (byFile.get(file) ?? []).filter((d) => d.kind === 'router');
    if (inFile.length === 0) return null;
    if (preferredName) {
      const exact = inFile.find((d) => d.name === preferredName);
      if (exact) return exact.key;
    }
    if (inFile.length === 1) return inFile[0]!.key;
    const sf = project.getSourceFile(file);
    const text = sf?.getFullText() ?? '';
    for (const d of inFile) {
      if (d.name === 'default' || new RegExp(`(export\\s+default\\s+${d.name}\\b|module\\.exports\\s*=\\s*${d.name}\\b|export\\s*\\{[^}]*\\b${d.name}\\b)`).test(text)) {
        return d.key;
      }
    }
    return null;
  };

  const resolveRouterKey = (node: Node, depth = 0): string | null => {
    if (depth > 4) return null;
    const symbol = node.getSymbol();
    const target = symbol ? (symbol.isAlias() ? (symbol.getAliasedSymbol() ?? symbol) : symbol) : undefined;
    for (const d of target?.getDeclarations() ?? []) {
      if (Node.isVariableDeclaration(d)) {
        const direct = keyOf(d.getSourceFile().getFilePath(), d.getName());
        if (decls.has(direct)) return direct;
        const init = d.getInitializer();
        if (init && Node.isCallExpression(init) && init.getExpression().getText() === 'require') {
          const spec = init.getArguments()[0];
          if (spec && Node.isStringLiteral(spec)) {
            const file = resolveModule(d.getSourceFile().getFilePath(), spec.getLiteralText());
            const found = file ? routerInFile(file) : null;
            if (found) return found;
          }
        }
        if (init && Node.isIdentifier(init)) {
          const next = resolveRouterKey(init, depth + 1);
          if (next) return next;
        }
      } else if (Node.isExportAssignment(d)) {
        const direct = keyOf(d.getSourceFile().getFilePath(), 'default');
        if (decls.has(direct)) return direct;
        const next = resolveRouterKey(d.getExpression(), depth + 1);
        if (next) return next;
      }
    }
    // Fallback for imports the type checker could not follow (e.g. aliases or JS).
    if (Node.isIdentifier(node)) {
      const sf = node.getSourceFile();
      for (const imp of sf.getImportDeclarations()) {
        const isDefault = imp.getDefaultImport()?.getText() === node.getText();
        const named = imp.getNamedImports().find((n) => (n.getAliasNode()?.getText() ?? n.getName()) === node.getText());
        if (!isDefault && !named) continue;
        const file = resolveModule(sf.getFilePath(), imp.getModuleSpecifierValue());
        const found = file ? routerInFile(file, named?.getName()) : null;
        if (found) return found;
      }
    }
    return null;
  };

  // 4. Walk from each app through its mounts, building full paths.
  const routes: RouteFact[] = [];
  const visited = new Set<string>();

  const applies = (entryPrefix: string | null, localPath: string): boolean => {
    if (entryPrefix === null) return true;
    const p = normalizePath(entryPrefix);
    const l = normalizePath(localPath);
    return p === '/' || l === p || l.startsWith(p + '/');
  };

  const walk = (key: string, prefix: string, inherited: MwEntry[], mounted: boolean, stack: string[]) => {
    const decl = decls.get(key);
    if (!decl || stack.length > MAX_MOUNT_DEPTH || stack.includes(key)) return;
    visited.add(key);
    const active: MwEntry[] = [];

    for (const item of [...decl.items].sort((a, b) => a.pos - b.pos)) {
      if (item.type === 'use') {
        const routerArgs: string[] = [];
        const middleware: Node[] = [];
        for (const arg of item.args) {
          const resolved = resolveRouterKey(arg);
          if (resolved) routerArgs.push(resolved);
          else middleware.push(arg);
        }
        if (routerArgs.length === 0) {
          for (const node of middleware) active.push({ prefix: item.prefix, node });
          continue;
        }
        const here = item.prefix ?? '';
        const carried = [
          ...inherited,
          ...active.filter((m) => applies(m.prefix, here)),
          ...middleware.map((node) => ({ prefix: null, node })),
        ];
        for (const child of routerArgs) walk(child, joinPaths(prefix, here), carried, mounted, [...stack, key]);
        continue;
      }

      if (item.path === null) continue;
      const handler = item.args[item.args.length - 1];
      const routeMiddleware = item.args.slice(0, -1);
      const stackedMiddleware = [
        ...inherited.map((m) => m.node),
        ...active.filter((m) => applies(m.prefix, item.path ?? '')).map((m) => m.node),
        ...routeMiddleware,
      ];
      routes.push({
        method: item.method,
        path: joinPaths(prefix, item.path),
        display: '/' + [cleanPath(prefix), cleanPath(item.path)].filter(Boolean).join('/'),
        file: decl.file.replace(/^\//, ''),
        line: item.line,
        mounted,
        guard: evaluateGuard(stackedMiddleware, handler),
        confidence: mounted ? item.confidence : 'low',
      });
    }
  };

  const apps = [...decls.values()].filter((d) => d.kind === 'app');
  for (const app of apps) walk(app.key, '', [], true, []);
  for (const d of decls.values()) if (!visited.has(d.key)) walk(d.key, '', [], false, []);

  return {
    routes,
    unresolved,
    sawApp: apps.length > 0,
    sawRouter: [...decls.values()].some((d) => d.kind === 'router'),
  };
}

type PathRead = { value: string; confidence: Confidence } | null | 'not-a-path';

/** Reads a route path from a string literal, or a const string in the same file. */
function readPath(node: Node): PathRead {
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) {
    const value = node.getLiteralText();
    return value.startsWith('/') || value === '*' ? { value, confidence: 'high' } : 'not-a-path';
  }
  if (Node.isIdentifier(node)) {
    const decl = node.getSymbol()?.getValueDeclaration();
    if (decl && Node.isVariableDeclaration(decl)) {
      const init = decl.getInitializer();
      if (init && (Node.isStringLiteral(init) || Node.isNoSubstitutionTemplateLiteral(init))) {
        return { value: init.getLiteralText(), confidence: 'medium' };
      }
      if (init && (Node.isBinaryExpression(init) || Node.isTemplateExpression(init))) return null;
      return 'not-a-path';
    }
    return decl && Node.isFunctionDeclaration(decl) ? 'not-a-path' : null;
  }
  if (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) return 'not-a-path';
  return null;
}
