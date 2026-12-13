import { Node, Project, SyntaxKind, ts } from 'ts-morph';

export const AST_MAX_LEN = 192;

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
  '<Loop>',
  '<StatusErr>',
  '<StatusOk>',
  '<ResJson>',
  '<ResSend>',
  '<ResEnd>',
  '<DbRead>',
  '<DbWrite>',
  '<DbDelete>',
  '<DbTx>',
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

const DB_READ_RE = /\b(select|findMany|findUnique|findFirst|findOne|find|query|getById)\b|\.from\(/i;
const DB_WRITE_RE = /\b(insert|create|update|upsert|save|createMany|updateMany|set)\b|INSERT\s+INTO|UPDATE\s+/i;
const DB_DEL_RE = /\b(delete|deleteMany|remove|destroy|findByIdAndDelete|findOneAndDelete)\b|DELETE\s+FROM/i;
const DB_TX_RE = /\b(transaction|\$transaction|BEGIN|COMMIT)\b/i;
const AUTH_PROV_RE = /\b(getAuth|clerkMiddleware|currentUser|getServerSession|getToken|supabase\.auth\.getUser|requireAuth|jwtVerify)\b/;
const HASH_RE = /\b(bcrypt\.hash|bcryptjs\.hash|argon2\.hash|scrypt)\b/;
const COMPARE_RE = /\b(bcrypt\.compare|bcryptjs\.compare|argon2\.verify)\b/;
const VALIDATE_RE = /\b(safeParse|parse|validate|zod|joi|yup)\b/i;

function semanticTagsForNode(node: Node): string[] {
  const tags: string[] = [];
  const txt = node.getText();

  if (Node.isAwaitExpression(node)) tags.push('<Await>');
  if (Node.isIfStatement(node)) {
    tags.push('<If>');
    if (node.getElseStatement()) tags.push('<Else>');
  }
  if (Node.isReturnStatement(node)) tags.push('<Return>');
  if (Node.isThrowStatement(node)) tags.push('<Throw>');
  if (Node.isTryStatement(node)) {
    tags.push('<Try>');
    if (node.getCatchClause()) tags.push('<Catch>');
  }
  if (Node.isForStatement(node) || Node.isForOfStatement(node) || Node.isWhileStatement(node)) tags.push('<Loop>');
  if (Node.isBlock(node) && node.getStatements().length === 0) tags.push('<EmptyBlock>');

  if (Node.isCallExpression(node)) {
    const callee = node.getExpression().getText();
    if (/\.status\(\s*(4\d\d|5\d\d)/.test(txt)) tags.push('<StatusErr>');
    if (/\.status\(\s*2\d\d/.test(txt) || /Response\.json/.test(callee)) tags.push('<StatusOk>');
    if (/\.json\b|Response\.json/.test(callee)) tags.push('<ResJson>');
    if (/\.send\b/.test(callee)) tags.push('<ResSend>');
    if (/\.end\b/.test(callee)) tags.push('<ResEnd>');
    if (callee === 'next') tags.push('<NextCall>');
    if (/\bjwt\.sign\b/.test(callee)) tags.push('<JwtSign>');
    if (/\b(jwt\.verify|jwtVerify|request\.jwtVerify)\b/.test(callee)) tags.push('<JwtVerify>');
    if (AUTH_PROV_RE.test(txt)) tags.push('<AuthProvider>');
    if (HASH_RE.test(callee)) tags.push('<HashPass>');
    if (COMPARE_RE.test(callee)) tags.push('<ComparePass>');
    if (VALIDATE_RE.test(callee)) tags.push('<Validation>');
    if (DB_TX_RE.test(txt)) tags.push('<DbTx>');
    if (DB_DEL_RE.test(txt)) tags.push('<DbDelete>');
    else if (DB_WRITE_RE.test(txt)) tags.push('<DbWrite>');
    else if (DB_READ_RE.test(txt)) tags.push('<DbRead>');
    if (/res\.(json|send)\s*\(\s*(\[\s*\]|\{\s*\})\s*\)/.test(txt)) tags.push('<MockLiteral>');
  }

  if (Node.isPropertyAccessExpression(node)) {
    if (/^req\.body\b/.test(txt)) tags.push('<ReqBody>');
    else if (/^req\.params\b/.test(txt)) tags.push('<ReqParams>');
    else if (/^req\.query\b/.test(txt)) tags.push('<ReqQuery>');
    else if (/^req\.headers\b/.test(txt)) tags.push('<ReqHeaders>');
    else if (/^req\.user\b|^session\.user\b/.test(txt)) tags.push('<ReqUser>');
    if (/user_?id|owner_?id/i.test(txt) && /req\.user|userId|session/i.test(node.getSourceFile().getFullText())) {
      tags.push('<OwnershipCheck>');
    }
  }

  return tags;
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

  const fullText = root.getText();
  if (/\/\/\s*(TODO|FIXME|MOCK|STUB)/i.test(fullText)) {
    tokens.push('<TodoComment>');
    depths.push(1);
  }
  if (/\basync\b/.test(fullText)) {
    tokens.push('<Async>');
    depths.push(1);
  }
  if (/\b(req\.user|userId|getAuth|jwt\.verify|getServerSession|supabase\.auth\.getUser)\b/.test(fullText) && /401|403|Unauthorized/i.test(fullText)) {
    tokens.push('<IdCheck>');
    depths.push(1);
  }

  const visit = (node: Node, depth: number) => {
    if (tokens.length >= AST_MAX_LEN) return;
    const clampedDepth = Math.min(depth, 15);
    const kindName = node.getKindName();
    if (AST_VOCAB[kindName] !== undefined) {
      tokens.push(kindName);
      depths.push(clampedDepth);
    }
    for (const tag of semanticTagsForNode(node)) {
      if (tokens.length >= AST_MAX_LEN) break;
      tokens.push(tag);
      depths.push(clampedDepth);
    }
    if (Node.isBinaryExpression(node) && /userId|user_id|ownerId/i.test(node.getText()) && tokens.length < AST_MAX_LEN) {
      tokens.push('<OwnershipCheck>');
      depths.push(clampedDepth);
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

  const tokenIds = new Array<number>(AST_MAX_LEN).fill(AST_VOCAB['<PAD>']!);
  const depthIds = new Array<number>(AST_MAX_LEN).fill(0);
  for (let i = 0; i < Math.min(tokens.length, AST_MAX_LEN); i++) {
    tokenIds[i] = AST_VOCAB[tokens[i]!] ?? AST_VOCAB['<UNK>']!;
    depthIds[i] = depths[i] ?? 0;
  }

  return { tokenIds, depthIds, tokens };
}
