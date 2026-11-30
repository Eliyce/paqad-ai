import ts from 'typescript';

/** A bare product word: not .paqad, paqad-ai, paqad-<agent>, paqad@..., paqad_ or PAQAD_. */
export const BARE_PAQAD = /(?<![./\w$-])paqad(?![\w@-])/g;

/** Kept on purpose (NAME-3, DEC-3): the audit detail and the default plugin id. */
const EXEMPT_PHRASES = [/checks by paqad/g, /a product built on paqad/g];

/** Evidence, ledger and log writers keep the word paqad (NAME-3); they are not counted. */
export const EXEMPT_PATHS = [
  /(^|\/)hook-log\.mjs$/,
  /(^|\/)logging\//,
  /(^|\/)session-ledger\//,
  /(^|\/)rag-ledger\//,
  /(^|\/)feature-evidence\/(ledger|evidence)/,
  /(^|\/)evidence\//,
];

/**
 * The surfaces NAME-1 names. No bare word is allowed in their string literals, whatever
 * the baseline says. The defaults the readers fall back to are the only literals allowed.
 */
export const NAMED_SURFACES = [
  'src/core/constants/paqad-voice.ts',
  'src/adapters/shared/framework-fallback-clause.ts',
  'src/stage-evidence/narration-audit.ts',
  'src/bundle/current.ts',
  'runtime/hooks/agent-entry-gate.mjs',
  'runtime/hooks/agent-entry-prompt-gate.mjs',
  'runtime/hooks/capability-gate.mjs',
  'runtime/hooks/decision-pause-gate.mjs',
  'runtime/hooks/stage-agent-write-guard.mjs',
  'runtime/hooks/verification-completion.mjs',
  'runtime/hooks/lib/agent-entry-directive.mjs',
  'runtime/hooks/lib/agent-entry-sentinel.mjs',
  'runtime/hooks/lib/gate-failure.mjs',
  'runtime/hooks/lib/verdict-agreement.mjs',
  'runtime/hooks/lib/task-list.mjs',
  'runtime/claude-plugin/mod/band.ts',
];

/** Literals allowed on a named surface: the default name itself, as a whole literal. */
const NAMED_SURFACE_ALLOWED = new Set(['paqad']);

export interface LiteralHit {
  file: string;
  line: number;
  text: string;
}

function countBare(text: string): number {
  let cleaned = text;
  for (const phrase of EXEMPT_PHRASES) cleaned = cleaned.replace(phrase, '');
  return [...cleaned.matchAll(BARE_PAQAD)].length;
}

export function bareLiterals(file: string, source: string): LiteralHit[] {
  const kind = file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const hits: LiteralHit[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const text = node.text;
      const parent = node.parent;
      const isModule =
        parent !== undefined &&
        (ts.isImportDeclaration(parent) ||
          ts.isExportDeclaration(parent) ||
          ts.isCallExpression(parent)) &&
        /\.(m?js|ts)$/.test(text);
      const lines = source.split('\n');
      const startLine = tree.getLineAndCharacterOfPosition(node.getStart()).line;
      const marked = [startLine - 1, startLine - 2, startLine - 3].some((at) =>
        (lines[at] ?? '').includes('(NAME-3)'),
      );
      if (!isModule && !marked) {
        const count = countBare(text);
        const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        for (let i = 0; i < count; i += 1) hits.push({ file, line, text });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return hits;
}

export interface GuardResult {
  failures: string[];
  /** Files whose count fell: record these lower numbers in the baseline. */
  lower: Record<string, number>;
  counts: Record<string, number>;
}

export function checkDisplayNameGuard(
  files: readonly { path: string; text: string }[],
  baseline: Record<string, number>,
  namedSurfaces: readonly string[] = NAMED_SURFACES,
): GuardResult {
  const failures: string[] = [];
  const lower: Record<string, number> = {};
  const counts: Record<string, number> = {};
  for (const { path, text } of files) {
    if (EXEMPT_PATHS.some((pattern) => pattern.test(path))) continue;
    const hits = bareLiterals(path, text);
    if (namedSurfaces.includes(path)) {
      for (const hit of hits) {
        if (NAMED_SURFACE_ALLOWED.has(hit.text)) continue;
        failures.push(
          `${hit.file}:${hit.line} names paqad on a display-name surface: ${JSON.stringify(hit.text)}`,
        );
      }
      continue;
    }
    if (hits.length === 0) continue;
    counts[path] = hits.length;
    const allowed = baseline[path] ?? 0;
    if (hits.length > allowed) {
      const where = hits.map((hit) => `${hit.file}:${hit.line}`).join(', ');
      failures.push(
        `${path} has ${hits.length} bare paqad string literals, baseline ${allowed}; use the display name (src/bundle) instead. Literals at ${where}`,
      );
    } else if (hits.length < allowed) {
      lower[path] = hits.length;
    }
  }
  for (const [path, allowed] of Object.entries(baseline)) {
    if (counts[path] === undefined && allowed > 0 && files.some((file) => file.path === path))
      lower[path] = 0;
    if (!files.some((file) => file.path === path)) lower[path] = 0;
  }
  return { failures, lower, counts };
}
