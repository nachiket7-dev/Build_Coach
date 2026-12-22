import json
import time
from pathlib import Path
import numpy as np
import onnxruntime as ort
import torch
from onnxruntime.quantization import QuantType, quantize_dynamic
from model import AstTransformerVerifier


def main():
    root = Path(__file__).resolve().parents[2]
    ckpt_path = root / "ml" / "artifacts" / "ast-verifier.pt"
    fp32_onnx = root / "ml" / "artifacts" / "ast-verifier.onnx"
    int8_onnx = root / "ml" / "artifacts" / "ast-verifier.int8.onnx"

    ckpt = torch.load(ckpt_path, map_location="cpu")
    max_len = int(ckpt.get("max_len", 256))
    model = AstTransformerVerifier(vocab_size=ckpt["vocab_size"], max_len=max_len)
    model.load_state_dict(ckpt["model"])
    model.eval()

    dummy_tok = torch.ones((1, max_len), dtype=torch.long)
    dummy_dep = torch.ones((1, max_len), dtype=torch.long)

    torch.onnx.export(
        model,
        (dummy_tok, dummy_dep),
        str(fp32_onnx),
        input_names=["token_ids", "depth_ids"],
        output_names=["impl_logits", "auth_logits", "crud_logits"],
        dynamic_axes={
            "token_ids": {0: "batch"},
            "depth_ids": {0: "batch"},
            "impl_logits": {0: "batch"},
            "auth_logits": {0: "batch"},
            "crud_logits": {0: "batch"},
        },
        opset_version=17,
        dynamo=False,
    )
    quantize_dynamic(str(fp32_onnx), str(int8_onnx), weight_type=QuantType.QInt8)

    # Verify FP32 vs INT8 parity on real-world / held-out inputs
    eval_file = root / "ml" / "data" / "ast_realworld_eval.jsonl"
    if not eval_file.exists():
        eval_file = root / "ml" / "data" / "ast_test.jsonl"
    sample_rows = [json.loads(line) for line in eval_file.read_text().splitlines() if line.strip()][:32]
    tok_np = np.array([r["tokenIds"] for r in sample_rows], dtype=np.int64)
    dep_np = np.array([r["depthIds"] for r in sample_rows], dtype=np.int64)

    fp32_sess = ort.InferenceSession(str(fp32_onnx))
    int8_sess = ort.InferenceSession(str(int8_onnx))

    t0 = time.time()
    fp32_out = fp32_sess.run(None, {"token_ids": tok_np, "depth_ids": dep_np})
    int8_t0 = time.time()
    int8_out = int8_sess.run(None, {"token_ids": tok_np, "depth_ids": dep_np})
    int8_ms = (time.time() - int8_t0) * 1000.0

    agreements = [
        float(np.mean(fp32_out[i].argmax(-1) == int8_out[i].argmax(-1)))
        for i in range(3)
    ]
    print(
        f"Exported FP32 ({fp32_onnx.stat().st_size / 1e6:.1f} MB) and INT8 ({int8_onnx.stat().st_size / 1e6:.1f} MB, max_len={max_len}) "
        f"| INT8 parity impl={agreements[0]:.3f} auth={agreements[1]:.3f} crud={agreements[2]:.3f} | batch({len(sample_rows)})={int8_ms:.1f}ms (fp32={(int8_t0 - t0)*1000:.1f}ms)"
    )


if __name__ == "__main__":
    main()
