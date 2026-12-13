"""Evaluates DPO dataset invariants, anti-rewrite safety constraints, and stack balance."""
import json
import sys
from collections import Counter
from pathlib import Path

BANNED_IN_CHOSEN = ("rewrite the entire", "delete all", "drop all tables", "mock json")


def main():
    root = Path(__file__).resolve().parents[2]
    pairs_path = root / "ml" / "data" / "dpo_pairs.jsonl"
    if not pairs_path.exists():
        print("No dpo_pairs.jsonl found. Run build_dpo_pairs.py first.", file=sys.stderr)
        sys.exit(1)

    pairs = [json.loads(line) for line in pairs_path.read_text().splitlines() if line.strip()]
    if len(pairs) < 100:
        print(f"Expected >= 100 DPO pairs, got {len(pairs)}", file=sys.stderr)
        sys.exit(1)

    bad = 0
    kinds = Counter()
    for p in pairs:
        chosen = str(p.get("chosen", ""))
        rejected = str(p.get("rejected", ""))
        kinds[str(p.get("criterion_kind", "general"))] += 1
        if any(phrase in chosen.lower() for phrase in BANNED_IN_CHOSEN) or len(chosen) < 30 or chosen == rejected:
            bad += 1

    if bad > 0:
        print(f"DPO quality gate failed: {bad} invalid pairs found.", file=sys.stderr)
        sys.exit(1)

    avg_chosen = sum(len(p["chosen"]) for p in pairs) // len(pairs)
    print(f"DPO Eval Summary ({len(pairs)} pairs, avg chosen={avg_chosen} chars): PASS")
    print(f"Criterion balance: {dict(kinds)}")


if __name__ == "__main__":
    main()
