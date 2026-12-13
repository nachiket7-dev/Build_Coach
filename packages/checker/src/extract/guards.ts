import { Node } from 'ts-morph';
import type { ProjectFiles } from '../types.js';

export interface GuardVerdict {
  /** verified: the middleware checks a token or provider session. name: it only looks like a login check by its name. */
  kind: 'verified' | 'name' | 'none';
  via?: string;
}

export const VERIFY_RE =
  /\bjwt\.verify\s*\(|\bjwtVerify\s*\(|\brequest\.jwtVerify\s*\(|\bverify\s*\(\s*[\w.]+\s*,\s*[\w.'"`$]+|\bgetAuth\s*\(|\bclerkMiddleware\s*\(|\bgetServerSession\s*\(|\bgetToken\s*\(|\bsupabase\.auth\.getUser\s*\(/;

export const AUTH_NAME_RE = /(auth|jwt|token|protect|guard|session|login|signedin|requireAuth|clerk|withAuth)/i;

const PROVIDER_CALL_RE = /(expressjwt|express-jwt|requireAuth|clerkMiddleware|withAuth)/i;

/**
 * Inspects a middleware AST node (inline arrow/function, identifier, or call expression)
 * and resolves its declaration to determine whether it verifies authentication.
 */
export function judgeMiddlewareNode(node: Node): GuardVerdict {
  const label = node.getText().slice(0, 40);
  if (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) {
    return VERIFY_RE.test(node.getText()) ? { kind: 'verified', via: 'inline function' } : { kind: 'none' };
  }
  const calleeOrSelf = Node.isCallExpression(node) ? node.getExpression() : node;
  const nameText = calleeOrSelf.getText();
  const texts: string[] = [];
  const symbol = calleeOrSelf.getSymbol();
  const aliased = symbol ? (symbol.isAlias() ? (symbol.getAliasedSymbol() ?? symbol) : symbol) : undefined;
  for (const d of aliased?.getDeclarations() ?? []) texts.push(d.getText().slice(0, 6000));
  if (texts.some((t) => VERIFY_RE.test(t))) return { kind: 'verified', via: nameText.slice(0, 40) };
  if (texts.length === 0 && PROVIDER_CALL_RE.test(nameText)) return { kind: 'verified', via: nameText.slice(0, 40) };
  if (AUTH_NAME_RE.test(nameText)) return { kind: 'name', via: nameText.slice(0, 40) || label };
  return { kind: 'none' };
}

export function evaluateGuard(middleware: Node[], handler: Node | undefined): GuardVerdict {
  let best: GuardVerdict = { kind: 'none' };
  for (const mw of middleware) {
    const verdict = judgeMiddlewareNode(mw);
    if (verdict.kind === 'verified') return verdict;
    if (verdict.kind === 'name' && best.kind === 'none') best = verdict;
  }
  if (handler && (Node.isArrowFunction(handler) || Node.isFunctionExpression(handler)) && VERIFY_RE.test(handler.getText())) {
    return { kind: 'verified', via: 'inline check in the handler' };
  }
  return best;
}

export function hasPasswordHashing(files: ProjectFiles): boolean {
  const re = /\b(bcrypt|bcryptjs|argon2|scrypt)\b/i;
  return Object.entries(files).some(([p, text]) => /\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(p) && re.test(text));
}
