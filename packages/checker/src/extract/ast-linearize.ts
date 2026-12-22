import { Node, Project, SyntaxKind, ts } from 'ts-morph';

export const AST_MAX_LEN = 256;

export const AST_TOKENS = [
  '<PAD>',
  '<UNK>',
  '<CLS>',
  '<Route>',
  '<Middleware>',
  '<Async>',
  '<Await>',
  '<If>',
  '<Else>',
  '<Return>',
  '<Throw>',
  '<Try>',
  '<Catch>',
  '<SilentCatch>',
  '<Loop>',
  '<StatusErr>',
  '<StatusOk>',
  '<ResJson>',
  '<ResSend>',
  '<ResEnd>',
  '<DbRead>',
  '<DbCreate>',
  '<DbUpdate>',
  '<DbDelete>',
  '<DbTx>',
  '<SqlQuery>',
  '<JwtSign>',
  '<JwtVerify>',
  '<AuthProvider>',
  '<HashPass>',
  '<ComparePass>',
  '<ReqBody>',
  '<ReqParams>',
  '<ReqQuery>',
  '<ReqHeaders>',
  '<ReqUser>',
  '<NextCall>',
  '<EmptyBlock>',
  '<MockLiteral>',
  '<TodoComment>',
  '<Validation>',
  '<IdCheck>',
  '<OwnershipCheck>',
  // Core TS syntax tokens
  'FunctionDeclaration',
  'ArrowFunction',
  'FunctionExpression',
  'Block',
  'VariableStatement',
  'VariableDeclaration',
  'CallExpression',
  'PropertyAccessExpression',
  'BinaryExpression',
  'PrefixUnaryExpression',
  'ConditionalExpression',
  'ObjectLiteralExpression',
  'ArrayLiteralExpression',
  'StringLiteral',
  'NumericLiteral',
  'BooleanLiteral',
  'NullKeyword',
  'AwaitExpression',
  'ReturnStatement',
  'IfStatement',
  'ThrowStatement',
  'TryStatement',
  'ForStatement',
  'SwitchStatement',
  'CaseClause',
  'NewExpression',
] as const;

export const AST_VOCAB: Record<string, number> = Object.fromEntries(AST_TOKENS.map((t, i) => [t, i]));

export interface LinearizedAst {
  tokenIds: number[];
  depthIds: number[];
  tokens: string[];
}

const DB_TX_CALLEE_RE = /(?:^|\.)(?:transaction|\$transaction)$/i;
const DB_DEL_CALLEE_RE = /(?:^|\.)(?:delete|deleteMany|remove|destroy|findByIdAndDelete|findOneAndDelete|findOneAndRemove)$/i;
const DB_CREATE_CALLEE_RE = /(?:^|\.)(?:insert|create|createMany|insertMany|save|insertOne)$/i;
const DB_UPDATE_CALLEE_RE = /(?:^|\.)(?:update|updateMany|upsert|findByIdAndUpdate|findOneAndUpdate|updateOne|findByIdAndReplace)$/i;
const DB_READ_CALLEE_RE = /(?:^|\.)(?:select|findMany|findUnique|findFirst|findOne|find|findById|findAll|getById|count)$/i;
const SQL_RUNNER_RE = /(?:^|\.)(?:query|execute|\$queryRaw|\$executeRaw|raw)$/i;
const SQL_TAG_RE = /(?:^|\.)(?:sql|tx)$/i;
const ROUTE_METHOD_RE = /\.(?:get|post|put|patch|delete|all|route)$/i;
const NEXT_ROUTE_NAME_RE = /^(?:GET|POST|PUT|PATCH|DELETE)$/;
const AUTH_PROV_RE = /^(?:auth|getAuth|clerkMiddleware|currentUser|getServerSession|getToken|requireAuth|requireSession|authenticate|supabase\.auth\.getUser)$/;
const MIDDLEWARE_IDENT_RE = /\b(?:requireAuth|requireSession|authenticate|checkAuth|verifyToken|protect)\b/;
const HASH_RE = /\b(?:bcrypt\.hash|bcryptjs\.hash|argon2\.hash|scrypt)\b/;
const COMPARE_RE = /\b(?:bcrypt\.compare|bcryptjs\.compare|argon2\.verify)\b/;
const VALIDATE_RE = /\b(?:safeParse|parse|validate|zod|joi|yup)\b/i;
const RESPONSE_CALLEE_RE = /(?:\.json|\.send|Response\.json)$/i;
const MOCK_VAR_NAME_RE = /(?:mock|fake|dummy|sample|stub|placeholder)/i;

