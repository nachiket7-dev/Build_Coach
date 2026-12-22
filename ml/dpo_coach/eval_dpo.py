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
    if len(pairs) < 400:
        print(f"Expected >= 400 DPO pairs across repair, audit, and blueprint tasks, got {len(pairs)}", file=sys.stderr)
        sys.exit(1)

    bad = 0
    kinds = Counter()
    valid_verdicts = {"implemented", "stub_or_mock", "logic_gap"}
    for p in pairs:
        kind = str(p.get("criterion_kind", "general"))
        chosen = str(p.get("chosen", ""))
        rejected = str(p.get("rejected", ""))
        kinds[kind] += 1
        if any(phrase in chosen.lower() for phrase in BANNED_IN_CHOSEN) or len(chosen) < 30 or chosen == rejected:
            bad += 1
            continue

        if kind == "semantic_audit":
            try:
                obj = json.loads(chosen)
                if obj.get("verdict") not in valid_verdicts or not isinstance(obj.get("securityFlags"), list) or not isinstance(obj.get("plainExplanation"), str):
                    bad += 1
            except Exception:
                bad += 1
        elif kind == "blueprint_json":
            try:
                bp = json.loads(chosen)
                if (
                    not isinstance(bp.get("appName"), str)
                    or not isinstance(bp.get("schema"), list)
                    or not isinstance(bp.get("endpoints"), list)
                    or not isinstance(bp.get("screens"), list)
                    or not all(isinstance(s.get("path"), str) and s["path"].startswith("/") for s in bp["screens"])
                ):
                    bad += 1
            except Exception:
                bad += 1

    for required_kind in ("auth_guard", "endpoint_exists", "table_column", "semantic_audit", "blueprint_json"):
        if kinds[required_kind] < 10:
            print(f"DPO balance check failed: expected >= 10 {required_kind} pairs, got {kinds[required_kind]}", file=sys.stderr)
            sys.exit(1)

    if bad > 0:
        print(f"DPO quality gate failed: {bad} invalid pairs found.", file=sys.stderr)
        sys.exit(1)

    avg_chosen = sum(len(p["chosen"]) for p in pairs) // len(pairs)
    print(f"DPO Eval Summary ({len(pairs)} pairs, avg chosen={avg_chosen} chars): PASS")
    print(f"Criterion balance: {dict(kinds)}")


if __name__ == "__main__":
    main()
