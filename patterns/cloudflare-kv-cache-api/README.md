---
title: "Cache API responses in Cloudflare Workers KV"
description: "A stale-while-revalidate cache in Workers KV in front of a slow, expensive or rate-limited API: hashed keys, fresh and stale TTLs, background refresh and stale on error."
services: [worker, kv]
tags: [caching, stale-while-revalidate, api, rate-limiting]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: Client }
    - { id: api, kind: worker, label: Cache Worker }
    - { id: kv, kind: kv, label: CACHE }
    - { id: upstream, kind: external, label: Upstream API }
  edges:
    - { from: client, to: api, label: GET /api/* }
    - { from: api, to: kv, label: read entry }
    - { from: api, to: upstream, label: "miss or refresh" }
---

## When to use it

You show customers data from a third-party API that takes two seconds to answer, bills per call and throttles you at 100 requests a minute. Ten people open the same dashboard and you burn the whole budget in one go.

Use this when many requests ask the upstream the same thing, and a response a few minutes old beats an error. It works for any slow, expensive or rate-limited API.

Don't use it for anything that must be current, such as balances or stock at checkout. Don't cache per-user responses under a shared key either. If the data lives in your own database, the [layered Workers cache](/patterns/cloudflare-kv-cache) fits better.

## How it works

`GET /api/<path>` proxies to `UPSTREAM_URL/<path>`. `POST /batch` takes `{ paths: [...] }` and returns them all in one response.

The cache key is a SHA-256 of the path and the query string, with the parameters sorted first. `?b=2&a=1` and `?a=1&b=2` hit the same entry, and the key stays under KV's 512-byte limit however long the URL gets.

KV stores `{ body, contentType, storedAt, freshUntil }`:

- The entry is fresh for 5 minutes.
- The KV key expires after 24 hours (`expirationTtl`).
- In between, the entry is stale but still there.

On a read:

- Fresh: return it. `x-cache: HIT`.
- Stale: return it now and fetch a new copy in `ctx.waitUntil()`. `x-cache: STALE`. If the refresh fails or gets a `429`, the stale entry stays and the next request tries again.
- Nothing: call the upstream with `AbortSignal.timeout(10_000)`, store the `200` and return it. `x-cache: MISS`. Errors are never cached.

In `/batch`, two identical paths share one upstream call. The map of in-flight calls is created inside `fetch()`, once per request. Not at module scope. See below.

## How it breaks in production

**A module-level coalescing map hung millions of requests.** We kept the in-flight map at module scope so concurrent requests in one isolate could share an upstream call. Over three days that produced about 5 million "The Workers runtime canceled this request because it detected that your Worker's code had hung and would never generate a response" errors. A promise created in one request never settles for a waiter in another request once the first one ends or is cancelled. Create the map per request. Sharing within one request is safe; sharing across requests is a trap.

**Throttled reads looked like real zeros.** When the upstream answered `429` and nothing was cached, an older version returned an empty result with a `200`. Charts drew a flat line at zero and people thought their service had died. A miss that fails now returns an error status, so the caller knows the data is missing, not empty.

## Deploy

```sh
npm install
npx wrangler deploy
npx wrangler secret put UPSTREAM_TOKEN
curl -i https://cloudflare-kv-cache-api.<your-subdomain>.workers.dev/api/v1/items?page=1
curl -X POST https://cloudflare-kv-cache-api.<your-subdomain>.workers.dev/batch \
  -d '{"paths":["/v1/items?page=1","/v1/items?page=2","/v1/items?page=1"]}'
```
