"""
Modal serverless GPU deployment for Build Coach's separate LLM inference tier.
Uses Modal Starter free compute credits ($30/month) and scales to zero when idle.

Deploy:
  .venv-ml/bin/pip install modal
  modal secret create build-coach-llm MODAL_LLM_TOKEN=<your-secret>
  modal deploy ml/deploy/modal_vllm.py
"""
import os
import subprocess

try:
    import modal
except ImportError:
    modal = None


MODEL_NAME = os.environ.get("VLLM_MODEL", "Qwen/Qwen2.5-Coder-7B-Instruct-AWQ")

if modal is not None:
    app = modal.App("build-coach-llm")
    vllm_image = (
        modal.Image.debian_slim(python_version="3.11")
        .pip_install("vllm>=0.6.4", "huggingface_hub")
    )

    @app.function(
        image=vllm_image,
        gpu="L4",
        scaledown_window=120,
        min_containers=0,
        secrets=[modal.Secret.from_name("build-coach-llm")],
    )
    @modal.web_server(port=8000, startup_timeout=300)
    def serve():
        token = os.environ.get("MODAL_LLM_TOKEN", "local")
        cmd = [
            "python",
            "-m",
            "vllm.entrypoints.openai.api_server",
            "--model",
            MODEL_NAME,
            "--host",
            "0.0.0.0",
            "--port",
            "8000",
            "--max-model-len",
            "4096",
            "--api-key",
            token,
        ]
        lora_repo = os.environ.get("VLLM_LORA_REPO")
        if lora_repo:
            cmd.extend(["--enable-lora", "--lora-modules", f"coach-1.5b={lora_repo}"])
        subprocess.Popen(cmd)
