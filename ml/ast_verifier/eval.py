import json
from pathlib import Path
import sys
import torch
from torch.utils.data import DataLoader
from model import AstTransformerVerifier
from train import JsonlAstDataset, evaluate, pick_device

IMPL_NAMES = ("real_implementation", "partial_logic", "stub_or_mock")
AUTH_NAMES = ("verified_token_or_session", "noop_or_weak", "no_auth")
CRUD_NAMES = ("create", "list", "read_one", "update", "delete")


def inspect_errors(model: torch.nn.Module, rows: list[dict], device: torch.device, label: str):
    if not rows:
        return
    tok = torch.tensor([r["tokenIds"] for r in rows], dtype=torch.long, device=device)
    dep = torch.tensor([r["depthIds"] for r in rows], dtype=torch.long, device=device)
    model.eval()
    with torch.no_grad():
        l_impl, l_auth, l_crud = model(tok, dep)
    p_impl = l_impl.argmax(-1).cpu().tolist()
    p_auth = l_auth.argmax(-1).cpu().tolist()
    p_crud = l_crud.argmax(-1).cpu().tolist()

    mismatches = 0
    for idx, r in enumerate(rows):
        ok_i = p_impl[idx] == r["implQuality"]
        ok_a = p_auth[idx] == r["authStrength"]
        ok_c = p_crud[idx] == r["crudIntent"]
        if not (ok_i and ok_a and ok_c):
            mismatches += 1
            if mismatches <= 10:
                print(
                    f"  [{label} #{idx}] pred=({IMPL_NAMES[p_impl[idx]]}, {AUTH_NAMES[p_auth[idx]]}, {CRUD_NAMES[p_crud[idx]]}) "
                    f"expected=({IMPL_NAMES[r['implQuality']]}, {AUTH_NAMES[r['authStrength']]}, {CRUD_NAMES[r['crudIntent']]})"
                )
    if mismatches > 10:
        print(f"  ... ({mismatches - 10} additional mismatches omitted)")


def main():
    root = Path(__file__).resolve().parents[2]
    ckpt = torch.load(root / "ml" / "artifacts" / "ast-verifier.pt", map_location="cpu")
    max_len = int(ckpt.get("max_len", 256))
    device = pick_device()

    model = AstTransformerVerifier(vocab_size=ckpt["vocab_size"], max_len=max_len).to(device)
    model.load_state_dict(ckpt["model"])

    test_ds = JsonlAstDataset(root / "ml" / "data" / "ast_test.jsonl")
    loader = DataLoader(test_ds, batch_size=128)
    loss, accs = evaluate(model, loader, device)
    print(f"Test Evaluation ({len(test_ds)} held-out samples, max_len={max_len}): loss={loss:.4f} | impl_acc={accs[0]:.3f} auth_acc={accs[1]:.3f} crud_acc={accs[2]:.3f}")

    realworld_path = root / "ml" / "data" / "ast_realworld_eval.jsonl"
    if realworld_path.exists():
        rw_ds = JsonlAstDataset(realworld_path)
        rw_loader = DataLoader(rw_ds, batch_size=64)
        rw_loss, rw_accs = evaluate(model, rw_loader, device)
        print(f"Real-World Benchmark ({len(rw_ds)} unseen handlers): loss={rw_loss:.4f} | impl_acc={rw_accs[0]:.3f} auth_acc={rw_accs[1]:.3f} crud_acc={rw_accs[2]:.3f}")
        inspect_errors(model, rw_ds.rows, device, "realworld")

    if accs[0] < 0.90 or accs[1] < 0.90 or accs[2] < 0.85:
        print("AST Verifier evaluation gate failed.", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
