CREATE TABLE observations (
	metric TEXT NOT NULL,
	hour INTEGER NOT NULL,
	value REAL NOT NULL,
	PRIMARY KEY (metric, hour)
);

CREATE TABLE forecasts (
	metric TEXT PRIMARY KEY,
	start_hour INTEGER NOT NULL,
	p10 TEXT NOT NULL,
	p50 TEXT NOT NULL,
	p90 TEXT NOT NULL,
	created_at INTEGER NOT NULL
);

CREATE TABLE breaches (
	metric TEXT NOT NULL,
	hour INTEGER NOT NULL,
	value REAL NOT NULL,
	p10 REAL NOT NULL,
	p90 REAL NOT NULL,
	PRIMARY KEY (metric, hour)
);
