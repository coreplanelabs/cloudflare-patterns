---
title: "Code Mode MCP server with Cloudflare Dynamic Workers"
description: "Two MCP tools, search and execute, that let a model write code against your whole OpenAPI spec and run it in a sandboxed Dynamic Worker."
services: [worker, dynamic-worker]
tags: [mcp, code-mode, ai-agents, openapi, sandbox]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-28
diagram:
  nodes:
    - { id: claude, kind: client, label: Claude Code }
    - { id: mcp, kind: worker, label: MCP Worker }
    - { id: code, kind: dynamic-worker, label: Model's code }
    - { id: api, kind: external, label: Your API }
  edges:
    - { from: claude, to: mcp, label: search / execute }
    - { from: mcp, to: code, label: LOADER.load() }
    - { from: mcp, to: api, label: fetch + token }
---

## When to use it

Your internal API has 200 routes, and you want Claude to answer questions with it. One MCP tool per route puts 200 schemas in the context before the model reads a word. Answering one question then takes eight tool calls, and every intermediate result goes through the context too.

We run our admin API this way. The server has two tools. `search` runs the model's JavaScript against the OpenAPI spec to find the routes. `execute` runs the model's JavaScript that calls them: loops, joins, filters and `Promise.all` all happen inside one tool call, and only the answer comes back.

It is the wrong choice for a handful of tools. Give the model those tools directly with the [remote MCP server pattern](/patterns/cloudflare-workers-mcp-server). If the code needs packages, files or a shell, use the [Sandbox code runner](/patterns/cloudflare-sandbox-code-runner) instead. A Dynamic Worker runs JavaScript and nothing else.

## How it works

The MCP side is the same stateless JSON-RPC handler as the [remote MCP server](/patterns/cloudflare-workers-mcp-server): one POST, one JSON answer, no session. It lists two tools, and both take one argument, `code`, which must be an async arrow function.

`search` loads the spec from `SPEC_URL` once per isolate. `buildSpec()` resolves every `$ref` inline, drops `example` fields and keeps only the 2xx responses. A resolved spec is what the model can read. One full of `$ref` pointers sends it chasing references. Resolving has a cost: the weather API's 125 KB spec is 2.1 MB once every reference is inlined, and it crosses into the sandbox on every `search`. That is why the spec stays out of the tool description. The code gets the spec from one function:

```js
async () => {
  const spec = await codemode.spec();
  return Object.keys(spec.paths).filter((path) => path.includes("forecast"));
}
```

`execute` gives the code `codemode.request()` instead. The code below makes two requests, and the model sees three lines of forecast:

```js
async () => {
  const point = await codemode.request({ method: "GET", path: "/points/39.7456,-97.0892" });
  const forecast = await codemode.request({ method: "GET", path: point.properties.forecast });
  return forecast.properties.periods.slice(0, 3);
}
```

The code runs in a Dynamic Worker. `DynamicWorkerExecutor` from `@cloudflare/codemode` calls `env.LOADER.load()` to create a fresh isolate for each run, with `globalOutbound: null`. A `fetch()` inside it throws. The only way out is `codemode.request()`, an RPC call back to the MCP Worker, and the MCP Worker checks every request before sending it:

- The path must match a route in the spec. Anything else throws "not in the API spec".
- A path with `.` or `..` segments is refused. `/points/../admin` matches `/points/{point}` as a template, then the URL resolves it to `/admin`.
- Only `GET` goes out unless `ALLOW_WRITES` is `"true"`.
- The token is added on the host. `API_TOKEN` never enters the sandbox, so the model's code cannot print it.
- A response that is not 2xx throws an `Error` with the status and the API's answer, so the code fails on the line that caused it, not three lines later on `undefined`.
- Every request in one run shares one `AbortSignal.timeout()` of 29 seconds, one second inside the executor's 30.
- A response over 4 MB is not read, and a result over 24,000 characters is cut with a note that says how to ask for less.

The executor's 30 second timeout is a `Promise.race()`, so it cannot interrupt code that never yields. A `while (true) {}` runs until the runtime stops it with "Worker exceeded CPU time limit", about 35 seconds in our test. The MCP Worker survives it and returns the error to the model.

The demo points at the US National Weather Service API, which needs no key and publishes a 71-route OpenAPI spec. Set `API_BASE_URL` and `SPEC_URL` to your own API and `API_TOKEN` as a secret.

`@cloudflare/codemode` also ships `openApiMcpServer()` in `@cloudflare/codemode/mcp`, built on the MCP SDK. Use it if you already run the SDK. This pattern keeps the host checks in your code, where you can see them.

Dynamic Workers need the Workers Paid plan.

## How it breaks in production

**The model's code could see the runtime.** `DynamicWorkerExecutor` loads every sandbox with `nodejs_compat`, and that exposes `globalThis.Cloudflare` and `process.getBuiltinModule()` to whatever the model writes. `globalOutbound: null` blocks the network, not those. `SANDBOX_PRELUDE` runs before the model's code and deletes them, and it shadows `process` and `Cloudflare` with `const` in case a delete does not stick. Run the escape test in Deploy with and without it: without it, both come back defined.

**One response reset the server.** A relayed request read the whole response to parse it. The model asked for a query with `LIMIT 200000`, the response was several megabytes, and reading it pushed the isolate past its 128 MB memory limit, which reset it. `readBounded()` now stops at 4 MB and throws a message that tells the model to narrow the request: a lower limit, a shorter time range, fewer fields.

**Errors reached the model with no detail.** Our host code threw errors that carried the tool name and what to change as metadata. `@cloudflare/codemode` sends only `error.message` across the RPC boundary, so none of that reached the model's code. Put everything the model needs into the message itself: the route, the status, what to send instead.

**Each request had its own timeout.** Every relayed request started a fresh timeout, so the requests in one run could add up past the executor's limit. The executor gave up on the run while the host was still waiting on the API. Now one `AbortSignal` covers the whole run. A write that runs out of budget says it may have gone through and to read the resource first, because "timed out" reads like "failed", and a model sends a failed write again.

**Code on one line broke the parser.** Models sometimes send the whole function on one line. A `//` comment then swallows the rest of the code, and the run fails with a syntax error such as "Unexpected token ')'". The tool description now says to put each statement on its own line.

## Deploy

```sh
npm install
npx wrangler deploy
```

For your own API, set the variables in `wrangler.jsonc` and the token as a secret:

```sh
npx wrangler secret put API_TOKEN
```

```sh
URL=https://cloudflare-workers-code-mode.<your-subdomain>.workers.dev/mcp

curl -X POST "$URL" -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

curl -X POST "$URL" -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"execute","arguments":{"code":"async () => (await codemode.request({ method: \"GET\", path: \"/alerts/types\" })).eventTypes.slice(0, 5)"}}}'

curl -X POST "$URL" -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"execute","arguments":{"code":"async () => ({ getBuiltinModule: typeof process.getBuiltinModule, Cloudflare: typeof globalThis.Cloudflare, fetch: await fetch(\"https://example.com\").then(() => \"allowed\", (e) => e.message) })"}}}'
```

Add it to Claude Code:

```sh
claude mcp add --transport http my-api "$URL"
```
