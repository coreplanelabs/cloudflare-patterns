CREATE TABLE objects (
	key TEXT PRIMARY KEY,
	size INTEGER NOT NULL,
	etag TEXT NOT NULL,
	content_type TEXT,
	uploaded_at TEXT NOT NULL,
	deleted_at TEXT
);
