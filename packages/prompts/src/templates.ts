import type { Blueprint } from '@coach/blueprint';
import type { Criterion, ProjectSummary } from '@coach/checker';
import type { Profile, TaskKind } from '@coach/shared';
import { joinList, stackLine, stripPeriod } from './text.js';

/** Just the parts of a task a prompt needs, so stored tasks and planned tasks both fit. */
export interface TaskLike {
  key: string;
  kind: TaskKind;
  title: string;
  summary: string;
  refs: string[];
  criteria: Criterion[];
}

export interface PromptSections {
  role: string;
  context: string;
  task: string;
  constraints: string[];
  steps: string[];
  done: string[];
  reportBack: string;
}

export interface BuiltPrompt {
  sections: PromptSections;
  text: string;
  tooLong: boolean;
}

/** Longer than this and most AI tools start to lose the thread. */
export const PROMPT_LENGTH_BUDGET = 6000;

export const PROFILES: Record<Profile, { label: string; description: string }> = {
  'editor-agent': {
    label: 'Editor agent',
    description: 'Tools that read and edit your project files and can run commands, like Cursor or Claude Code.',
  },
  'no-code-builder': {
    label: 'No-code builder',
    description: 'Tools that build from a description and hide the code, like Lovable or Bolt.',
  },
};

const ROLE: Record<Profile, string> = {
  'editor-agent': 'You are a careful full-stack developer working in an existing project.',
  'no-code-builder': 'You are helping me build a web app. I do not read code, so explain things in plain words.',
};

const REPORT_BACK: Record<Profile, string> = {
  'editor-agent': 'List every file you changed and explain each change in one sentence.',
  'no-code-builder': 'Tell me in plain words what changed and what I should see in the app.',
};

export interface ContextChunk {
  file: string;
  startLine: number;
  symbolName: string;
  code: string;
}

function contextFor(bp: Blueprint, task: TaskLike, summary?: ProjectSummary | undefined, relevantChunks?: ContextChunk[] | undefined, profile?: Profile): string {
  const stack = stackLine(bp.stack);
  const head = `${bp.appName}: ${stripPeriod(bp.description)}.${stack ? ` It uses ${stack}.` : ''} The project is already partly built, so follow the structure that is already there.`;
  const lines: string[] = [];
  if (summary) {
    if (summary.schemaFiles.length > 0) lines.push(`Existing schema files: ${summary.schemaFiles.slice(0, 3).join(', ')}.`);
    if (summary.routeFiles.length > 0) lines.push(`Existing route files: ${summary.routeFiles.slice(0, 4).join(', ')}.`);
    if (summary.guardFiles.length > 0) lines.push(`Reuse existing sign-in checks from: ${summary.guardFiles.slice(0, 2).join(', ')}.`);
  }
  if (profile === 'editor-agent' && relevantChunks && relevantChunks.length > 0) {
    let budget = 1100;
    const snippets: string[] = [];
    for (const ch of relevantChunks.slice(0, 2)) {
      const piece = ch.code.slice(0, Math.min(500, budget));
      if (!piece) continue;
      snippets.push(`// ${ch.file}:${ch.startLine} (${ch.symbolName})\n${piece}`);
      budget -= piece.length;
      if (budget <= 120) break;
    }
    if (snippets.length > 0) {
      lines.push(`Relevant existing code:\n\`\`\`\n${snippets.join('\n\n')}\n\`\`\``);
    }
  }

  if (task.kind === 'table') {
    const table = bp.schema.find((t) => task.refs.includes(`table ${t.table}`));
    if (table) {
      lines.push(`The ${table.table} table should have these columns:`);
      for (const c of table.columns) lines.push(`- ${c.name}${c.type ? `: ${c.type}` : ''}${c.note ? ` (${c.note})` : ''}`);
    }
  } else if (task.kind === 'auth' || task.kind === 'resource') {
    lines.push('These are the endpoints for this step:');
    for (const e of bp.endpoints) {
      if (task.refs.includes(`${e.method} ${e.path}`)) {
        lines.push(`- ${e.method} ${e.path}${e.description ? `: ${stripPeriod(e.description)}` : ''}${e.auth ? ' (signed-in users only)' : ''}`);
      }
    }
  } else if (task.kind === 'screen') {
    const screen = bp.screens.find((s) => task.refs.includes(`screen ${s.name}`));
    if (screen?.components) lines.push(`The ${screen.name} screen should show: ${stripPeriod(screen.components)}.`);
  }
  return [head, ...lines].join('\n');
}

