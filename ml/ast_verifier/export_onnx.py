from pathlib import Path
import torch
from onnxruntime.quantization import QuantType, quantize_dynamic
from model import AstTransformerVerifier


def main():
    root = Path(__file__).resolve().parents[2]
    ckpt_path = root / "ml" / "artifacts" / "ast-verifier.pt"
    fp32_onnx = root / "ml" / "artifacts" / "ast-verifier.onnx"
    int8_onnx = root / "ml" / "artifacts" / "ast-verifier.int8.onnx"

    ckpt = torch.load(ckpt_path, map_location="cpu")
    model = AstTransformerVerifier(vocab_size=ckpt["vocab_size"])
    model.load_state_dict(ckpt["model"])
    model.eval()

    dummy_tok = torch.ones((1, 192), dtype=torch.long)
    dummy_dep = torch.ones((1, 192), dtype=torch.long)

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
    print(f"Exported FP32 ({fp32_onnx.stat().st_size / 1e6:.1f} MB) and quantized INT8 ({int8_onnx.stat().st_size / 1e6:.1f} MB) to {int8_onnx}")


if __name__ == "__main__":
    main()