function sqlOpTag(sqlText: string): '<DbDelete>' | '<DbCreate>' | '<DbUpdate>' | '<DbRead>' | null {
  if (/\bDELETE\s+FROM\b/i.test(sqlText)) return '<DbDelete>';
  if (/\bINSERT\s+INTO\b/i.test(sqlText)) return '<DbCreate>';
  if (/\bUPDATE\s+[A-Za-z_"]/i.test(sqlText)) return '<DbUpdate>';
  if (/\bSELECT\b/i.test(sqlText)) return '<DbRead>';
  return null;
}

function isEmptyLiteralExpr(node: Node): boolean {
  if (Node.isArrayLiteralExpression(node)) return node.getElements().length === 0;
  if (Node.isObjectLiteralExpression(node)) return node.getProperties().length === 0;
  return false;
}

const sharedTempProject = new Project({
  useInMemoryFileSystem: true,
  skipAddingFilesFromTsConfig: true,
  compilerOptions: { allowJs: true, target: ts.ScriptTarget.ES2022, types: [] },
});

/**
 * Linearizes a TypeScript/JavaScript route handler or middleware AST into a bounded
 * token-ID + AST-depth sequence for the from-scratch AST-Transformer verifier.
 */
export function linearizeHandlerAst(codeOrNode: string | Node): LinearizedAst {
  let root: Node;
  if (typeof codeOrNode === 'string') {
    const sf = sharedTempProject.createSourceFile('/__snippet__.ts', codeOrNode, { overwrite: true });
    root = sf;
  } else {
    root = codeOrNode;
  }

  const tokens: string[] = ['<CLS>'];
  const depths: number[] = [0];

  const pushToken = (tok: string, depth: number) => {
    if (tokens.length < AST_MAX_LEN) {
      tokens.push(tok);
      depths.push(depth);
    }
  };

  const fullText = root.getText();
  const hasUserContext = /\b(?:req\.user|request\.user|session\.user|userId|getAuth|auth\(|jwt\.verify|jwtVerify|getServerSession|supabase\.auth\.getUser)\b/.test(fullText);

  if (/\/\/\s*(?:TODO|FIXME|MOCK|STUB)/i.test(fullText)) {
    pushToken('<TodoComment>', 1);
  }
  if (/\basync\b/.test(fullText)) {
    pushToken('<Async>', 1);
  }
  if (hasUserContext && /401|403|Unauthorized|Forbidden/i.test(fullText)) {
    pushToken('<IdCheck>', 1);
  }

  let sawDbOp = false;
  const literalDeclNames = new Set<string>();
  const deferredMockCandidates: number[] = [];

  const visit = (node: Node, depth: number) => {
    if (tokens.length >= AST_MAX_LEN) return;
    const clampedDepth = Math.min(depth, 15);
    const kindName = node.getKindName();
    if (AST_VOCAB[kindName] !== undefined) {
      pushToken(kindName, clampedDepth);
    }

    if (Node.isVariableDeclaration(node)) {
      const init = node.getInitializer();
      if (init && (Node.isArrayLiteralExpression(init) || Node.isObjectLiteralExpression(init))) {
        literalDeclNames.add(node.getName());
      }
    }

    if (Node.isFunctionDeclaration(node)) {
      const fnName = node.getName() ?? '';
      if (NEXT_ROUTE_NAME_RE.test(fnName)) {
        pushToken('<Route>', clampedDepth);
      }
      for (const p of node.getParameters()) {
        if (/\bparams\b/.test(p.getText())) {
          pushToken('<ReqParams>', clampedDepth);
        }
      }
    }

    if (Node.isAwaitExpression(node)) pushToken('<Await>', clampedDepth);
    if (Node.isIfStatement(node)) {
      pushToken('<If>', clampedDepth);
      if (node.getElseStatement()) pushToken('<Else>', clampedDepth);
    }
    if (Node.isReturnStatement(node)) pushToken('<Return>', clampedDepth);
    if (Node.isThrowStatement(node)) pushToken('<Throw>', clampedDepth);
    if (Node.isTryStatement(node)) {
      pushToken('<Try>', clampedDepth);
      if (node.getCatchClause()) pushToken('<Catch>', clampedDepth);
    }
    if (Node.isCatchClause(node)) {
      const bodyText = node.getBlock().getText();
      const stmts = node.getBlock().getStatements();
      const propagatesOrErrors =
        stmts.some((s) => Node.isThrowStatement(s)) ||
        /\.status\(\s*(?:4\d\d|5\d\d)|\.code\(\s*(?:4\d\d|5\d\d)|status\s*:\s*(?:4\d\d|5\d\d)|throw\b/i.test(bodyText);
      if (stmts.length === 0 || !propagatesOrErrors) {
        pushToken('<SilentCatch>', clampedDepth);
      }
    }
    if (Node.isForStatement(node) || Node.isForOfStatement(node) || Node.isWhileStatement(node)) {
      pushToken('<Loop>', clampedDepth);
    }
    if (Node.isBlock(node) && node.getStatements().length === 0) {
      pushToken('<EmptyBlock>', clampedDepth);
    }

    if (Node.isTaggedTemplateExpression(node)) {
      const tagName = node.getTag().getText();
      if (SQL_TAG_RE.test(tagName)) {
        pushToken('<SqlQuery>', clampedDepth);
        const op = sqlOpTag(node.getTemplate().getText());
        if (op) {
          pushToken(op, clampedDepth);
          sawDbOp = true;
        }
      }
    }

    if (Node.isCallExpression(node)) {
      const callee = node.getExpression().getText();
      const args = node.getArguments();
      const txt = node.getText();

      if (ROUTE_METHOD_RE.test(callee)) {
        pushToken('<Route>', clampedDepth);
        if (args.length >= 2 && args.some((a) => MIDDLEWARE_IDENT_RE.test(a.getText()) || /preHandler/i.test(a.getText()))) {
          pushToken('<Middleware>', clampedDepth);
          pushToken('<AuthProvider>', clampedDepth);
        }
      } else if (/\.use$/i.test(callee)) {
        pushToken('<Middleware>', clampedDepth);
      }

      if (/\.(?:status|code)\(\s*(?:4\d\d|5\d\d)/.test(callee + '(' + (args[0]?.getText() ?? ''))) {
        pushToken('<StatusErr>', clampedDepth);
      } else if (/\.(?:status|code)\(\s*2\d\d/.test(callee + '(' + (args[0]?.getText() ?? ''))) {
        pushToken('<StatusOk>', clampedDepth);
      }

      if (/(?:NextResponse|Response)\.json$/i.test(callee)) {
        const optsText = args[1]?.getText() ?? '';
        if (/status\s*:\s*(?:4\d\d|5\d\d)/.test(optsText)) pushToken('<StatusErr>', clampedDepth);
        else if (/status\s*:\s*2\d\d/.test(optsText)) pushToken('<StatusOk>', clampedDepth);
      }

      if (/\.json\b|Response\.json$/i.test(callee)) pushToken('<ResJson>', clampedDepth);
      if (/\.send\b/.test(callee)) pushToken('<ResSend>', clampedDepth);
      if (/\.end\b/.test(callee)) pushToken('<ResEnd>', clampedDepth);
      if (/^(?:req|request)\.json$/i.test(callee)) pushToken('<ReqBody>', clampedDepth);
      if (callee === 'next') {
        pushToken('<NextCall>', clampedDepth);
        pushToken('<Middleware>', clampedDepth);
      }

      if (/\bjwt\.sign$/i.test(callee)) pushToken('<JwtSign>', clampedDepth);
      if (/\b(?:jwt\.verify|jwtVerify|request\.jwtVerify|req\.jwtVerify)$/i.test(callee)) {
        pushToken('<JwtVerify>', clampedDepth);
      }
      if (AUTH_PROV_RE.test(callee)) pushToken('<AuthProvider>', clampedDepth);
      if (HASH_RE.test(callee)) pushToken('<HashPass>', clampedDepth);
      if (COMPARE_RE.test(callee)) pushToken('<ComparePass>', clampedDepth);
      if (VALIDATE_RE.test(callee)) pushToken('<Validation>', clampedDepth);

      if (DB_TX_CALLEE_RE.test(callee)) {
        pushToken('<DbTx>', clampedDepth);
        sawDbOp = true;
      }
      if (DB_DEL_CALLEE_RE.test(callee)) {
        pushToken('<DbDelete>', clampedDepth);
        sawDbOp = true;
      } else if (DB_CREATE_CALLEE_RE.test(callee)) {
        pushToken('<DbCreate>', clampedDepth);
        sawDbOp = true;
      } else if (DB_UPDATE_CALLEE_RE.test(callee)) {
        pushToken('<DbUpdate>', clampedDepth);
        sawDbOp = true;
      } else if (DB_READ_CALLEE_RE.test(callee)) {
        pushToken('<DbRead>', clampedDepth);
        sawDbOp = true;
      } else if (SQL_RUNNER_RE.test(callee)) {
        pushToken('<SqlQuery>', clampedDepth);
        const op = sqlOpTag(args[0]?.getText() ?? '');
        if (op) {
          pushToken(op, clampedDepth);
          sawDbOp = true;
        }
      }

      if (/res\.(?:json|send)\s*\(\s*(?:\[\s*\]|\{\s*\})\s*\)/.test(txt)) {
        pushToken('<MockLiteral>', clampedDepth);
      } else if (RESPONSE_CALLEE_RE.test(callee) && args[0]) {
        const firstArg = args[0];
        if (isEmptyLiteralExpr(firstArg)) {
          pushToken('<MockLiteral>', clampedDepth);
        } else if (
          Node.isArrayLiteralExpression(firstArg) ||
          Node.isObjectLiteralExpression(firstArg) ||
          (Node.isIdentifier(firstArg) && (literalDeclNames.has(firstArg.getText()) || MOCK_VAR_NAME_RE.test(firstArg.getText())))
        ) {
          deferredMockCandidates.push(clampedDepth);
        }
      }
    }

    if (Node.isPropertyAccessExpression(node)) {
      const txt = node.getText();
      if (/^(?:req|request)\.body\b/.test(txt)) pushToken('<ReqBody>', clampedDepth);
      else if (/^(?:req|request)\.params\b|^params\./.test(txt)) pushToken('<ReqParams>', clampedDepth);
      else if (/^(?:req|request)\.query\b|\.searchParams\b/.test(txt)) pushToken('<ReqQuery>', clampedDepth);
      else if (/^(?:req|request)\.headers\b/.test(txt)) pushToken('<ReqHeaders>', clampedDepth);
      else if (/^(?:req|request)\.user\b|^session\.user\b/.test(txt)) pushToken('<ReqUser>', clampedDepth);
      if (/user_?id|owner_?id/i.test(txt) && /req\.user|request\.user|userId|session/i.test(fullText)) {
        pushToken('<OwnershipCheck>', clampedDepth);
      }
    }

    if (Node.isBinaryExpression(node) && /userId|user_id|ownerId|owner_id/i.test(node.getText())) {
      pushToken('<OwnershipCheck>', clampedDepth);
    }

    for (const child of node.getChildren()) {
      if (child.getKind() === SyntaxKind.SyntaxList) {
        for (const grand of child.getChildren()) visit(grand, depth + 1);
      } else {
        visit(child, depth + 1);
      }
      if (tokens.length >= AST_MAX_LEN) break;
    }
  };

  visit(root, 1);

  if (!sawDbOp && deferredMockCandidates.length > 0) {
    for (const d of deferredMockCandidates) {
      if (tokens.length < AST_MAX_LEN) {
        pushToken('<MockLiteral>', d);
      } else {
        tokens[AST_MAX_LEN - 1] = '<MockLiteral>';
        depths[AST_MAX_LEN - 1] = d;
        break;
      }
    }
  }

  const tokenIds = new Array<number>(AST_MAX_LEN).fill(AST_VOCAB['<PAD>']!);
  const depthIds = new Array<number>(AST_MAX_LEN).fill(0);
  for (let i = 0; i < Math.min(tokens.length, AST_MAX_LEN); i++) {
    tokenIds[i] = AST_VOCAB[tokens[i]!] ?? AST_VOCAB['<UNK>']!;
    depthIds[i] = depths[i] ?? 0;
  }

  return { tokenIds, depthIds, tokens };
}
