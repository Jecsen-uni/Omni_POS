CREATE TABLE accounts (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE,
    display_name text NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL CHECK (role IN ('customer', 'employee', 'owner')),
    active boolean NOT NULL DEFAULT true
);

CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_account ON sessions(account_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE store_settings (
    id integer PRIMARY KEY CHECK (id = 1),
    name text NOT NULL,
    receipt_footer text NOT NULL
);
INSERT INTO store_settings VALUES (1, 'Omni POS', 'Thank you for shopping with us.');

CREATE TABLE orders (
    id uuid PRIMARY KEY,
    customer_id uuid NOT NULL REFERENCES accounts(id),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'billed', 'cancelled')),
    items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
    total_cents bigint NOT NULL CHECK (total_cents >= 0),
    receipt_id uuid UNIQUE REFERENCES sales(id),
    handled_by uuid REFERENCES accounts(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'billed') = (receipt_id IS NOT NULL))
);
CREATE INDEX orders_customer_created ON orders(customer_id, created_at DESC);
CREATE INDEX orders_status_created ON orders(status, created_at);
CREATE INDEX sales_created ON sales(created_at);
