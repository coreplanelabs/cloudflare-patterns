---
title: "Caching in Cloudflare Workers: memory, the Cache API and KV"
description: "A read-through cache for Cloudflare Workers in three layers: isolate memory, the Cache API and Workers KV, in front of a D1 database, with writes that update the cache."
services: [worker, kv, d1]
tags: [caching, read-through, cache-api, d1]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: Client }
    - { id: api, kind: worker, label: API Worker }
    - { id: kv, kind: kv, label: CACHE }
    - { id: db, kind: d1, label: products }
  edges:
    - { from: client, to: api, label: GET /products/:id }
    - { from: api, to: kv, label: "get, cacheTtl 60" }
    - { from: api, to: db, label: on miss }
---

## When to use it

You run a shop on Workers, and every page reads the same product rows from D1. Traffic doubles, and so does your D1 bill, for data that changes twice a week.

Use this when values are read far more often than they change, and a reader can see a value that is a minute or two old. Product data, feature flags, settings and permissions all fit.

Don't use it when a change must apply on the next request everywhere. Read the source of truth for that, or put the value in a [Durable Object](/patterns/cloudflare-durable-objects-rpc). For small traffic, memory plus KV is enough. Add the Cache API when many isolates in one data centre ask for the same keys.

## How it works

`GET /products/<id>` looks in four places and stops at the first hit:

1. Isolate memory. A `Map` at module scope, 30 second TTL, capped at 1,000 entries. Free, but every isolate has its own copy and can be evicted at any time.
2. The Cache API. `caches.default.match()` on an internal URL such as `https://cache.internal/products/mug`, stored with `max-age=60`. Shared by every isolate in one data centre.
3. Workers KV. `env.CACHE.get(key, { cacheTtl: 60 })`. Global. The first read in a data centre goes to KV's central store, and later reads there come from KV's local cache.
4. D1. The source of truth.

A miss fills the layers above it in `ctx.waitUntil()`, so the response doesn't wait for those writes. The `x-cache-source` header tells you which layer answered.

"Not found" goes into memory and the Cache API, never into KV. Those copies expire within 90 seconds on their own. A copy in KV would sit there until someone deleted it.

If D1 throws, you get `503` with `retry-after`, not `404`. A lookup that failed is not a lookup that found nothing.

`PUT /products/<id>` writes D1, then `env.CACHE.put()`, then drops the memory entry and calls `caches.default.delete()`. That delete only clears the data centre that ran the write. Everywhere else serves its copy until the TTLs run out: 30 seconds in memory, 60 in the Cache API, 60 in KV's cache. A change takes a little over two minutes to reach everyone.

## How it breaks in production

**The Cache API did nothing on `workers.dev`.** Every read skipped straight to KV. `caches.default` only stores responses on a custom domain. On `workers.dev`, `put()` succeeds and `match()` never finds anything. Nothing errors, so you won't notice. Test the edge layer on a custom domain.

**A change took two minutes to show up.** Someone turned a setting off and requests kept using it. Each layer serves its copy until its TTL runs out, and `cache.delete()` clears one data centre. That's the design. Tell your users about the delay, or lower the TTLs.

**A cached "no" kept saying no.** We wrote a refusal to KV like any other value. The condition behind it cleared, and requests were still refused until someone deleted the key by hand. Negative answers now live only in memory and the Cache API, which expire on their own.

**A `401` during an outage lost data.** In the ingest service this came from, a D1 outage made a token lookup throw, and the Worker answered `401`. OpenTelemetry exporters treat `401` as final and dropped their batches. They retry a `503`. A failed lookup now answers `503`, and only a real miss answers `401` or `404`.

## Deploy

```sh
npm install
npx wrangler deploy
npx wrangler d1 migrations apply products --remote
npx wrangler secret put ADMIN_TOKEN
curl -i https://<your-domain>/products/mug
curl -X PUT https://<your-domain>/products/mug -H "authorization: Bearer $ADMIN_TOKEN" \
  -d '{"name":"Coffee mug","priceCents":1500}'
```
