"""
Builds deduplicated DPO training pairs (`prompt`, `chosen`, `rejected`) from:
  1. Hand-authored SEED_PAIRS
  2. Multi-stack synthetic repair pairs (`ml/data/synthetic_trajectories.jsonl`)
  3. Anonymized real score-improving outcomes (`ml/data/repair_trajectories.jsonl`)
"""
import json
from pathlib import Path
from generate_synthetic_trajectories import generate_pairs

SEED_PAIRS = [
    {
        "stack": "express+postgres+jwt",
        "criterion_kind": "auth_guard",
        "prompt": "Context: Corner Shop (Express + PostgreSQL + JWT). Failing: guard:DELETE /api/orders/:id=missing. File: src/routes/orders.ts (line 10). Write a repair prompt for a non-coder.",
        "chosen": "Ask your AI tool to add your existing sign-in check (`requireAuth`) before the handler on `DELETE /api/orders/:id` in `src/routes/orders.ts` near line 10, and do not change other routes.",
        "rejected": "Rewrite the entire Express server and replace PostgreSQL with MongoDB to fix authentication.",
    },
    {
        "stack": "postgres",
        "criterion_kind": "table_column",
        "prompt": "Context: Corner Shop. Failing: col:orders.total_cents=mismatch (TEXT instead of integer). File: migrations/002_orders.sql (line 1). Write a repair prompt.",
        "chosen": "In `migrations/002_orders.sql`, change the `total_cents` column on `orders` from `TEXT` to `INTEGER NOT NULL`, and keep all existing columns intact.",
        "rejected": "Delete all SQL migration files and switch the project to local JSON storage.",
    },
]


def main():
    root = Path(__file__).resolve().parents[2]
    data_dir = root / "ml" / "data"
    synth_path = data_dir / "synthetic_trajectories.jsonl"
    traj_path = data_dir / "repair_trajectories.jsonl"
    out_path = data_dir / "dpo_pairs.jsonl"
    out_path.parent.mkdir(parents=True, exist_ok=True)

    seen_prompts: set[str] = set()
    pairs: list[dict] = []

    def add_pair(entry: dict):
        p = str(entry.get("prompt", "")).strip()
        c = str(entry.get("chosen", "")).strip()
        r = str(entry.get("rejected", "")).strip()
        if not p or not c or not r or p in seen_prompts:
            return
        seen_prompts.add(p)
        pairs.append({"prompt": p, "chosen": c, "rejected": r, "stack": entry.get("stack", "generic"), "criterion_kind": entry.get("criterion_kind", "general")})

    for s in SEED_PAIRS:
        add_pair(s)

    synth_rows = (
        [json.loads(line) for line in synth_path.read_text().splitlines() if line.strip()]
        if synth_path.exists()
        else generate_pairs()
    )
    for row in synth_rows:
        add_pair(row)

    # Convert logged failing -> passing prompt outcomes into DPO preferences cleanly
    if traj_path.exists():
        rows = [json.loads(line) for line in traj_path.read_text().splitlines() if line.strip()]
        winners = [r for r in rows if r.get("reward") and int(r.get("scoreAfter", 0)) > int(r.get("scoreBefore", 0))]
        losers = [r for r in rows if not r.get("reward")]
        by_kind = {}
        for l in losers:
            by_kind.setdefault(l.get("criterionKind", ""), []).append(l)

        for w in winners:
            kind = str(w.get("criterionKind", "general"))
            loser = (by_kind.get(kind) or [None])[0]
            rejected_text = loser["prompt"] if loser else "Rewrite unrelated modules and omit verification constraints."
            add_pair({
                "stack": w.get("stack", "generic"),
                "criterion_kind": kind,
                "prompt": f"Stack: {w.get('stack', 'default')}. Criterion: {kind}. Score rose {w.get('scoreBefore')}% -> {w.get('scoreAfter')}%. Write optimal coaching prompt.",
                "chosen": w["prompt"],
                "rejected": rejected_text,
            })

    out_path.write_text("\n".join(json.dumps(p) for p in pairs) + "\n")
    print(f"Wrote {len(pairs)} deduplicated DPO preference pairs to {out_path}")


if __name__ == "__main__":
    main()
