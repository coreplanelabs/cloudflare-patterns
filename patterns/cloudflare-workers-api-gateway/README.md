---
title: "API gateway on Cloudflare Workers with Service Bindings"
description: "Split an API that outgrew one Worker: a public gateway routes /v1/* by prefix to private Workers over Service Bindings, with one merged OpenAPI doc."
services: [worker]
tags: [api-gateway, service-bindings, routing, openapi, microservices]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-28
diagram:
  nodes:
    - { id: client, kind: client, label: API client }
    - { id: gateway, kind: worker, label: Gateway }
    - { id: users, kind: worker, label: Users }
    - { id: orders, kind: worker, label: Orders }
    - { id: billing, kind: worker, label: Billing }
    - { id: search, kind: worker, label: Search }
  edges:
    - { from: client, to: gateway, label: api.example.com/v1 }
    - { from: gateway, to: users, label: /v1/users }
    - { from: gateway, to: orders, label: /v1/orders }
    - { from: gateway, to: billing, label: /v1/billing }
    - { from: gateway, to: search, label: /v1/search }
---

## When to use it

A Worker can be at most 64 MiB. That's plenty until your API pulls in an SDK for every integration, a PDF renderer and an ORM, and the deploy starts failing.

So you split the API into several Workers and put a gateway in front. The gateway is the only public Worker. It owns `api.example.com`, looks up the path in a prefix table and forwards the request to the right Worker over a Service Binding. Each service has its own bundle, its own deploys and no public URL.

Clients still get one hostname and one API doc. Service Binding calls stay inside Cloudflare, and you don't pay for them as extra requests.

If your API fits in one Worker, keep it in one Worker. When you do split, split along things that deploy on their own: users, orders, billing, search.

## How it works

The route table lives in `src/routes.ts`:

```ts
const TABLE: [prefix: string, service: ServiceName][] = [
	["/v1/users", "USERS"],
	["/v1/sessions", "USERS"],
	["/v1/orders", "ORDERS"],
	["/v1/refunds", "ORDERS"],
	["/v1/billing", "BILLING"],
	["/v1/search", "SEARCH"],
];
```

`matchRoute()` tries the longest prefix first and only matches whole segments. `/v1/orders` matches `/v1/orders` and `/v1/orders/123`, not `/v1/ordersx`. No match is a JSON 404 from the gateway. A match whose binding is missing is a 503.

`proxy()` builds a new request for the service:

- It sets `x-request-id`, or keeps the client's, and sends it back on the response. Log it in every service and you can follow one request across all of them.
- `GET` and `HEAD` go out without a body.
- Other bodies are streamed with `duplex: "half"`. The gateway never buffers them.
- A WebSocket upgrade goes straight to the service. `/v1/orders/live` in the Orders Worker is an example.
- It logs the route prefix, not the path. `/v1/users/usr_1` and `/v1/users/usr_2` are one route on your dashboards.

Each service is a `WorkerEntrypoint`. `fetch()` serves its routes, and an RPC method, `getOpenAPISpec()`, returns its part of the API doc. `GET /v1/doc` calls all of them in parallel, merges the paths and caches the result for 5 minutes. A service that doesn't answer within 3 seconds is left out and listed in `x-missing-services`. That doc is only cached for 15 seconds, so it fills back in once the service is up.

The merge also checks every documented path against the route table. Any path the gateway wouldn't send to the service that documents it goes in `x-unrouted-paths` and a warning log.

The services set `workersDev: false` and `previewUrls: false`. The gateway is the only way in.

## Common pitfalls

**A short prefix can swallow a longer one.** With a plain `startsWith()`, `/v1/feed` matches `/v1/feedbacks`. Every feedbacks request lands on the feed service, which answers 404 or 401, and you end up reading the wrong Worker's logs. Match whole segments (`path === prefix || path.startsWith(prefix + "/")`) and try the longest prefix first.

**A `GET` with a body breaks the proxy.** Some clients send a body on `GET`. The `Request` constructor throws on a `GET` or `HEAD` with a body, so a gateway that copies `request.body` turns those requests into 500s. Drop the body for `GET` and `HEAD`.

**A new route 404s until the gateway knows about it.** The service is deployed and its route works, but the prefix isn't in the gateway's table, so the gateway answers 404. Same thing when a route moves to another service and someone deletes its prefix instead of repointing it. Add the prefix in the same change as the route. `x-unrouted-paths` in `/v1/doc` lists the ones you missed.

**The gateway can't deploy before its services.** A Service Binding to a Worker that doesn't exist yet fails the deploy with error 10143. Deploy the services first, then the gateway. `npm run deploy` does it in that order. When you remove a service, remove its binding from the gateway first.

**Services are public by default.** A new Worker gets a `workers.dev` URL and preview URLs. Anyone who guesses the name skips the gateway, and whatever auth or rate limiting it does. Turn both off on every service.

**A request gets 32 Worker invocations.** Every Service Binding call counts, including services calling each other. A gateway in front of services that call more services can hit it, and the call that goes over throws.

## Deploy

The four services deploy first, then the gateway. `npm run deploy` does all five in that order, and `npm run dev` runs all five locally.

```sh
npm install
npx cf build
npx cf deploy --prebuilt --worker cloudflare-workers-api-gateway-users
npx cf deploy --prebuilt --worker cloudflare-workers-api-gateway-orders
npx cf deploy --prebuilt --worker cloudflare-workers-api-gateway-billing
npx cf deploy --prebuilt --worker cloudflare-workers-api-gateway-search
npx cf deploy --prebuilt
```

```sh
BASE=https://cloudflare-workers-api-gateway.<your-subdomain>.workers.dev

curl -i $BASE/v1/users/usr_1 -H "x-request-id: test-123"
curl -X POST $BASE/v1/orders -H "content-type: application/json" -d '{"sku":"tea"}'
curl "$BASE/v1/search?q=ada"
curl $BASE/v1/ordersx
curl $BASE/v1/doc
```

The last two return the gateway's JSON 404 and the merged OpenAPI doc for all four services.
