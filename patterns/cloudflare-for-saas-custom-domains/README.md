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

A hit is cached and a miss is not, so a hostname that goes live is served at once instead of 404ing for five minutes. Unknown hosts get a 404.

Requests under `/.well-known/acme-challenge/` and `/.well-known/pki-validation/` pass straight through with `fetch(request)`. The Cloudflare docs warn that a `*/*` Worker can swallow the certificate validation requests otherwise.

## Common pitfalls

**The hostname can disappear from Cloudflare while your database still has it.** Your row points at an id, `GET /custom_hostnames/{id}` returns 404, and the customer's domain stops working while your UI still says it's connected. There are two sources of truth here and nothing keeps them in step. The `GET` route reports `missing` when it sees that 404, and a `POST` for the same hostname creates it again and stores the new id, so fixing it is one click for the customer instead of a support ticket.

**Treat a 404 on delete as success.** If Cloudflare no longer has the hostname, `DELETE` returns 404. If you treat that as an error, the customer can never remove the domain: every attempt fails and the row stays forever. The hostname is gone, which is what they asked for.

**Two tenants will try to claim the same hostname.** Cloudflare returns 409 if the hostname is already on the zone. Check your own table first (`hostname` is the primary key) and return a 409 that says another tenant has it. Also refuse hostnames on your own domain. The docs say a custom hostname can't match the zone name, and no customer should be able to claim `customers.example.com`.

**Every hostname costs money, so cap them.** Cloudflare for SaaS includes 100 hostnames and bills each one after that. Without a cap, one script can register a thousand domains on your bill. This example returns 409 at five per tenant.

**A removed domain keeps serving for a few minutes.** `DELETE` clears the cache in the location that handled it and in that one isolate. Everywhere else keeps its `caches.default` entry for up to 5 minutes, plus up to 60 seconds in memory. That's the price of not hitting D1 on every request. If a tenant has to vanish instantly, lower the TTLs.

**Deploy the code before the migration and every custom domain goes down.** The lookup query reads the hostnames table, so if the table isn't there yet, every customer host returns an error. Run `cf d1 migrations apply` before you deploy, every time.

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
4. Set `SAAS_ZONE_ID`, `CNAME_TARGET` and `APP_HOST` in `cloudflare.config.ts`, and add the routes to `worker`:

   ```ts
   domains: ["app.example.com"],
   triggers: [triggers.fetch({ pattern: "*/*", zone: "example.com" })],
   ```

5. Deploy. The first deploy creates the D1 database, so this one time the migration runs after it. `cf d1 list` prints the database's `uuid`. Pass it as `<DATABASE_ID>`.

   ```sh
   npm install
   npx cf deploy
   npx cf d1 list --name tenants
   npx cf d1 migrations apply <DATABASE_ID>
   echo "$CLOUDFLARE_API_TOKEN" | npx cf workers secrets update CLOUDFLARE_API_TOKEN --worker cloudflare-for-saas-custom-domains --type secret_text
   echo "$ADMIN_TOKEN" | npx cf workers secrets update ADMIN_TOKEN --worker cloudflare-for-saas-custom-domains --type secret_text
   ```

Connect a domain for the seeded `acme` tenant, then add the CNAME it returns at the customer's DNS provider:

```sh
curl -X POST https://app.example.com/api/tenants/acme/hostnames \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  --data '{"hostname":"status.acme.com"}'
```
