---
title: "Share Cloudflare Durable Objects across Workers with RPC"
description: "Durable Objects RPC across Workers: host the class in one Worker, call it from the rest, and keep typed errors intact."
services: [worker, durable-object]
tags: [rpc, service-bindings, errors, deploys]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: API client }
    - { id: consumer, kind: worker, label: Consumer Worker }
    - { id: service, kind: worker, label: LedgerService }
    - { id: ledger, kind: durable-object, label: Ledger per account }
  edges:
    - { from: client, to: consumer, label: HTTP }
    - { from: consumer, to: service, label: entrypoint binding }
    - { from: consumer, to: ledger, label: script_name binding }
    - { from: service, to: ledger, label: "post(), balance()" }
---

## When to use it

Your API Worker and your cron Worker both need the same per-account ledger. Copying the class into both gives you two namespaces and two sets of data. Host it in one Worker and call it from the others over RPC.

It also lets you deploy the object on its own schedule, and give most callers a narrow, typed API while a few get the object directly.

If only one Worker ever touches the object, keep the class in that Worker. This is extra moving parts for nothing.

## How it works

The host Worker exports two things:

- `Ledger`, a Durable Object per account with one SQLite table of entries. `post(key, amount)` is idempotent by key and refuses to go below zero. `balance()` and `entries(after, limit)` read.
- `LedgerService`, a `WorkerEntrypoint` with `balance(account)` and `charge(account, key, cents)`. The narrow API.

The consumer binds the same host twice, in `consumer/wrangler.jsonc`:

```jsonc
"durable_objects": { "bindings": [{ "name": "LEDGERS", "class_name": "Ledger", "script_name": "cloudflare-durable-objects-rpc" }] },
"services": [{ "binding": "LEDGER", "service": "cloudflare-durable-objects-rpc", "entrypoint": "LedgerService" }]
```

`env.LEDGER.charge()` goes through the entrypoint. `env.LEDGERS.getByName(account).post()` goes straight to the object.

RPC drops two things on the way, so the pattern puts them back:

- **Error types.** RPC keeps only the message. A `409 Insufficient funds` thrown in the object arrives as a plain `Error` and your route answers `500`. The object wraps each method in `encodingErrors()`, which packs an `RpcException` into the message as `rpc-exception:{"status":409,...}`. The caller wraps its stub in `decodingStub()`, a `Proxy` that rebuilds the `RpcException`. The route maps `error.status` to the HTTP status.
- **Discriminated unions.** The stub types widen `ok: true | false` to `boolean`, so you can't narrow on `ok`. The entrypoint returns `{ error?, result? }` instead, and `if (error)` narrows fine.

`entries()` returns at most 500 rows and a `next` cursor, so no call gets near the RPC size limit.

## Pitfalls

**Calling a method the host doesn't have yet gives you a 500 about spread syntax.** If a consumer ships before the host, the new call fails with "Spread syntax requires ...iterable". Old methods keep working and nothing says "method not found", so it's confusing the first time. Deploy the host first, then its consumers.

**A consumer can't deploy before the host exists.** A Worker that binds a script that isn't there yet fails validation with error 10143, and retrying won't help. Same rule: the target deploys first.

**`.bind` on an RPC method hangs.** Every property you read off an RPC method is another RPC stub, `.bind` and `.call` included. So `stub.method.bind(stub)` calls a remote method named `method.bind`, which never answers, and the request hangs until it's cancelled. When we shipped that, errors went from about 5 to over 2,600 every 5 minutes. `decodingStub()` uses `Reflect.apply(value, target, args)` and never reads a property off a method.

**Arguments and return values are capped at 32 MiB.** A method that returns a whole table works fine until the table grows past that. Page it with a cursor.

**An object that calls its own stub hits the subrequest depth limit.** If a method reaches itself through `env.LEDGERS.getByName(...)` instead of `this`, every call nests inside the last one, and you get "Subrequest depth limit exceeded". Inside the object, call `this`.

**A preview deploy of the host starts empty.** A Durable Object namespace belongs to a script and a class, so a copy of the host deployed under another name gets its own empty namespace. Point preview consumers at the real host.

## Deploy

Host first, then the consumer. `npm run deploy` does both in that order, and `npm run dev` runs both locally.

```sh
npm install
npx wrangler deploy
npx wrangler deploy -c consumer/wrangler.jsonc
```

```sh
BASE=https://cloudflare-durable-objects-rpc-consumer.<your-subdomain>.workers.dev
curl -X POST $BASE/accounts/acme/entries -d '{"key":"topup-1","amount":5000}'
curl -X POST $BASE/accounts/acme/charges -d '{"key":"order-1","cents":8000}'
curl $BASE/accounts/acme
curl "$BASE/accounts/acme/entries?limit=50"
```

The charge returns `409 Insufficient funds.`, decoded from the error thrown inside the object.
