"""
Trains a QLoRA + DPO adapter on Qwen2.5-Coder-1.5B-Instruct-4bit using Apple MLX
(sized specifically for 18GB M3 Pro unified RAM: batch_size=1, max_seq_length=1536).

Requires: uv pip install mlx-lm-lora
Important: Stop any local 7B inference server (mlx_lm.server) before running DPO training.
"""
import subprocess
import sys
from pathlib import Path


def main():
    root = Path(__file__).resolve().parents[2]
    data_dir = root / "ml" / "data"
    adapter_dir = root / "ml" / "artifacts" / "qwen25-1.5b-dpo-adapter"
    adapter_dir.mkdir(parents=True, exist_ok=True)

    if not (data_dir / "dpo_pairs.jsonl").exists():
        subprocess.run([sys.executable, str(root / "ml" / "dpo_coach" / "build_dpo_pairs.py")], check=True)

    cmd = [
        sys.executable,
        "-m",
        "mlx_lm_lora.train",
        "--model",
        "mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit",
        "--train",
        "--train-mode",
        "dpo",
        "--data",
        str(data_dir),
        "--batch-size",
        "1",
        "--max-seq-length",
        "1536",
        "--iters",
        "300",
        "--learning-rate",
        "1e-5",
        "--adapter-path",
        str(adapter_dir),
    ]
    print("Running MLX DPO training:", " ".join(cmd))
    subprocess.run(cmd, check=True)


if __name__ == "__main__":
    main()
