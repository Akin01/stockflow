CREATE TABLE IF NOT EXISTS order_idempotency (
    key TEXT PRIMARY KEY,
    request_payload TEXT NOT NULL,
    response_payload TEXT
);
