"""
Cloud QLoRA DPO fine-tuning for Qwen 2.5 Coder 7B Instruct on Modal serverless L4 (24 GB VRAM).
Trains a PEFT LoRA adapter over `ml/data/dpo_pairs.jsonl` (repair prompts, semantic code audits,
and strict JSON blueprint generation) and saves it into a persistent Modal Volume mounted directly
by `ml/deploy/modal_vllm.py` as `coach-7b`.

Usage:
  npm run ml:dpo:data
  .venv-ml/bin/modal run ml/dpo_coach/train_dpo_modal.py
  .venv-ml/bin/modal run ml/dpo_coach/train_dpo_modal.py --epochs 2 --max-steps -1 --push-to-hf
"""
import json
import os
from pathlib import Path

try:
    import modal
except ImportError:
    modal = None


BASE_MODEL = os.environ.get("DPO_BASE_MODEL", "Qwen/Qwen2.5-Coder-7B-Instruct")
HF_CACHE_PATH = "/root/.cache/huggingface"
ADAPTER_ROOT = "/adapters"
DEFAULT_ADAPTER_SUBDIR = "coach-7b"

if modal is not None:
    app = modal.App("build-coach-dpo-7b")
    hf_cache_vol = modal.Volume.from_name("huggingface-cache", create_if_missing=True)
    adapter_vol = modal.Volume.from_name("build-coach-dpo-adapters", create_if_missing=True)

    dpo_image = (
        modal.Image.from_registry("nvidia/cuda:12.4.1-devel-ubuntu22.04", add_python="3.11")
        .entrypoint([])
        .pip_install(
            "torch>=2.5,<2.7",
            "transformers>=4.49,<4.53",
            "datasets>=3.2,<4.0",
            "accelerate>=1.3,<1.7",
            "peft>=0.14,<0.16",
            "trl>=0.15,<0.18",
            "bitsandbytes>=0.45,<0.47",
            "huggingface-hub[hf_transfer]>=0.28",
        )
        .env({
            "HF_HUB_CACHE": HF_CACHE_PATH,
            "HF_XET_HIGH_PERFORMANCE": "1",
            "TOKENIZERS_PARALLELISM": "false",
        })
    )

    @app.function(
        image=dpo_image,
        gpu="L4",
        timeout=5400,
        volumes={
            HF_CACHE_PATH: hf_cache_vol,
            ADAPTER_ROOT: adapter_vol,
        },
    )
    def train_dpo_remote(
        pairs_jsonl: str,
        base_model: str = BASE_MODEL,
        adapter_name: str = DEFAULT_ADAPTER_SUBDIR,
        epochs: int = 2,
        max_steps: int = -1,
        learning_rate: float = 5e-6,
        merge_16bit: bool = False,
        hf_repo: str = "",
        hf_token: str = "",
    ) -> str:
        import inspect
        import torch
        from datasets import Dataset
        from peft import LoraConfig
        from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
        from trl import DPOConfig, DPOTrainer

        raw_rows = [json.loads(line) for line in pairs_jsonl.splitlines() if line.strip()]
        if not raw_rows:
            raise ValueError("No DPO pairs received for training.")

        formatted = [
            {
                "prompt": [{"role": "user", "content": str(r["prompt"])}],
                "chosen": [{"role": "assistant", "content": str(r["chosen"])}],
                "rejected": [{"role": "assistant", "content": str(r["rejected"])}],
            }
            for r in raw_rows
        ]
        dataset = Dataset.from_list(formatted)
        print(f"Loaded {len(dataset)} conversational DPO preference pairs for {base_model}.")

        tokenizer = AutoTokenizer.from_pretrained(base_model)
        if tokenizer.pad_token is None:
            tokenizer.pad_token = tokenizer.eos_token

        bnb_config = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=torch.bfloat16,
            bnb_4bit_use_double_quant=True,
        )
        model = AutoModelForCausalLM.from_pretrained(
            base_model,
            quantization_config=bnb_config,
            torch_dtype=torch.bfloat16,
            device_map="auto",
        )
        model.config.use_cache = False

        peft_config = LoraConfig(
            r=16,
            lora_alpha=32,
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
            lora_dropout=0.05,
            bias="none",
            task_type="CAUSAL_LM",
        )

        out_dir = Path(ADAPTER_ROOT) / adapter_name
        work_dir = Path("/tmp/dpo_checkpoints")
        work_dir.mkdir(parents=True, exist_ok=True)
        out_dir.mkdir(parents=True, exist_ok=True)

        dpo_cfg_kwargs = {
            "output_dir": str(work_dir),
            "per_device_train_batch_size": 1,
            "gradient_accumulation_steps": 4,
            "learning_rate": learning_rate,
            "num_train_epochs": float(epochs),
            "max_steps": int(max_steps),
            "lr_scheduler_type": "cosine",
            "warmup_ratio": 0.05,
            "beta": 0.1,
            "bf16": True,
            "gradient_checkpointing": True,
            "logging_steps": 10,
            "save_strategy": "no",
            "remove_unused_columns": False,
            "report_to": "none",
        }
        sig_cfg = inspect.signature(DPOConfig.__init__).parameters
        if "max_length" in sig_cfg:
            dpo_cfg_kwargs["max_length"] = 1280
        if "max_prompt_length" in sig_cfg:
            dpo_cfg_kwargs["max_prompt_length"] = 768

        training_args = DPOConfig(**dpo_cfg_kwargs)
        trainer_kwargs = {
            "model": model,
            "ref_model": None,
            "args": training_args,
            "train_dataset": dataset,
            "peft_config": peft_config,
        }
        sig_trainer = inspect.signature(DPOTrainer.__init__).parameters
        if "processing_class" in sig_trainer:
            trainer_kwargs["processing_class"] = tokenizer
        else:
            trainer_kwargs["tokenizer"] = tokenizer

        trainer = DPOTrainer(**trainer_kwargs)
        trainer.train()

        trainer.model.save_pretrained(str(out_dir))
        tokenizer.save_pretrained(str(out_dir))
        print(f"Saved DPO LoRA adapter cleanly to Modal Volume: {out_dir}")

        # Quick JSON sanity probe using the fine-tuned adapter in memory
        test_messages = [
            {
                "role": "user",
                "content": (
                    'Respond with strict JSON only: {"verdict":"implemented"|"stub_or_mock"|"logic_gap","securityFlags":string[],"plainExplanation":"1 sentence"}. '
                    'Handler: router.post("/api/orders", (_req, res) => res.json({ ok: true }));'
                ),
            }
        ]
        input_ids = tokenizer.apply_chat_template(
            test_messages,
            tokenize=True,
            add_generation_prompt=True,
            return_tensors="pt",
        ).to(model.device)
        with torch.inference_mode():
            gen = trainer.model.generate(input_ids=input_ids, max_new_tokens=120, do_sample=False)
        sample = tokenizer.decode(gen[0][input_ids.shape[-1]:], skip_special_tokens=True)
        print("Post-DPO sanity generation:", sample.strip())

        if merge_16bit:
            from peft import PeftModel

            merged_dir = Path(ADAPTER_ROOT) / f"{adapter_name}-merged"
            merged_dir.mkdir(parents=True, exist_ok=True)
            del trainer, model
            torch.cuda.empty_cache()

            fp_model = AutoModelForCausalLM.from_pretrained(base_model, torch_dtype=torch.bfloat16, device_map="cpu")
            peft_loaded = PeftModel.from_pretrained(fp_model, str(out_dir))
            merged = peft_loaded.merge_and_unload()
            merged.save_pretrained(str(merged_dir), safe_serialization=True)
            tokenizer.save_pretrained(str(merged_dir))
            print(f"Saved merged 16-bit HF checkpoint to {merged_dir}")

        adapter_vol.commit()
        hf_cache_vol.commit()

        if hf_repo and hf_token:
            from huggingface_hub import HfApi

            api = HfApi(token=hf_token)
            api.create_repo(repo_id=hf_repo, exist_ok=True)
            api.upload_folder(folder_path=str(out_dir), repo_id=hf_repo)
            print(f"Uploaded DPO LoRA adapter to https://huggingface.co/{hf_repo}")

        return str(out_dir)

    @app.local_entrypoint()
    def main(
        epochs: int = 2,
        max_steps: int = -1,
        learning_rate: float = 5e-6,
        merge_16bit: bool = False,
        push_to_hf: bool = False,
    ):
        root = Path(__file__).resolve().parents[2]
        pairs_path = root / "ml" / "data" / "dpo_pairs.jsonl"
        if not pairs_path.exists():
            raise FileNotFoundError(f"Missing {pairs_path}. Run `npm run ml:dpo:data` first.")
        pairs_jsonl = pairs_path.read_text(encoding="utf-8")
        hf_repo = os.environ.get("HF_MODEL_REPO", "") if push_to_hf else ""
        hf_token = os.environ.get("HF_TOKEN", "") if push_to_hf else ""
        adapter_path = train_dpo_remote.remote(
            pairs_jsonl=pairs_jsonl,
            base_model=BASE_MODEL,
            epochs=epochs,
            max_steps=max_steps,
            learning_rate=learning_rate,
            merge_16bit=merge_16bit,
            hf_repo=hf_repo,
            hf_token=hf_token,
        )
        print(f"Cloud DPO completed. Redeploy Modal vLLM (`modal deploy ml/deploy/modal_vllm.py`) to expose `coach-7b` from {adapter_path}.")
