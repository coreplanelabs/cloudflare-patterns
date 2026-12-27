---
title: "Rate limiting Cloudflare Workers with a Durable Object token bucket"
description: "Cloudflare Workers rate limiting with a Durable Object token bucket per API key or IP, so the count is exact across every data centre."
services: [worker, durable-object]
tags: [rate-limiting, token-bucket, api]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: API client }
    - { id: gateway, kind: worker, label: Gateway Worker }
    - { id: bucket, kind: durable-object, label: Bucket per key }
    - { id: origin, kind: external, label: Origin API }
  edges:
    - { from: client, to: gateway, label: request }
    - { from: gateway, to: bucket, label: take() }
    - { from: gateway, to: origin, label: if allowed }
---

## When to use it

You sell an API at 60 requests a minute per key. A customer spreads their traffic across regions, and Cloudflare's built-in rate limiting counts each location separately, so they get far more than they paid for.

Use this when the limit has to be exact and global: paid quotas, login attempts, per-tenant fairness. If an approximate limit per data centre is good enough, the built-in rate limiting is cheaper and adds no round trip.

## How it works

The Gateway Worker works out who's calling: the bearer token, or `cf-connecting-ip` when there isn't one. It calls `env.LIMITERS.getByName(key).take()` over RPC. One object per key, every request for that key goes through it. That's why the count is exact.

The object is a token bucket: 60 tokens, refilled at 1 per second. Each request takes one. When the bucket is empty, the Worker returns `429` with a `retry-after` header and never touches the origin. Otherwise it forwards the request to `ORIGIN_URL` and adds `ratelimit-remaining`.

The bucket lives in memory and is written with `ctx.storage.put()` on every request. The constructor reloads it inside `blockConcurrencyWhile()`, so an evicted object picks up where it left off.

## How it breaks in production

**Every request travels to one city.** An object lives in one place, usually near the first request that created it. A client in Sydney whose object was created in Frankfurt pays that distance on every call. That's the price of a global count.

**A single key has a ceiling.** One object handles one request at a time. A client sending thousands of requests a second saturates its own object, and requests start failing with overload errors. Put a cheap per-location limit in front for obvious abuse.

**When the limiter is down, you have to pick: allow or block.** This example fails open: the request goes through and a log line says so. For login attempts, fail closed. Decide on purpose, because the default is an unhandled exception and a 500.

**Keys from headers can be forged.** Limit on an unverified header and a client rotates values to get a fresh bucket every time. Key on the API key after you've authenticated it, or on `cf-connecting-ip`, which the client can't set.

**Each check is a billed request.** Every API call becomes a Worker request plus a Durable Object request. At high volume, do the maths before you put an exact limiter on every route.

## Deploy

Set `ORIGIN_URL` in `wrangler.jsonc` to the API you want to protect. Then send 70 requests and watch the `429`s start.

```sh
npm install
npx wrangler deploy
for i in $(seq 1 70); do curl -s -o /dev/null -w "%{http_code}\n" \
  https://cloudflare-workers-rate-limiting.<your-subdomain>.workers.dev/; done
```
