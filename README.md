# Build Coach

**Build Coach** turns a [BuildX](https://github.com/nachiket7-dev/BuildX) application blueprint into ordered verification steps, inspects what AI coding agents (Cursor, Claude Code, Lovable, Bolt) built using **deterministic AST analysis**, a custom **10.76M-parameter ONNX AST Transformer**, and a **Thompson Sampling contextual prompt bandit**, then generates targeted follow-up prompts without ever executing uploaded code.

```text
blueprint.json ──> DAG steps ──> copy prompt ──> (AI edits code) ──> memory-only ZIP / Folder / GitHub check
       ▲                                                                        │
       └── adaptive repair prompt (Bandit + AST RAG + optional Qwen 2.5) <──────┴── AST + ONNX 10.8M report
```

---

## Core Capabilities

- **Multi-Stack Deterministic AST Verifier (`@coach/checker`):** Parses Express, Fastify, and Next.js App Router handlers (`ts-morph`), follows ES/CommonJS routers and `tsconfig.json` path aliases, and verifies PostgreSQL SQL (`pgsql-ast-parser`), Prisma, Drizzle, and Mongoose schemas plus JWT/session auth guards.
- **Custom 10.76M AST Transformer (`@coach/ml`, `ml/artifacts/ast-verifier.int8.onnx`):** Trained from scratch to linearize handler AST structures and score implementation quality (`real_implementation` vs `stub_or_mock`), auth strength, and CRUD intent alongside MiniLM semantic feature traceability (`featureTraces`).
- **Self-Learning Prompt Engine (`@coach/prompts`):** Ranks build steps into a dependency DAG (`dag-view.tsx`), injects relevant code chunks (`retrieveTaskContext`), adapts follow-up prompt strategies per criterion via a **blended global + per-project Thompson Sampling bandit**, and tracks anonymized `repair_outcomes` for offline DPO training.
- **Optional LLM Coaching Layer (`@coach/llm`):** Supports OpenAI-compatible endpoints (`Qwen/Qwen2.5-Coder` via Modal vLLM, local `mlx_lm.server`, or GGUF `llama.cpp`), Anthropic, and Gemini for plain-English handler judgments and blocked-step triage—with full deterministic fallback when `LLM_PROVIDER=none`.
- **Tactile Hardware UI (`apps/web`):** React 18 + Tailwind v4 + `motion` interface with switchable **Daylight Aluminum (`day`)** and **Night Gunmetal (`night`)** finishes, `HardwareTabs` (`Build Plan`, `Check History` oscilloscope sparkline, `CLI & CI`, `Settings`), unified `VerifyTray`, Logic Probe code inspector, resizable desktop split workbench (`react-resizable-panels`), and `⌘K` Command Palette.
- **Privacy & Security Guarantees:** Zero-signup **128-bit secret workspace URLs** (`/p/<32-hex>`), strict memory-only archive parsing (rejects symlinks, path traversal, ZIP bombs, and `.env`/private keys before reading), and zero code execution.

---

## Quickstart (Local Development)

Requires **Node.js >= 22.13** (uses built-in `node:sqlite`, zero C++ DB build steps).

```bash
npm install
npm run dev          # API on http://127.0.0.1:8787 · Web on http://localhost:5173
```

Open `http://localhost:5173`, click **Run Live Demo Audit** on the landing analyzer or click **Open Studio** -> **Use the sample shop blueprint** to test against fixtures in `fixtures/zips/` (`shop-partial.zip` and `shop-complete.zip`).

### Verification & Builds

```bash
npm run check           # Typecheck across all 9 workspaces + Vitest suite
npm run eval:checker    # Multi-project deterministic benchmark accuracy check
npm run build           # Build shared packages, bundled CLI, API, and Vite 8 frontend
npx playwright test     # End-to-end browser verification (uses isolated port 8788)
```

---

## Architecture

| Package / App | Responsibility |
|---|---|
| `apps/api` | Fastify server, memory-only ZIP / GitHub intake, worker-thread analyzer, SQLite + LibSQL stores, global bandit + anonymized outcome logging |
| `apps/web` | React 18 + Vite 8 workbench (`Daylight` / `Night` themes, `@xyflow/react` circuit DAG, Logic Probe tray, Quick Check `/grade`) |
| `packages/blueprint` | Zod schema validation and friendly error reporting for BuildX specs |
| `packages/checker` | Pure static analyzer (`analyzeProject`), AST linearizer, multi-framework route/ORM extractors |
| `packages/ml` | `onnxruntime-node` int8 AST Transformer inference + `@huggingface/transformers` embedding traceability |
| `packages/prompts` | DAG task planner, prompt templates, Thompson Sampling bandit (`bandit.ts`), Markdown & Vitest smoke test generators |
| `packages/llm` | Provider-agnostic LLM triage & semantic check wrapper with deterministic failover |
| `packages/cli` | Standalone CLI (`check` / `watch`) supporting offline blueprint scans and live dashboard syncing |
| `ml/` | PyTorch AST Transformer training/ONNX export + M3 Pro MLX QLoRA/DPO Qwen 2.5 training & Modal vLLM deployment scripts |

---

## Deployment & LLM Activation

### Docker (Node 22 Bookworm + SQLite/LibSQL + Built-in INT8 ONNX)

```bash
docker compose up --build
```

The production [Dockerfile](file:///Users/nachiketamlekar7/Downloads/build-coach/Dockerfile) uses `node:22-bookworm-slim` (`glibc` compatible with `onnxruntime-node`), bundles `ml/artifacts/ast-verifier.int8.onnx` (`11.16 MB`), serves the built frontend on port `8787`, and enables reverse-proxy IP rate limiting (`TRUST_PROXY=on`). Set `DATABASE_URL` and `DATABASE_AUTH_TOKEN` (see [.env.example](file:///Users/nachiketamlekar7/Downloads/build-coach/.env.example)) for managed Turso / LibSQL persistence.

### Activating Qwen 2.5 Coder & Offline DPO Flywheel

- **Live Qwen 2.5-Coder-7B (Modal Serverless GPU):**
  Deploy [ml/deploy/modal_vllm.py](file:///Users/nachiketamlekar7/Downloads/build-coach/ml/deploy/modal_vllm.py), then configure `apps/api/.env` with `LLM_PROVIDER=openai`, `LLM_BASE_URL=<modal-url>/v1`, `LLM_API_KEY=<token>`, and `LLM_MODEL=Qwen/Qwen2.5-Coder-7B-Instruct-AWQ`.
- **Self-Learning DPO Flywheel:**
  ```bash
  npm run ml:export-outcomes   # Exports anonymized score-improving outcomes (no user source code)
  npm run ml:dpo:data          # Generates 400+ synthetic + empirical DPO pairs & runs eval_dpo.py
  ```

---

## License

Released under the [MIT License](file:///Users/nachiketamlekar7/Downloads/build-coach/LICENSE).
