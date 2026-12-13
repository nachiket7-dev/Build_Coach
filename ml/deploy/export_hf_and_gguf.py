"""
Exports portable artifacts from local training and optionally converts + publishes to Hugging Face Hub:
  1. ml/artifacts/ast-verifier.int8.onnx + ast_vocab.json (CPU-only ONNX)
  2. Standard Hugging Face fused weights (--fuse) via mlx_lm.fuse (--de-quantize) for vLLM / llama.cpp GGUF
  3. Optional GGUF Q4_K_M conversion (--gguf --llama-cpp-dir <path>)
  4. Optional Hugging Face Hub upload (--upload, requires HF_MODEL_REPO and HF_TOKEN)
"""
import argparse
import os
import subprocess
import sys
from pathlib import Path


def run(cmd: list[str]):
    print("+", " ".join(cmd))
    subprocess.run(cmd, check=True)


def main():
    parser = argparse.ArgumentParser(description="Package & publish Build Coach ML artifacts")
    parser.add_argument("--fuse", action="store_true", help="Fuse MLX LoRA adapter into standard HF safetensors")
    parser.add_argument("--gguf", action="store_true", help="Convert fused HF model to Q4_K_M GGUF (requires --llama-cpp-dir)")
    parser.add_argument("--llama-cpp-dir", default=os.environ.get("LLAMA_CPP_DIR", ""), help="Path to cloned llama.cpp repo")
    parser.add_argument("--upload", action="store_true", help="Upload artifacts to Hugging Face Hub")
    args = parser.parse_args()

    root = Path(__file__).resolve().parents[2]
    art_dir = root / "ml" / "artifacts"
    onnx_file = art_dir / "ast-verifier.int8.onnx"
    vocab_file = art_dir / "ast_vocab.json"
    adapter_dir = art_dir / "qwen25-1.5b-dpo-adapter"
    fused_dir = art_dir / "qwen25-1.5b-dpo-hf"
    gguf_file = art_dir / "coach-1.5b.Q4_K_M.gguf"

    if not onnx_file.exists():
        raise FileNotFoundError(f"Missing {onnx_file}. Run ml/ast_verifier/export_onnx.py first.")
    print(f"Verified ONNX artifact: {onnx_file} ({onnx_file.stat().st_size / 1e6:.2f} MB)")

    if args.fuse:
        if not adapter_dir.exists():
            raise FileNotFoundError(f"Missing {adapter_dir}. Run ml/dpo_coach/train_dpo.py first.")
        run([
            sys.executable,
            "-m",
            "mlx_lm.fuse",
            "--model",
            "mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit",
            "--adapter-path",
            str(adapter_dir),
            "--save-path",
            str(fused_dir),
            "--de-quantize",
        ])

    if args.gguf:
        if not fused_dir.exists():
            raise FileNotFoundError("Run with --fuse before --gguf so HF safetensors exist.")
        if not args.llama_cpp_dir:
            raise ValueError("Specify --llama-cpp-dir (path to llama.cpp containing convert_hf_to_gguf.py).")
        llama_dir = Path(args.llama_cpp_dir)
        f16_gguf = art_dir / "coach-1.5b.f16.gguf"
        run([sys.executable, str(llama_dir / "convert_hf_to_gguf.py"), str(fused_dir), "--outfile", str(f16_gguf), "--outtype", "f16"])
        quant_bin = llama_dir / "build" / "bin" / "llama-quantize"
        if quant_bin.exists():
            run([str(quant_bin), str(f16_gguf), str(gguf_file), "Q4_K_M"])
        else:
            print(f"Created {f16_gguf}. Build llama-quantize to compress to Q4_K_M at {gguf_file}.")

    if args.upload:
        from huggingface_hub import HfApi

        repo_id = os.environ.get("HF_MODEL_REPO")
        token = os.environ.get("HF_TOKEN")
        if not repo_id or not token:
            raise EnvironmentError("Set HF_MODEL_REPO and HF_TOKEN to upload artifacts.")

        api = HfApi(token=token)
        api.create_repo(repo_id=repo_id, exist_ok=True)
        api.upload_file(path_or_fileobj=str(onnx_file), path_in_repo="ast-verifier.int8.onnx", repo_id=repo_id)
        api.upload_file(path_or_fileobj=str(vocab_file), path_in_repo="ast_vocab.json", repo_id=repo_id)
        if fused_dir.exists():
            api.upload_folder(folder_path=str(fused_dir), path_in_repo="qwen25-1.5b-dpo-hf", repo_id=repo_id)
        if gguf_file.exists():
            api.upload_file(path_or_fileobj=str(gguf_file), path_in_repo=gguf_file.name, repo_id=repo_id)
        print(f"Published Build Coach ML artifacts to https://huggingface.co/{repo_id}")


if __name__ == "__main__":
    main()
