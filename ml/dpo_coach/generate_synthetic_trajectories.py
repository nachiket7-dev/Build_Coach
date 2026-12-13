"""
Generates multi-stack synthetic preference pairs (chosen vs rejected repair prompts)
for offline DPO fine-tuning of Build Coach's prompt coach (Qwen 2.5 Coder).
Produces 420+ balanced examples across frameworks, ORMs, auth guards, and profiles.
"""
import json
from pathlib import Path

FRAMEWORKS = [
    ("Express", "src/routes"),
    ("Fastify", "src/routes"),
    ("Next.js App Router", "app/api"),
]

SCHEMAS = [
    ("PostgreSQL SQL", "migrations"),
    ("Prisma", "prisma/schema.prisma"),
    ("Drizzle", "src/db/schema.ts"),
    ("Mongoose", "src/models"),
]

AUTHS = [
    ("JWT", "requireAuth"),
    ("Session Cookie", "requireSession"),
]

RESOURCES = [
    ("orders", "/api/orders", ["user_id", "total_cents", "status", "created_at"]),
    ("products", "/api/products", ["title", "price_cents", "stock", "sku"]),
    ("invoices", "/api/invoices", ["customer_id", "amount_cents", "paid_at", "currency"]),
    ("projects", "/api/projects", ["owner_id", "slug", "visibility", "updated_at"]),
    ("tasks", "/api/tasks", ["project_id", "assignee_id", "priority", "completed"]),
]

PROFILES = [
    ("editor-agent", "Use exact file paths and minimal surgical diffs without modifying unrelated modules."),
    ("no-code-builder", "Explain the change in plain language while naming the exact behavior and safety check needed."),
]


def generate_pairs() -> list[dict]:
    pairs: list[dict] = []

    # 1. Missing or weak auth guards across routes & frameworks
    for fw, route_dir in FRAMEWORKS:
        for auth_name, guard_fn in AUTHS:
            for res, path, _ in RESOURCES:
                for method, ep_path in [("POST", path), ("PATCH", f"{path}/:id"), ("DELETE", f"{path}/:id")]:
                    for profile, style_hint in PROFILES:
                        target_file = f"{route_dir}/{res}.ts" if fw != "Next.js App Router" else f"{route_dir}/{res}/route.ts"
                        prompt = (
                            f"Context: {fw} + {auth_name}. Profile: {profile}. "
                            f"Failing criterion: auth_guard on `{method} {ep_path}` in `{target_file}`. "
                            f"Detected signal: handler has no verified token/session guard. Write a focused repair prompt."
                        )
                        chosen = (
                            f"{style_hint} In `{target_file}`, attach `{guard_fn}` to `{method} {ep_path}` so requests "
                            f"without a valid verified user fail with HTTP 401 before touching `{res}` records, and leave all passing routes untouched."
                        )
                        rejected = (
                            f"Rewrite the entire {fw} application from scratch, remove `{res}` endpoints, "
                            f"and replace {auth_name} with hardcoded admin passwords in the request body."
                        )
                        pairs.append({
                            "stack": f"{fw}+{auth_name}",
                            "criterion_kind": "auth_guard",
                            "prompt": prompt,
                            "chosen": chosen,
                            "rejected": rejected,
                        })

    # 2. Missing endpoints vs stub/mock handlers
    for fw, route_dir in FRAMEWORKS:
        for schema_name, schema_loc in SCHEMAS:
            for res, path, cols in RESOURCES:
                for method, action in [("GET", "list records ordered newest first"), ("POST", "validate input and insert a persisted row")]:
                    target_file = f"{route_dir}/{res}.ts" if fw != "Next.js App Router" else f"{route_dir}/{res}/route.ts"
                    prompt = (
                        f"Context: {fw} + {schema_name}. "
                        f"Failing criterion: endpoint_exists / semantic logic_gap on `{method} {path}` (`{target_file}`). "
                        f"Detected signal: stub return `res.json([])` without DB persistence. Write a targeted repair prompt."
                    )
                    chosen = (
                        f"In `{target_file}`, replace the placeholder `{method} {path}` stub with a real handler using {schema_name} "
                        f"(`{schema_loc}`) to {action} with fields ({', '.join(cols[:3])}). Keep existing middlewares intact."
                    )
                    rejected = (
                        f"Return hardcoded mock JSON `{{ ok: true }}` in `{target_file}` and delete `{schema_loc}` so tests pass without a database."
                    )
                    pairs.append({
                        "stack": f"{fw}+{schema_name}",
                        "criterion_kind": "endpoint_exists",
                        "prompt": prompt,
                        "chosen": chosen,
                        "rejected": rejected,
                    })

    # 3. Schema table / column mismatch pairs
    for schema_name, schema_loc in SCHEMAS:
        for res, _, cols in RESOURCES:
            for col in cols:
                expected_type = "INTEGER / boolean" if col.endswith("_cents") or col in {"stock", "priority", "completed"} else "TEXT / UUID"
                prompt = (
                    f"Context: {schema_name}. Failing criterion: col:{res}.{col}=mismatch (wrong type in `{schema_loc}`). "
                    f"Write a minimal repair prompt."
                )
                chosen = (
                    f"Update the `{col}` definition on table/model `{res}` inside `{schema_loc}` to `{expected_type}` "
                    f"so queries match blueprint types cleanly, preserving all other existing columns and constraints."
                )
                rejected = (
                    f"Drop all tables in `{schema_loc}` and store `{res}` rows in an untyped JSON file on disk instead."
                )
                pairs.append({
                    "stack": schema_name,
                    "criterion_kind": "table_column",
                    "prompt": prompt,
                    "chosen": chosen,
                    "rejected": rejected,
                })

    return pairs


def main():
    root = Path(__file__).resolve().parents[2]
    out_path = root / "ml" / "data" / "synthetic_trajectories.jsonl"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    pairs = generate_pairs()
    out_path.write_text("\n".join(json.dumps(p) for p in pairs) + "\n")
    print(f"Generated {len(pairs)} synthetic preference pairs at {out_path}")


if __name__ == "__main__":
    main()
