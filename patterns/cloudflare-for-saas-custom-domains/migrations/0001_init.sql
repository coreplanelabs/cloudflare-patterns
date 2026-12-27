CREATE TABLE tenants (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	headline TEXT NOT NULL,
	created_at INTEGER NOT NULL
);

CREATE TABLE hostnames (
	hostname TEXT PRIMARY KEY,
	tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
	cloudflare_id TEXT NOT NULL,
	status TEXT NOT NULL,
	ssl_status TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE INDEX hostnames_by_tenant ON hostnames (tenant_id);

INSERT INTO tenants (id, name, headline, created_at) VALUES ('acme', 'Acme', 'All systems operational', 0);
