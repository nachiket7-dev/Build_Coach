CREATE TABLE orders (
  id UUID PRIMARY KEY,
  total_cents TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT now()
);
