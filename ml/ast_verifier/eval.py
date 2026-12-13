import json
from pathlib import Path
import torch
from torch.utils.data import DataLoader
from model import AstTransformerVerifier
from train import JsonlAstDataset, evaluate, pick_device


def main():
    root = Path(__file__).resolve().parents[2]
    ckpt = torch.load(root / "ml" / "artifacts" / "ast-verifier.pt", map_location="cpu")
    test_ds = JsonlAstDataset(root / "ml" / "data" / "ast_test.jsonl")
    loader = DataLoader(test_ds, batch_size=128)

    device = pick_device()
    model = AstTransformerVerifier(vocab_size=ckpt["vocab_size"]).to(device)
    model.load_state_dict(ckpt["model"])

    loss, accs = evaluate(model, loader, device)
    print(f"Test Evaluation ({len(test_ds)} held-out samples): loss={loss:.4f} | impl_acc={accs[0]:.3f} auth_acc={accs[1]:.3f} crud_acc={accs[2]:.3f}")


if __name__ == "__main__":
    main()
