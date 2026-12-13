import { Node, Project, SyntaxKind } from 'ts-morph';
import { joinPaths, normalizePath } from '../normalize.js';
import type { ProjectFiles } from '../types.js';
import type { EndpointFacts, RouteFact } from './endpoints.js';
import { evaluateGuard, judgeMiddlewareNode, type GuardVerdict } from './guards.js';
import { createModuleResolver, createTsProject } from './ts-project.js';

const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);

/**
 * Extracts routes and auth hooks from Fastify applications:
 *   - `fastify.get('/path', { preHandler }, handler)` or `fastify.get('/path', handler)`
 *   - `fastify.route({ method, url, preHandler, handler })`
 *   - `fastify.register(plugin, { prefix: '/api' })`
 *   - `fastify.addHook('onRequest' | 'preHandler', fn)`
 */
export function extractFastifyEndpoints(files: ProjectFiles, existingProject?: Project): EndpointFacts {
  const project = existingProject ?? createTsProject(files);
  const resolveModule = createModuleResolver(project, files);

  const routes: RouteFact[] = [];
  let unresolved = 0;
  let sawApp = false;

  const isFastifyInit = (text: string) =>
    text === 'fastify' || text === 'Fastify' || /^require\(\s*['"]fastify['"]\s*\)$/.test(text);

  const instanceNames = new Map<string, Set<string>>();
  for (const sf of project.getSourceFiles()) {
    const names = new Set<string>();
    for (const vd of sf.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
      const init = vd.getInitializer();
      if (init && Node.isCallExpression(init) && isFastifyInit(init.getExpression().getText())) {
        names.add(vd.getName());
        sawApp = true;
      }
    }
    if (names.size > 0) instanceNames.set(sf.getFilePath(), names);
  }

  const readStringProp = (obj: Node, prop: string): string | null => {
    if (!Node.isObjectLiteralExpression(obj)) return null;
    const p = obj.getProperty(prop);
    if (!p || !Node.isPropertyAssignment(p)) return null;
    const init = p.getInitializer();
    return init && (Node.isStringLiteral(init) || Node.isNoSubstitutionTemplateLiteral(init))
      ? init.getLiteralText()
      : null;
  };

  const readNodeProp = (obj: Node, prop: string): Node | undefined => {
    if (!Node.isObjectLiteralExpression(obj)) return undefined;
    const p = obj.getProperty(prop);
    if (!p) return undefined;
    if (Node.isPropertyAssignment(p)) return p.getInitializer();
    if (Node.isMethodDeclaration(p)) return p;
    return undefined;
  };

  const hooksFromOptions = (opts: Node | undefined): Node[] => {
    if (!opts || !Node.isObjectLiteralExpression(opts)) return [];
    const out: Node[] = [];
    for (const hookName of ['preHandler', 'onRequest', 'preValidation']) {
      const node = readNodeProp(opts, hookName);
      if (!node) continue;
      if (Node.isArrayLiteralExpression(node)) out.push(...node.getElements());
      else out.push(node);
    }
    return out;
  };

  const collectFromFile = (filePath: string, targetNames: Set<string>, prefix: string, inheritedHooks: Node[], visited: Set<string>) => {
    if (visited.has(`${filePath}::${prefix}`)) return;
    visited.add(`${filePath}::${prefix}`);
    const sf = project.getSourceFile(filePath);
    if (!sf) return;

    const activeHooks = [...inheritedHooks];
    const calls = sf.getDescendantsOfKind(SyntaxKind.CallExpression).sort((a, b) => a.getStart() - b.getStart());

    for (const call of calls) {
      const callee = call.getExpression();
      if (!Node.isPropertyAccessExpression(callee)) continue;
      const recv = callee.getExpression();
      if (!Node.isIdentifier(recv) || !targetNames.has(recv.getText())) continue;

      const method = callee.getName();
      const args = call.getArguments();
      const line = call.getStartLineNumber();

      if (method === 'addHook' && args.length >= 2) {
        const hookName = args[0]!;
        if ((Node.isStringLiteral(hookName) || Node.isNoSubstitutionTemplateLiteral(hookName)) && /^(onRequest|preHandler|preValidation)$/.test(hookName.getLiteralText())) {
          activeHooks.push(args[1]!);
        }
        continue;
      }

      if (method === 'register' && args.length >= 1) {
        const pluginArg = args[0]!;
        const opts = args[1];
        const subPrefix = opts ? (readStringProp(opts, 'prefix') ?? '') : '';
        const combinedPrefix = joinPaths(prefix, subPrefix);
        if (Node.isIdentifier(pluginArg)) {
          // Check imported plugin file
          const imp = sf.getImportDeclarations().find((i) =>
            i.getDefaultImport()?.getText() === pluginArg.getText() ||
            i.getNamedImports().some((n) => (n.getAliasNode()?.getText() ?? n.getName()) === pluginArg.getText()),
          );
          if (imp) {
            const targetFile = resolveModule(filePath, imp.getModuleSpecifierValue());
            const targetSf = targetFile ? project.getSourceFile(targetFile) : undefined;
            if (targetFile && targetSf) {
              const fnParamNames = new Set<string>();
              for (const fn of targetSf.getDescendantsOfKind(SyntaxKind.FunctionDeclaration)) {
                const first = fn.getParameters()[0]?.getName();
                if (first) fnParamNames.add(first);
              }
              for (const fn of targetSf.getDescendantsOfKind(SyntaxKind.ArrowFunction)) {
                const first = fn.getParameters()[0]?.getName();
                if (first) fnParamNames.add(first);
              }
              if (fnParamNames.size > 0) {
                collectFromFile(targetFile, fnParamNames, combinedPrefix === '/' ? '' : combinedPrefix, activeHooks, visited);
              }
            }
          }
        }
        continue;
      }

      if (method === 'route' && args.length >= 1 && Node.isObjectLiteralExpression(args[0]!)) {
        const obj = args[0]!;
        const url = readStringProp(obj, 'url');
        const methodVal = readStringProp(obj, 'method');
        if (!url || !methodVal) {
          unresolved++;
          continue;
        }
        const routeHooks = [...activeHooks, ...hooksFromOptions(obj)];
        const handler = readNodeProp(obj, 'handler');
        const guard: GuardVerdict = evaluateGuard(routeHooks, handler);
        const full = joinPaths(prefix, url);
        routes.push({
          method: methodVal.toUpperCase(),
          path: full,
          display: full,
          file: filePath.replace(/^\//, ''),
          line,
          mounted: true,
          guard,
          confidence: 'high',
        });
        continue;
      }

      if (METHODS.has(method) && args.length >= 2) {
        const pathArg = args[0]!;
        if (!Node.isStringLiteral(pathArg) && !Node.isNoSubstitutionTemplateLiteral(pathArg)) {
          unresolved++;
          continue;
        }
        const rawPath = pathArg.getLiteralText();
        const hasOpts = args.length >= 3 && Node.isObjectLiteralExpression(args[1]!);
        const opts = hasOpts ? args[1] : undefined;
        const handler = args[args.length - 1];
        const routeHooks = [...activeHooks, ...hooksFromOptions(opts)];
        const guard = evaluateGuard(routeHooks, handler);
        const full = joinPaths(prefix, rawPath);
        routes.push({
          method: method.toUpperCase(),
          path: full,
          display: '/' + [prefix.replace(/^\/+/, ''), rawPath.replace(/^\/+/, '')].filter(Boolean).join('/'),
          file: filePath.replace(/^\//, ''),
          line,
          mounted: true,
          guard,
          confidence: 'high',
        });
      }
    }
  };

  const visited = new Set<string>();
  for (const [filePath, names] of instanceNames) {
    collectFromFile(filePath, names, '', [], visited);
  }

  // Fallback check if any plugin exports fastify.get without top-level fastify()
  if (!sawApp) {
    for (const sf of project.getSourceFiles()) {
      for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const callee = call.getExpression();
        if (Node.isPropertyAccessExpression(callee) && METHODS.has(callee.getName()) && callee.getExpression().getText() === 'fastify') {
          const arg = call.getArguments()[0];
          if (arg && Node.isStringLiteral(arg)) {
            const p = normalizePath(arg.getLiteralText());
            const guard = judgeMiddlewareNode(call.getArguments()[call.getArguments().length - 1]!);
            routes.push({
              method: callee.getName().toUpperCase(),
              path: p,
              display: p,
              file: sf.getFilePath().replace(/^\//, ''),
              line: call.getStartLineNumber(),
              mounted: true,
              guard,
              confidence: 'medium',
            });
          }
        }
      }
    }
  }

  return { routes, unresolved, sawApp: sawApp || routes.length > 0, sawRouter: false };
}
