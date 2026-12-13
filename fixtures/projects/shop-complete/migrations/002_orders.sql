CREATE TABLE orders (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES users(id),
  total_cents INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT now()
);
