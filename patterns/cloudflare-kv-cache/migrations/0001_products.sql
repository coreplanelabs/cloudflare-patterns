CREATE TABLE products (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	price_cents INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

INSERT INTO products (id, name, price_cents, updated_at) VALUES ('mug', 'Coffee mug', 1200, 0);
