---
title: "Custom domains for your SaaS with Cloudflare for SaaS and Workers"
description: "Let every customer serve your app on their own domain: Cloudflare for SaaS custom hostnames issue the certificates, and one Worker maps each Host header to a tenant in D1."
services: [worker, d1]
tags: [custom-domains, multi-tenant, saas, ssl]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: admin, kind: client, label: Your dashboard }
    - { id: visitor, kind: client, label: Visitor }
    - { id: dns, kind: external, label: Customer DNS }
    - { id: worker, kind: worker, label: Tenant Worker }
    - { id: api, kind: external, label: Cloudflare API }
    - { id: db, kind: d1, label: tenants + hostnames }
  edges:
    - { from: admin, to: worker, label: POST /hostnames }
    - { from: visitor, to: dns, label: status.acme.com }
    - { from: dns, to: worker, label: CNAME to customers }
    - { from: worker, to: api, label: custom_hostnames }
    - { from: worker, to: db, label: Host to tenant }
---

## When to use it

You run a status page product, and every customer wants it on status.theircompany.com instead of yours. They will not move their DNS to you, and you are not going to issue and renew a certificate per customer by hand.

Cloudflare for SaaS does the hard part. You register the customer's hostname on your zone, they add one CNAME, and Cloudflare validates it, issues the certificate and renews it. Your Worker sees the request with the customer's `Host` header and decides which tenant to serve.

It is the wrong choice when tenants live on your own subdomains (`acme.yourapp.com`). A wildcard DNS record and a `*.yourapp.com/*` route do that with no API calls. If every tenant runs its own code, look at Workers for Platforms instead.

## How it works

The Worker answers two kinds of request, and it tells them apart by host.

**Your own host (`APP_HOST`) is the API.** Your dashboard calls it with a bearer token (`ADMIN_TOKEN`):

- `POST /api/tenants/:id/hostnames` with `{ "hostname": "status.acme.com" }` calls `POST /zones/{SAAS_ZONE_ID}/custom_hostnames` with `{ hostname, ssl: { method: "http", type: "dv" } }`. It stores the returned id in D1 and returns the records the customer must set: a CNAME to `CNAME_TARGET`, plus any TXT records from `ownership_verification` and `ssl.validation_records`.
- `GET /api/tenants/:id/hostnames/:hostname` reads `GET /custom_hostnames/{id}` and writes `status` and `ssl.status` back to D1. Show this in your UI until both say `active`.
- `DELETE /api/tenants/:id/hostnames/:hostname` calls `DELETE /custom_hostnames/{id}`, then drops the row.

The token needs one permission on the SaaS zone: SSL and Certificates Edit. It goes in a secret, never in `vars`.

**Every other host is a customer's domain.** The `*/*` route on the zone catches traffic for every custom hostname that CNAMEs to `customers.example.com`. The Worker resolves the `Host` header to a tenant in three steps:

1. A `Map` in isolate memory, for 60 seconds.
2. `caches.default`, for 5 minutes (`cache-control: public, max-age=300`).
3. D1: `SELECT ... FROM hostnames JOIN tenants`.

A hit is cached. A miss is not, so a hostname that goes live is served at once instead of 404ing for five minutes. Unknown hosts get a 404.

Requests under `/.well-known/acme-challenge/` and `/.well-known/pki-validation/` pass straight through with `fetch(request)`. The Cloudflare docs warn that a `*/*` Worker can swallow the certificate validation requests otherwise.

## How it breaks in production

**The hostname is gone from Cloudflare, but your database still has it.** Your row points at an id, and `GET /custom_hostnames/{id}` returns 404. The customer's domain stops working while your UI says it is connected. Your database and the zone are two sources of truth, and nothing keeps them in step. The `GET` route reports `missing` when it sees the 404. A `POST` for the same hostname creates it again and replaces the stored id, so "connect it again" is one click instead of a support ticket.

**A delete that 404s must count as success.** If Cloudflare no longer has the hostname, `DELETE` returns 404. Treat that as an error and the customer can never remove the domain from your app: every attempt fails, and the row stays forever. The hostname is gone, which is what they asked for.

**Two tenants claim the same hostname.** Cloudflare returns 409 if the hostname is already on the zone. Check your own table first (the `hostname` column is the primary key) and return a 409 that says another tenant has it. Also refuse hostnames on your own domain: the docs say a custom hostname must not match the zone name, and a customer should never claim `customers.example.com`.

**Hostnames cost money, so cap them.** Cloudflare for SaaS includes 100 hostnames and bills each one after that. Polystatus allows five per page. Without a cap, one script can register a thousand domains on your bill. This example returns 409 at five.

**A removed domain keeps serving for a few minutes.** `DELETE` clears the cache in the location that handled it and in that one isolate. Every other location keeps its `caches.default` entry for up to 5 minutes, plus up to 60 seconds in memory. That is the price of not hitting D1 on every request. If a tenant must vanish instantly, lower the TTLs.

**Your schema change takes every custom domain down.** When Polystatus moved hostnames into their own table, the PR carried a warning: apply the migration before the Worker deploys, or custom domains stop resolving. The lookup query reads the new table, and a missing table means every customer host returns an error. Run `wrangler d1 migrations apply` first, every time.

## Deploy

You need a zone on Cloudflare (`example.com` below) with Cloudflare for SaaS turned on.

1. Add a proxied `AAAA` record `customers.example.com` pointing to `100::`. Nothing answers on that address; the Worker is the origin.
2. Set it as the fallback origin, in **SSL/TLS > Custom Hostnames**, or with the API:

   ```sh
   curl -X PUT "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/custom_hostnames/fallback_origin" \
     -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" \
     --data '{"origin":"customers.example.com"}'
   ```

3. Create an API token with **Zone > SSL and Certificates > Edit** on that zone.
4. Set `SAAS_ZONE_ID`, `CNAME_TARGET` and `APP_HOST` in `wrangler.jsonc`, and add the routes:

   ```jsonc
   "routes": [
     { "pattern": "app.example.com", "custom_domain": true },
     { "pattern": "*/*", "zone_name": "example.com" }
   ]
   ```

5. Deploy:

   ```sh
   npm install
   npx wrangler d1 migrations apply tenants --remote
   npx wrangler secret put CLOUDFLARE_API_TOKEN
   npx wrangler secret put ADMIN_TOKEN
   npx wrangler deploy
   ```

Connect a domain for the seeded `acme` tenant, then add the CNAME it returns at the customer's DNS provider:

```sh
curl -X POST https://app.example.com/api/tenants/acme/hostnames \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  --data '{"hostname":"status.acme.com"}'
```
