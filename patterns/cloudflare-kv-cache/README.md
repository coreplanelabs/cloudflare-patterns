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

## Common pitfalls

**The Cache API does nothing on `workers.dev`.** `caches.default` only stores responses on a custom domain. On `workers.dev`, `put()` succeeds and `match()` never finds anything, so every read goes straight to KV and nothing tells you. Test the edge layer on a custom domain.

**Changes take a couple of minutes to show up.** Each layer serves its copy until its TTL runs out, and `cache.delete()` only clears one data centre. So when someone turns a setting off, requests keep using it for a while. Either tell your users about the delay or lower the TTLs.

**Don't cache a "no" in KV.** If you write a refusal to KV like any other value, it keeps refusing after the condition behind it clears, until someone deletes the key by hand. Keep negative answers in memory and the Cache API, which expire on their own.

**Answering `401` during an outage loses data.** If the token lookup throws because the database is down and the Worker answers `401`, clients that treat `401` as final drop their data. OpenTelemetry exporters do exactly that, and they'd have retried a `503`. Answer `503` when the lookup fails, and keep `401` and `404` for a real miss.

## Deploy

`cf d1 list` prints the database's `uuid`. Pass it as `<DATABASE_ID>`.

```sh
npm install
npx cf deploy
npx cf d1 list --name products
npx cf d1 migrations apply <DATABASE_ID>
echo "$ADMIN_TOKEN" | npx cf workers secrets update ADMIN_TOKEN --worker cloudflare-kv-cache --type secret_text
curl -i https://<your-domain>/products/mug
curl -X PUT https://<your-domain>/products/mug -H "authorization: Bearer $ADMIN_TOKEN" \
  -d '{"name":"Coffee mug","priceCents":1500}'
```
