#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_BIN="${ROOT_DIR}/.venv-ml/bin/mlx_lm.server"
MODEL="${LOCAL_7B_MODEL:-mlx-community/Qwen2.5-Coder-7B-Instruct-4bit}"
HOST="${LOCAL_7B_HOST:-127.0.0.1}"
PORT="${LOCAL_7B_PORT:-8080}"

if [[ ! -x "${SERVER_BIN}" ]]; then
  echo "Missing ${SERVER_BIN}." >&2
  echo "Install ML dependencies into .venv-ml first (uv venv .venv-ml && uv pip install -p .venv-ml/bin/python -r ml/requirements.txt)." >&2
  exit 1
fi

echo "Starting Build Coach local Apple Silicon fallback server:"
echo "  Model:    ${MODEL}"
echo "  Endpoint: http://${HOST}:${PORT}/v1"
echo ""
echo "Configure apps/api/.env for primary Modal + offline Mac failover:"
echo "  LLM_PROVIDER=openai"
echo "  LLM_MODEL=Qwen/Qwen2.5-Coder-7B-Instruct-AWQ   # or coach-7b after DPO"
echo "  LLM_FALLBACK_URL=http://${HOST}:${PORT}/v1"
echo "  LLM_FALLBACK_MODEL=${MODEL}"
echo ""

exec "${SERVER_BIN}" \
  --model "${MODEL}" \
  --host "${HOST}" \
  --port "${PORT}" \
  --max-tokens 2048
