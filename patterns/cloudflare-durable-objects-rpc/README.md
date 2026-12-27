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

## How it breaks in production

**A new method returned 500 "Spread syntax requires ...iterable".** The consumer shipped a call to a method the host didn't have yet. Old methods kept working, only the new route failed, and nothing said "method not found". Deploy the host first, then its consumers.

**A brand-new host failed its binders with error 10143.** A Worker that binds a script that doesn't exist yet fails validation, and every retry fails the same way. Same fix: the target deploys first.

**Calling `.bind` on an RPC method hung until cancelled.** Any property you read off an RPC method, `.bind` and `.call` included, is another RPC stub. `stub.method.bind(stub)` called a remote method named `method.bind`, which never answered. Errors went from about 5 to over 2,600 per 5 minutes. `decodingStub()` calls `Reflect.apply(value, target, args)` and never reads a property off a method.

**Large reads failed past 32 MiB.** RPC arguments and return values are capped at 32 MiB. A method that returns a whole table works until the table grows. Page it with a cursor.

**An object that called its own stub hit "Subrequest depth limit exceeded".** A method reached itself through `env.LEDGERS.getByName(...)` instead of `this`, and built a chain of nested calls. Inside the object, call `this`.

**A preview copy of the host was empty.** A Durable Object namespace belongs to a script and a class. A preview deploy of the host under another name gets its own empty namespace. Point preview consumers at the real host.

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
