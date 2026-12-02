ALTER TABLE products ADD COLUMN price_version integer NOT NULL DEFAULT 1;

CREATE TABLE checkout_attempts (
    account_id uuid NOT NULL REFERENCES accounts(id),
    operation text NOT NULL CHECK (operation IN ('sale', 'order')),
    request_key uuid NOT NULL,
    cart jsonb NOT NULL,
    response jsonb,
    PRIMARY KEY (account_id, operation, request_key)
);

CREATE INDEX orders_page ON orders (created_at DESC, id DESC);
CREATE INDEX orders_customer_page ON orders (customer_id, created_at DESC, id DESC);
