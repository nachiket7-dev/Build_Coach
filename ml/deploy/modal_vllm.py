"""
Modal serverless GPU deployment for Build Coach's Qwen 2.5 Coder 7B inference tier.
Uses Modal Starter free compute credits ($30/month), persistent Volume caches for fast cold starts,
prefix caching, and scale-to-zero (`min_containers=0`) so idle time costs $0.00.

Setup & Deploy:
  1. .venv-ml/bin/modal setup
  2. .venv-ml/bin/modal secret create build-coach-llm MODAL_LLM_TOKEN=<your-secret>
  3. .venv-ml/bin/modal run ml/deploy/modal_vllm.py::download_weights   # optional CPU pre-cache
  4. .venv-ml/bin/modal deploy ml/deploy/modal_vllm.py
"""
import os
import subprocess
from pathlib import Path

try:
    import modal
except ImportError:
    modal = None


MODEL_NAME = os.environ.get("VLLM_MODEL", "Qwen/Qwen2.5-Coder-7B-Instruct-AWQ")
HF_CACHE_PATH = "/root/.cache/huggingface"
VLLM_CACHE_PATH = "/root/.cache/vllm"
ADAPTER_ROOT = "/adapters"
DEFAULT_ADAPTER_DIR = f"{ADAPTER_ROOT}/coach-7b"

if modal is not None:
    app = modal.App("build-coach-llm")
    hf_cache_vol = modal.Volume.from_name("huggingface-cache", create_if_missing=True)
    vllm_cache_vol = modal.Volume.from_name("vllm-cache", create_if_missing=True)
    adapter_vol = modal.Volume.from_name("build-coach-dpo-adapters", create_if_missing=True)

    vllm_image = (
        modal.Image.from_registry("nvidia/cuda:12.4.1-devel-ubuntu22.04", add_python="3.11")
        .entrypoint([])
        .pip_install("vllm>=0.7.3,<0.9", "huggingface-hub[hf_transfer]>=0.28")
        .env({
            "HF_HUB_CACHE": HF_CACHE_PATH,
            "VLLM_CACHE_ROOT": VLLM_CACHE_PATH,
            "HF_XET_HIGH_PERFORMANCE": "1",
        })
    )

    @app.function(
        image=vllm_image,
        cpu=4,
        memory=8192,
        timeout=1800,
        volumes={HF_CACHE_PATH: hf_cache_vol},
    )
    def download_weights(model_name: str = MODEL_NAME):
        """Pre-downloads HF model weights onto the persistent volume using CPU (saves L4 GPU minutes)."""
        from huggingface_hub import snapshot_download

        path = snapshot_download(repo_id=model_name)
        hf_cache_vol.commit()
        print(f"Cached {model_name} on Modal Volume at {path}")

    @app.function(
        image=vllm_image,
        gpu="L4",
        min_containers=0,
        max_containers=1,
        scaledown_window=180,
        volumes={
            HF_CACHE_PATH: hf_cache_vol,
            VLLM_CACHE_PATH: vllm_cache_vol,
            ADAPTER_ROOT: adapter_vol,
        },
        secrets=[modal.Secret.from_name("build-coach-llm")],
    )
    @modal.concurrent(max_inputs=16)
    @modal.web_server(port=8000, startup_timeout=300)
    def serve():
        token = os.environ.get("MODAL_LLM_TOKEN", "local")
        serve_merged = os.environ.get("VLLM_SERVE_MERGED", "") == "1"
        merged_dir = Path(f"{DEFAULT_ADAPTER_DIR}-merged")
        model_ref = str(merged_dir) if (serve_merged and (merged_dir / "config.json").exists()) else MODEL_NAME

        cmd = [
            "vllm",
            "serve",
            model_ref,
            "--host",
            "0.0.0.0",
            "--port",
            "8000",
            "--served-model-name",
            MODEL_NAME,
            "--dtype",
            "half",
            "--gpu-memory-utilization",
            "0.90",
            "--max-model-len",
            "8192",
            "--enable-prefix-caching",
            "--api-key",
            token,
        ]

        lora_repo = os.environ.get("VLLM_LORA_REPO", "").strip()
        local_adapter = Path(DEFAULT_ADAPTER_DIR)
        lora_target = lora_repo or (str(local_adapter) if (local_adapter / "adapter_config.json").exists() else "")
        if lora_target and not serve_merged:
            cmd.extend(["--enable-lora", "--max-loras", "2", "--lora-modules", f"coach-7b={lora_target}"])

        print(f"Launching vLLM server ({model_ref}, lora={lora_target or 'none'})...")
        subprocess.Popen(cmd)
