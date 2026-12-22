import torch
import torch.nn as nn


class AstTransformerVerifier(nn.Module):
    """
    From-scratch Multi-Task AST-Transformer Encoder for route handler and middleware verification.
    Predicts:
      1. impl_quality: real_implementation (0) | partial_logic (1) | stub_or_mock (2)
      2. auth_strength: verified_token_or_session (0) | noop_or_weak (1) | no_auth (2)
      3. crud_intent: create (0) | list (1) | read_one (2) | update (3) | delete (4)
    """

    def __init__(
        self,
        vocab_size: int,
        max_len: int = 256,
        max_depth: int = 16,
        d_model: int = 384,
        nhead: int = 8,
        num_layers: int = 6,
        dim_feedforward: int = 1536,
        dropout: float = 0.1,
    ):
        super().__init__()
        self.vocab_size = vocab_size
        self.max_len = max_len
        self.tok_emb = nn.Embedding(vocab_size, d_model, padding_idx=0)
        self.pos_emb = nn.Embedding(max_len, d_model)
        self.depth_emb = nn.Embedding(max_depth, d_model)
        self.emb_norm = nn.LayerNorm(d_model)
        self.emb_drop = nn.Dropout(dropout)

        encoder_layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=nhead,
            dim_feedforward=dim_feedforward,
            dropout=dropout,
            activation="gelu",
            batch_first=True,
            norm_first=True,
        )
        self.encoder = nn.TransformerEncoder(encoder_layer, num_layers=num_layers, enable_nested_tensor=False)
        self.head_norm = nn.LayerNorm(d_model)

        self.impl_head = nn.Linear(d_model, 3)
        self.auth_head = nn.Linear(d_model, 3)
        self.crud_head = nn.Linear(d_model, 5)

    def forward(self, token_ids: torch.Tensor, depth_ids: torch.Tensor):
        bsz, seq_len = token_ids.shape
        pos = torch.arange(seq_len, device=token_ids.device).unsqueeze(0).expand(bsz, seq_len)
        x = self.tok_emb(token_ids) + self.pos_emb(pos) + self.depth_emb(depth_ids.clamp(0, 15))
        x = self.emb_drop(self.emb_norm(x))

        pad_mask = token_ids.eq(0)
        h = self.encoder(x, src_key_padding_mask=pad_mask)
        cls_repr = self.head_norm(h[:, 0, :])

        return self.impl_head(cls_repr), self.auth_head(cls_repr), self.crud_head(cls_repr)
