import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadConfig } from '../apps/api/src/config.js';
import { openDb } from '../apps/api/src/db.js';
import { Store } from '../apps/api/src/store.js';
import { LibsqlStore } from '../apps/api/src/store-libsql.js';

async function main() {
  const config = loadConfig(process.env);
  const store = config.databaseUrl
    ? await LibsqlStore.open(config.databaseUrl, config.databaseAuthToken)
    : new Store(openDb(config.databaseFile));

  try {
    const outcomes = await store.listRepairOutcomes(2000);
    const outPath = resolve(process.cwd(), 'ml/data/repair_trajectories.jsonl');
    mkdirSync(dirname(outPath), { recursive: true });

    const lines = outcomes.map((o) =>
      JSON.stringify({
        stack: o.stackKey,
        criterionKind: o.criterionKind,
        strategy: o.strategy,
        prompt: o.promptText,
        scoreBefore: o.scoreBefore,
        scoreAfter: o.scoreAfter,
        reward: o.reward,
        createdAt: o.createdAt,
      }),
    );
    writeFileSync(outPath, lines.length > 0 ? `${lines.join('\n')}\n` : '');
    console.log(`Exported ${lines.length} anonymized repair outcome records to ${outPath}`);
  } finally {
    await store.close();
  }
}

void main();
