# Build Coach

**Build Coach** turns a [BuildX](https://github.com/nachiket7-dev/BuildX) application blueprint into ordered verification steps, inspects what AI coding agents (Cursor, Claude Code, Lovable, Bolt) built using **deterministic AST analysis**, a custom **10.8M-parameter ONNX AST Transformer**, and a **Thompson Sampling contextual prompt bandit**, then generates targeted follow-up prompts without ever executing uploaded code.

```text
blueprint.json ──> DAG steps ──> copy prompt ──> (AI edits code) ──> memory-only ZIP / Folder / GitHub check
       ▲                                                                        │
       └── adaptive repair prompt (Bandit + AST RAG + optional LLM) <───────────┴── AST + ONNX 10.8M report
```

---

## Core Capabilities

- **Multi-Stack Deterministic AST Verifier (`@coach/checker`):** Parses Express, Fastify, and Next.js App Router handlers (`ts-morph`), follows ES/CommonJS routers and `tsconfig.json` path aliases, and verifies PostgreSQL SQL (`pgsql-ast-parser`), Prisma, Drizzle, and Mongoose schemas plus JWT/session auth guards.
- **Custom 10.8M AST Transformer (`@coach/ml`, `ml/artifacts/ast-verifier.int8.onnx`):** Trained from scratch to linearize handler AST structures and score implementation quality (`real_implementation` vs `stub_or_mock`), auth strength, and CRUD intent alongside MiniLM semantic feature traceability (`featureTraces`).
- **Self-Learning Prompt Engine (`@coach/prompts`):** Ranks build steps into a dependency DAG (`dag-view.tsx`), injects relevant code chunks (`retrieveTaskContext`), adapts follow-up prompt strategies per criterion via a **blended global + per-project Thompson Sampling bandit**, and tracks anonymized `repair_outcomes` for offline DPO training.
- **Optional LLM Coaching Layer (`@coach/llm`):** Native **Gemini API (`gemini-4-hydrogen`)** for production plus OpenAI-compatible endpoints (`Qwen/Qwen2.5-Coder` via Google Colab, Modal vLLM, local `mlx_lm.server`, or GGUF `llama.cpp`) and Anthropic for plain-English handler judgments and blocked-step triage—with full deterministic fallback when `LLM_PROVIDER=none`.
- **Tactile Hardware UI (`apps/web`):** React 18 + Tailwind v4 + `motion` interface with switchable **Daylight Aluminum (`day`)** and **Night Gunmetal (`night`)** finishes, a three-tier **Signature Hardware Loader** (3×3 OLED `MatrixLedSpinner`, staged boot calibration preloader, and Signal-Bay `CH-0N` skeletons), `HardwareTabs` (`Build Plan`, `Check History` oscilloscope sparkline, `CLI & CI`, `Settings`), unified `VerifyTray`, Logic Probe code inspector, resizable desktop split workbench (`react-resizable-panels`), and `⌘K` Command Palette.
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

The production [Dockerfile](Dockerfile) uses `node:22-bookworm-slim` (`glibc` compatible with `onnxruntime-node`), bundles `ml/artifacts/ast-verifier.int8.onnx` (`11.2 MB`), serves the built frontend on port `8787`, and enables reverse-proxy IP rate limiting (`TRUST_PROXY=on`). Set `DATABASE_URL` and `DATABASE_AUTH_TOKEN` (see [.env.example](.env.example)) for managed Turso / LibSQL persistence.

### Production Setup (Render Free Docker + Turso + Gemini API)

Deploy the single container from [Dockerfile](Dockerfile) on **Render** with a free **Turso / LibSQL** database and a **Google AI Studio** API key:

```env
LLM_PROVIDER=gemini
LLM_API_KEY=<your-google-ai-studio-key>
LLM_MODEL=gemini-4-hydrogen
DATABASE_URL=libsql://<your-db>.turso.io
DATABASE_AUTH_TOKEN=<your-turso-token>
CORS_ORIGIN=https://<your-app>.onrender.com
ML_EMBED_MODE=lexical
```

*Set Health Check Path to `/api/health`. `PORT`, `HOST`, `STATIC_DIR`, and `TRUST_PROXY` are configured automatically by [Dockerfile](Dockerfile).*

### Roadmap / Optional R&D Path: Self-Hosted Qwen 2.5 Coder 7B & DPO Flywheel

> **Current status:** Not yet hosted in production. The live deployment runs **Gemini 4 Hydrogen** (`LLM_PROVIDER=gemini`) alongside the self-trained **`10.8M` INT8 ONNX AST Transformer** and contextual bandit. The scripts and notebook below are ready for future self-hosted `coach-7b` deployment on serverless GPUs (Google Colab / Modal L4) or local Apple Silicon failover.

#### Option A — Google Colab (`Google AI Pro` 200 CCUs/mo L4/A100 or Free T4, Zero Card Setup)

1. Generate your local DPO training dataset (one time on your Mac):
   ```bash
   npm run ml:dpo:data
   ```
2. Open [ml/colab/Build_Coach_Colab_7B.ipynb](ml/colab/Build_Coach_Colab_7B.ipynb) in [Google Colab](https://colab.research.google.com) (**Runtime → Change runtime type → L4 GPU** recommended on Google AI Pro, or **T4 GPU**):
   - **First run only (optional DPO fine-tuning):** Run **Step 1 → Step 2** (upload `ml/data/dpo_pairs.jsonl` once; cached on Google Drive) → **Step 3** (`coach-7b` QLoRA DPO saved to Drive), then click **Runtime → Restart session**.
   - **Every live session (~90 sec):** Run **Step 1 → Step 4** to launch `vLLM` + a free Cloudflare HTTPS tunnel (serves `coach-7b` if trained, or `Qwen/Qwen2.5-Coder-7B-Instruct-AWQ` right away).
3. Sync `apps/api/.env` with the single command printed by Step 4:
   ```bash
   npm run llm:use-url -- https://<tunnel>.trycloudflare.com/v1 coach-7b --api-key "<token>"
   ```

#### Option B — Modal Serverless L4 (`$30/month` Starter credits, scales to zero)

1. **One-Time Modal Setup & CPU Weight Cache:**
   ```bash
   .venv-ml/bin/modal setup
   .venv-ml/bin/modal secret create build-coach-llm MODAL_LLM_TOKEN=<your-secret>
   .venv-ml/bin/modal run ml/deploy/modal_vllm.py::download_weights
   .venv-ml/bin/modal deploy ml/deploy/modal_vllm.py
   ```
2. **Optional Cloud QLoRA DPO Fine-Tuning on Modal L4 (~15–20 min):**
   ```bash
   npm run ml:export-outcomes   # Exports anonymized score-improving outcomes (no user source code)
   npm run ml:dpo:data          # Generates repair, semantic audit & blueprint DPO pairs + runs eval_dpo.py
   npm run ml:dpo:modal         # Trains coach-7b PEFT adapter onto Modal Volume
   .venv-ml/bin/modal deploy ml/deploy/modal_vllm.py
   ```
3. **Wire `apps/api/.env` + Optional Local Apple Silicon 7B Failover (`18 GB` M3 Pro):**
   Configure `LLM_PROVIDER=openai`, `LLM_BASE_URL=<modal-url>/v1`, `LLM_API_KEY=<MODAL_LLM_TOKEN>`, and `LLM_MODEL=Qwen/Qwen2.5-Coder-7B-Instruct-AWQ` (or `coach-7b` after DPO). For offline fallback on Mac, run `npm run llm:local-7b` alongside `LLM_FALLBACK_URL=http://127.0.0.1:8080/v1` and `LLM_FALLBACK_MODEL=mlx-community/Qwen2.5-Coder-7B-Instruct-4bit`.

---

## License

Released under the [MIT License](LICENSE).