function stepsFor(bp: Blueprint, task: TaskLike, profile: Profile): string[] {
  const editor = profile === 'editor-agent';
  const steps: string[] = [];

  switch (task.kind) {
    case 'setup': {
      const deps = task.criteria.flatMap((c) => (c.kind === 'dependency_present' ? [c.expected.anyOf[0]!] : []));
      steps.push(editor ? 'Create the project, or fix the existing one, so it matches the stack above.' : 'Set the app up with the stack above.');
      if (deps.length) steps.push(`Make sure these packages are installed: ${joinList(deps)}.`);
      steps.push(editor ? 'Add a start script, then run it to confirm the project starts.' : 'Check that the app opens without errors.');
      break;
    }
    case 'table': {
      const table = bp.schema.find((t) => task.refs.includes(`table ${t.table}`));
      steps.push(editor ? `Add a SQL migration file that creates the ${table?.table ?? 'new'} table with the columns above.` : `Add the ${table?.table ?? 'new'} table to the app's database with the columns above.`);
      steps.push('Use the column types listed above.');
      if (editor) steps.push('Name the file so it runs after the earlier migrations.');
      break;
    }
    case 'auth': {
      steps.push('Add the endpoints listed above.');
      steps.push('Store passwords as hashes, never as plain text.');
      steps.push('On a successful sign-in, return a token the app can send with later requests.');
      break;
    }
    case 'resource': {
      for (const e of bp.endpoints) {
        if (!task.refs.includes(`${e.method} ${e.path}`)) continue;
        steps.push(`Add ${e.method} ${e.path}${e.auth ? '. Only signed-in users may use it.' : '.'}`);
      }
      if (task.criteria.some((c) => c.kind === 'auth_guard')) steps.push('Read who is signed in from their token, never from the request body.');
      break;
    }
    case 'screen': {
      steps.push('Build the screen described above.');
      steps.push('Connect it to the endpoints it needs.');
      steps.push('Show a loading state, an empty state and an error message.');
      break;
    }
  }
  steps.push(editor ? 'Run the tests and the build, and fix anything you broke.' : 'Open the app and check that everything that worked before still works.');
  return steps;
}

function constraintsFor(task: TaskLike, profile: Profile): string[] {
  const common = ['Keep everything that already works.'];
  if (profile === 'editor-agent') {
    return [
      'Use the stack above. Do not add new packages unless this step needs one.',
      'Only change files this step needs. Do not rewrite or reformat other files.',
      ...(task.criteria.some((c) => c.kind === 'auth_guard') ? ['Endpoints marked signed-in only must reject requests that are not signed in.'] : []),
      ...common,
    ];
  }
  return [
    'Do not change parts of the app this step does not mention.',
    'If you have to choose something I did not specify, tell me what you chose.',
    ...common,
  ];
}

export function assemble(sections: PromptSections): string {
  const bullets = (items: string[]) => items.map((s) => `- ${s}`).join('\n');
  const numbered = (items: string[]) => items.map((s, i) => `${i + 1}. ${s}`).join('\n');
  return [
    `Role: ${sections.role}`,
    `Context: ${sections.context}`,
    `Task: ${sections.task}`,
    `Constraints:\n${bullets(sections.constraints)}`,
    sections.steps.length ? `Steps:\n${numbered(sections.steps)}` : '',
    `Definition of done:\n${bullets(sections.done)}`,
    `When finished: ${sections.reportBack}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** One structured prompt per task. Same seven sections every time, so results are predictable. */
export function buildPrompt(input: {
  blueprint: Blueprint;
  task: TaskLike;
  profile: Profile;
  projectSummary?: ProjectSummary | undefined;
  relevantChunks?: ContextChunk[] | undefined;
}): BuiltPrompt {
  const { blueprint, task, profile, projectSummary, relevantChunks } = input;
  const sections: PromptSections = {
    role: ROLE[profile],
    context: contextFor(blueprint, task, projectSummary, relevantChunks, profile),
    task: `${task.title}. ${task.summary}`,
    constraints: constraintsFor(task, profile),
    steps: stepsFor(blueprint, task, profile),
    done: task.criteria.length > 0 ? task.criteria.map((c) => c.label) : ['The screen looks and behaves as described above.'],
    reportBack: REPORT_BACK[profile],
  };
  const text = assemble(sections);
  return { sections, text, tooLong: text.length > PROMPT_LENGTH_BUDGET };
}

export { ROLE, REPORT_BACK };
