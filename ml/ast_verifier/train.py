import json
from pathlib import Path
import time
import torch
import torch.nn as nn
from torch.utils.data import Dataset, DataLoader
from model import AstTransformerVerifier


class JsonlAstDataset(Dataset):
    def __init__(self, path: Path):
        self.rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
        self.tok = torch.tensor([r["tokenIds"] for r in self.rows], dtype=torch.long)
        self.dep = torch.tensor([r["depthIds"] for r in self.rows], dtype=torch.long)
        self.y_impl = torch.tensor([r["implQuality"] for r in self.rows], dtype=torch.long)
        self.y_auth = torch.tensor([r["authStrength"] for r in self.rows], dtype=torch.long)
        self.y_crud = torch.tensor([r["crudIntent"] for r in self.rows], dtype=torch.long)

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, idx):
        return (
            self.tok[idx],
            self.dep[idx],
            self.y_impl[idx],
            self.y_auth[idx],
            self.y_crud[idx],
        )


def pick_device() -> torch.device:
    if torch.backends.mps.is_available():
        return torch.device("mps")
    if torch.cuda.is_available():
        return torch.device("cuda")
    return torch.device("cpu")


def evaluate(model: nn.Module, loader: DataLoader, device: torch.device):
    model.eval()
    correct = [0, 0, 0]
    total = 0
    loss_sum = 0.0
    ce = nn.CrossEntropyLoss()
    with torch.no_grad():
        for tok, dep, y_impl, y_auth, y_crud in loader:
            tok, dep = tok.to(device), dep.to(device)
            y_impl, y_auth, y_crud = y_impl.to(device), y_auth.to(device), y_crud.to(device)
            l_impl, l_auth, l_crud = model(tok, dep)
            loss = ce(l_impl, y_impl) + ce(l_auth, y_auth) + ce(l_crud, y_crud)
            loss_sum += float(loss.item()) * tok.size(0)
            correct[0] += int((l_impl.argmax(-1) == y_impl).sum().item())
            correct[1] += int((l_auth.argmax(-1) == y_auth).sum().item())
            correct[2] += int((l_crud.argmax(-1) == y_crud).sum().item())
            total += tok.size(0)
    return loss_sum / max(total, 1), [c / max(total, 1) for c in correct]


def main():
    root = Path(__file__).resolve().parents[2]
    vocab = json.loads((root / "ml" / "artifacts" / "ast_vocab.json").read_text())
    train_ds = JsonlAstDataset(root / "ml" / "data" / "ast_train.jsonl")
    val_ds = JsonlAstDataset(root / "ml" / "data" / "ast_val.jsonl")
    max_len = len(train_ds.rows[0]["tokenIds"]) if train_ds.rows else 256

    train_loader = DataLoader(train_ds, batch_size=128, shuffle=True)
    val_loader = DataLoader(val_ds, batch_size=256)

    device = pick_device()
    model = AstTransformerVerifier(vocab_size=len(vocab), max_len=max_len).to(device)
    params = sum(p.numel() for p in model.parameters())
    print(f"Training AstTransformerVerifier ({params:,} params, max_len={max_len}, vocab={len(vocab)}) on {device}, train={len(train_ds)}, val={len(val_ds)}")

    epochs = 5
    opt = torch.optim.AdamW(model.parameters(), lr=4e-4, weight_decay=0.01)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs, eta_min=1e-5)
    ce = nn.CrossEntropyLoss(label_smoothing=0.05)
    best_acc = 0.0
    out_ckpt = root / "ml" / "artifacts" / "ast-verifier.pt"

    for epoch in range(1, epochs + 1):
        t0 = time.time()
        model.train()
        total_loss = 0.0
        for tok, dep, y_impl, y_auth, y_crud in train_loader:
            tok, dep = tok.to(device), dep.to(device)
            y_impl, y_auth, y_crud = y_impl.to(device), y_auth.to(device), y_crud.to(device)
            opt.zero_grad()
            l_impl, l_auth, l_crud = model(tok, dep)
            loss = ce(l_impl, y_impl) + ce(l_auth, y_auth) + 1.35 * ce(l_crud, y_crud)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            total_loss += float(loss.item()) * tok.size(0)

        scheduler.step()
        val_loss, val_accs = evaluate(model, val_loader, device)
        mean_acc = (val_accs[0] + val_accs[1] + 1.2 * val_accs[2]) / 3.2
        print(
            f"Epoch {epoch:02d} ({time.time() - t0:.1f}s) | "
            f"train_loss={total_loss / len(train_ds):.4f} | val_loss={val_loss:.4f} | "
            f"impl={val_accs[0]:.3f} auth={val_accs[1]:.3f} crud={val_accs[2]:.3f}"
        )
        if mean_acc >= best_acc:
            best_acc = mean_acc
            torch.save({"model": model.state_dict(), "vocab_size": len(vocab), "max_len": max_len}, out_ckpt)

    print(f"Saved best checkpoint (weighted_acc={best_acc:.4f}) to {out_ckpt}")


if __name__ == "__main__":
    main()
