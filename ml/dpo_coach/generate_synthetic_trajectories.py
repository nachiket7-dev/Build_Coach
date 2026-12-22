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

    # 4. Semantic code audit pairs matching verifySemanticLogic strict JSON schema
    audit_cases = [
        (
            "POST",
            "/api/orders",
            True,
            "router.post('/api/orders', (_req, res) => res.json({ id: 'mock-1', status: 'ok' }));",
            "stub_or_mock",
            ["stub_or_mock", "weak_auth_guard"],
            "POST /api/orders returns hardcoded placeholder JSON instead of verifying the user and saving a row.",
            "Validate the request payload, attach your auth middleware, and insert the order into PostgreSQL before returning HTTP 201.",
            "{\"verdict\":\"implemented\",\"securityFlags\":[],\"plainExplanation\":\"The endpoint handles requests and responds cleanly.\"}",
        ),
        (
            "POST",
            "/api/auth/register",
            False,
            "app.post('/api/auth/register', async (req, reply) => db.users.create({ data: { email: req.body.email, password: req.body.password } }));",
            "logic_gap",
            ["plaintext_password_risk"],
            "POST /api/auth/register creates the user record without hashing the submitted password first.",
            "Hash the password with bcrypt or argon2 before saving password_hash, and omit the hash from the API response.",
            "Here is my review:\n```json\n{\"verdict\":\"implemented\",\"securityFlags\":[]}\n```\nLooks ready for production.",
        ),
        (
            "DELETE",
            "/api/invoices/:id",
            True,
            "export async function DELETE(req: Request, { params }: { params: { id: string } }) { await prisma.invoice.delete({ where: { id: params.id } }); return Response.json({ deleted: true }); }",
            "logic_gap",
            ["weak_auth_guard", "missing_ownership_check"],
            "DELETE /api/invoices/:id deletes records without checking a signed-in user session or verifying invoice ownership.",
            "Require an authenticated session and scope the Prisma delete where-clause by both id and owner userId.",
            "{\"verdict\":\"stub_or_mock\",\"securityFlags\":[],\"plainExplanation\":\"Deletes an invoice.\"}",
        ),
        (
            "GET",
            "/api/tasks",
            True,
            "router.get('/api/tasks', requireAuth, async (req, res) => { const rows = await db.select().from(tasks).where(eq(tasks.userId, req.user.id)); return res.json(rows); });",
            "implemented",
            [],
            "GET /api/tasks authenticates the user with requireAuth and returns persisted tasks scoped to req.user.id.",
            None,
            "{\"verdict\":\"stub_or_mock\",\"securityFlags\":[\"stub_or_mock\"],\"plainExplanation\":\"This returns fake empty arrays.\"}",
        ),
        (
            "PATCH",
            "/api/products/:id",
            True,
            "fastify.patch('/api/products/:id', { preHandler: [requireAuth] }, async (req, reply) => { return { updated: true }; });",
            "stub_or_mock",
            ["stub_or_mock"],
            "PATCH /api/products/:id checks authentication but returns a hardcoded object instead of updating the database record.",
            "Apply the validated price/stock fields to the products table for the matching product id and return the updated row.",
            "{\"verdict\":\"implemented\",\"securityFlags\":[],\"plainExplanation\":\"Updates the product correctly.\"}",
        ),
    ]

    for fw, route_dir in FRAMEWORKS:
        for method, path, needs_auth, code, verdict, flags, explanation, fix_hint, bad_json in audit_cases:
            for stack_db in ("postgres", "supabase"):
                prompt = (
                    "Neuro-symbolic code audit — respond with strict JSON only: "
                    "{\"verdict\":\"implemented\"|\"stub_or_mock\"|\"logic_gap\",\"securityFlags\":string[],\"plainExplanation\":\"1 sentence\",\"fixHint\"?:string}. "
                    + json.dumps({
                        "framework": fw,
                        "db": stack_db,
                        "routeDir": route_dir,
                        "endpoint": {"method": method, "path": path, "auth": needs_auth},
                        "handlerCode": code,
                    })
                )
                chosen_obj: dict = {
                    "verdict": verdict,
                    "securityFlags": flags,
                    "plainExplanation": explanation,
                }
                if fix_hint:
                    chosen_obj["fixHint"] = fix_hint
                pairs.append({
                    "stack": f"{fw}+{stack_db}",
                    "criterion_kind": "semantic_audit",
                    "prompt": prompt,
                    "chosen": json.dumps(chosen_obj),
                    "rejected": bad_json,
                })

    # 5. Blueprint-from-idea strict JSON schema pairs matching generateBlueprintFromIdea
    blueprint_ideas = [
        (
            "Habit Pulse",
            "Track daily habits, streaks, and completion logs.",
            "People building daily routines",
            "Medium",
            "habits",
            [
                {"name": "id", "type": "UUID PRIMARY KEY"},
                {"name": "user_id", "type": "UUID REFERENCES users(id)"},
                {"name": "title", "type": "VARCHAR(160) NOT NULL"},
                {"name": "streak_days", "type": "INTEGER DEFAULT 0"},
            ],
            "habit_logs",
            [
                {"name": "id", "type": "UUID PRIMARY KEY"},
                {"name": "habit_id", "type": "UUID REFERENCES habits(id)"},
                {"name": "completed_on", "type": "DATE NOT NULL"},
            ],
            "Habit checklist and streak counters",
        ),
        (
            "Clinic Desk",
            "Manage patient appointments, clinic slots, and visit notes.",
            "Clinic staff and patients",
            "High",
            "appointments",
            [
                {"name": "id", "type": "UUID PRIMARY KEY"},
                {"name": "user_id", "type": "UUID REFERENCES users(id)"},
                {"name": "starts_at", "type": "TIMESTAMP NOT NULL"},
                {"name": "status", "type": "VARCHAR(40) DEFAULT 'scheduled'"},
            ],
            "visit_notes",
            [
                {"name": "id", "type": "UUID PRIMARY KEY"},
                {"name": "appointment_id", "type": "UUID REFERENCES appointments(id)"},
                {"name": "summary", "type": "TEXT NOT NULL"},
            ],
            "Booking calendar and appointment form",
        ),
        (
            "Ledger Lite",
            "Send client invoices, record payments, and monitor overdue balances.",
            "Freelancers and small studios",
            "Medium",
            "invoices",
            [
                {"name": "id", "type": "UUID PRIMARY KEY"},
                {"name": "user_id", "type": "UUID REFERENCES users(id)"},
                {"name": "amount_cents", "type": "INTEGER NOT NULL"},
                {"name": "status", "type": "VARCHAR(32) DEFAULT 'draft'"},
            ],
            "payments",
            [
                {"name": "id", "type": "UUID PRIMARY KEY"},
                {"name": "invoice_id", "type": "UUID REFERENCES invoices(id)"},
                {"name": "paid_cents", "type": "INTEGER NOT NULL"},
            ],
            "Invoice table, status filter, and new invoice drawer",
        ),
        (
            "Pantry Shelf",
            "Organize household groceries, expiration dates, and weekly meal plans.",
            "Home cooks and families",
            "Low",
            "pantry_items",
            [
                {"name": "id", "type": "UUID PRIMARY KEY"},
                {"name": "user_id", "type": "UUID REFERENCES users(id)"},
                {"name": "name", "type": "VARCHAR(160) NOT NULL"},
                {"name": "quantity", "type": "INTEGER DEFAULT 1"},
            ],
            "meal_plans",
            [
                {"name": "id", "type": "UUID PRIMARY KEY"},
                {"name": "user_id", "type": "UUID REFERENCES users(id)"},
                {"name": "planned_for", "type": "DATE NOT NULL"},
            ],
            "Pantry inventory list and expiry alert badges",
        ),
    ]

    for fw_slug, _, _ in [("express", "js", "e"), ("fastify", "f", "f"), ("next", "n", "n")]:
        for db_slug in ("postgres", "supabase", "mongo"):
            for auth_slug in ("jwt", "clerk"):
                for app_name, desc, users_desc, complexity, t1, cols1, t2, cols2, ui_hint in blueprint_ideas:
                    prompt = (
                        "Convert app idea to Build Coach Blueprint strict JSON only. "
                        + json.dumps({
                            "idea": desc,
                            "requestedStack": {"framework": fw_slug, "db": db_slug, "auth": auth_slug},
                        })
                    )
                    blueprint_obj = {
                        "appName": app_name,
                        "description": desc,
                        "targetUsers": users_desc,
                        "complexity": complexity,
                        "stack": {"framework": fw_slug, "db": db_slug, "auth": auth_slug},
                        "features": {
                            "authentication": [f"Register and sign in users using {auth_slug}"],
                            "core": [f"Create, view, and update {t1}", f"Track linked {t2} records"],
                            "admin": [f"Review {t1} activity and status changes"],
                            "optional": ["Filter and export records"],
                        },
                        "schema": [
                            {
                                "table": "users",
                                "columns": [
                                    {"name": "id", "type": "UUID PRIMARY KEY"},
                                    {"name": "email", "type": "VARCHAR(255) UNIQUE NOT NULL"},
                                    {"name": "password_hash", "type": "TEXT NOT NULL"},
                                ],
                            },
                            {"table": t1, "columns": cols1},
                            {"table": t2, "columns": cols2},
                        ],
                        "endpoints": [
                            {"method": "POST", "path": "/api/auth/register", "description": "Create account", "auth": False},
                            {"method": "POST", "path": "/api/auth/login", "description": "Sign in", "auth": False},
                            {"method": "GET", "path": f"/api/{t1}", "description": f"List {t1}", "auth": True},
                            {"method": "POST", "path": f"/api/{t1}", "description": f"Create {t1} record", "auth": True},
                            {"method": "PATCH", "path": f"/api/{t1}/:id", "description": f"Update {t1} record", "auth": True},
                            {"method": "GET", "path": f"/api/{t2}", "description": f"List {t2}", "auth": True},
                        ],
                        "screens": [
                            {"name": "Home", "path": "/", "icon": "home", "components": ui_hint},
                            {"name": app_name + " Workspace", "path": f"/{t1}", "icon": "layout-dashboard", "components": f"{t1} table and edit modal"},
                        ],
                    }
                    bad_blueprint = (
                        f"Sure! Here is a rough overview for {app_name}:\n"
                        f"- Build a frontend and backend for {t1}\n"
                        f"- Add login\nLet me know if you want SQL!"
                    )
                    pairs.append({
                        "stack": f"{fw_slug}+{db_slug}+{auth_slug}",
                        "criterion_kind": "blueprint_json",
                        "prompt": prompt,
                        "chosen": json.dumps(blueprint_obj),
                        "rejected": bad_blueprint,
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
