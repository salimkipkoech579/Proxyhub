-- ProxyHub PostgreSQL schema. Safe to run repeatedly during application startup.

CREATE TABLE IF NOT EXISTS customers (
  email TEXT PRIMARY KEY,
  password_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  welcome_email_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (welcome_email_status IN ('PENDING', 'SENT', 'FAILED'))
);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS password_hash TEXT;

CREATE TABLE IF NOT EXISTS wallet_accounts (
  email TEXT PRIMARY KEY REFERENCES customers(email) ON DELETE CASCADE,
  balance_kes BIGINT NOT NULL DEFAULT 0 CHECK (balance_kes >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wallet_topups (
  reference TEXT PRIMARY KEY,
  email TEXT NOT NULL REFERENCES customers(email),
  amount_kes BIGINT NOT NULL CHECK (amount_kes BETWEEN 100 AND 500000),
  status TEXT NOT NULL CHECK (status IN (
    'INITIALIZING',
    'PENDING',
    'PAID',
    'FAILED',
    'REVIEW_REQUIRED',
    'INITIALIZATION_FAILED'
  )),
  paystack_transaction_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ,
  verification_note TEXT
);
CREATE INDEX IF NOT EXISTS wallet_topups_email_created_idx
  ON wallet_topups(email, created_at DESC);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL REFERENCES customers(email),
  transaction_type TEXT NOT NULL CHECK (transaction_type IN (
    'TOP_UP',
    'PROXY_PURCHASE',
    'REFUND',
    'ADJUSTMENT'
  )),
  amount_kes BIGINT NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS wallet_transactions_email_created_idx
  ON wallet_transactions(email, created_at DESC);

CREATE TABLE IF NOT EXISTS proxy_products (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL,
  category_name TEXT NOT NULL,
  country_id TEXT NOT NULL,
  country_name TEXT NOT NULL,
  proxy_type TEXT NOT NULL,
  rotation TEXT NOT NULL,
  duration_days INTEGER NOT NULL CHECK (duration_days BETWEEN 1 AND 365),
  price_kes BIGINT NOT NULL CHECK (price_kes > 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS proxy_products_category_country_idx
  ON proxy_products(category_id, country_id)
  WHERE active = TRUE;

CREATE TABLE IF NOT EXISTS proxy_orders (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL REFERENCES customers(email),
  product_id TEXT NOT NULL REFERENCES proxy_products(id),
  country_name TEXT NOT NULL,
  proxy_type TEXT NOT NULL,
  duration_days INTEGER NOT NULL,
  amount_kes BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'FULFILLMENT_PENDING',
    'ACTIVE',
    'EXPIRED',
    'CANCELLED'
  )),
  encrypted_credentials JSONB,
  delivered_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  replacement_count INTEGER NOT NULL DEFAULT 0 CHECK (replacement_count BETWEEN 0 AND 1),
  replacement_status TEXT CHECK (replacement_status IN ('PENDING', 'APPROVED', 'DECLINED')),
  replacement_reason TEXT,
  replacement_requested_at TIMESTAMPTZ,
  replacement_decision_at TIMESTAMPTZ,
  replacement_decision_note TEXT,
  replaced_at TIMESTAMPTZ,
  request_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ,
  UNIQUE (email, request_key)
);
CREATE INDEX IF NOT EXISTS proxy_orders_customer_created_idx
  ON proxy_orders(email, created_at DESC);
CREATE INDEX IF NOT EXISTS proxy_orders_admin_queue_idx
  ON proxy_orders(status, replacement_status, created_at);

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL REFERENCES customers(email),
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'CLOSED')),
  admin_reply TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS support_tickets_customer_created_idx
  ON support_tickets(email, created_at DESC);

CREATE TABLE IF NOT EXISTS legacy_orders (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  amount_kes BIGINT NOT NULL CHECK (amount_kes >= 0),
  payment_method TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  payload JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS legacy_orders_email_created_idx
  ON legacy_orders(email, created_at DESC);