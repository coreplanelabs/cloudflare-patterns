---
title: "Remote MCP server on Cloudflare Workers"
description: "A stateless Streamable HTTP MCP server in one Cloudflare Worker: tools over your own data, input validation, a body cap and a result cap."
services: [worker]
tags: [mcp, ai-agents, json-rpc, streamable-http]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: claude, kind: client, label: Claude Code }
    - { id: cursor, kind: client, label: Cursor }
    - { id: mcp, kind: worker, label: MCP Worker }
  edges:
    - { from: claude, to: mcp, label: POST /mcp }
    - { from: cursor, to: mcp, label: POST /mcp }
---

## When to use it

You run a help center, and your users now ask Claude and Cursor how your product works instead of reading it. The agents guess, and they guess wrong. Give them a URL they can connect to, with tools that search and read the real articles.

This pattern is a remote MCP server in one Worker: no Durable Object, no session, no SDK. Every request is one HTTP POST that gets one JSON answer. It fits read tools over data you already have: docs, a catalogue, a status feed, a public API.

It is the wrong choice when users must sign in. Use the Agents SDK for that: `createMcpHandler()` from `agents/mcp/server` serves a stateless server built with `@modelcontextprotocol/server`, and `OAuthResourceServer` from `@cloudflare/workers-oauth-provider` wraps it to require OAuth. Tools read the signed-in user with `getMcpAuthContext()`.

If a tool must remember earlier calls, there is `McpAgent`: one Durable Object per session, with its own SQLite. Cloudflare now marks it deprecated, so reach for it only when the session itself is the state. Otherwise keep the state in KV, D1 or a Durable Object, keyed by the user.

## How it works

An MCP client sends JSON-RPC 2.0 messages to `POST /mcp`. `src/index.ts` answers `OPTIONS` for browser clients, adds CORS headers and hands everything else to `handleMcp()` in `src/mcp.ts`.

`handleMcp()` follows the Streamable HTTP transport, without the optional parts:

- `GET /mcp` answers `405`. A client uses GET to open a stream for messages from the server. The spec allows a `405` when there is no stream, and this server never sends one.
- The body is read as a stream and refused with a `413` past 64 KB. A `content-length` over the limit is refused before reading.
- A notification (a message with no `id`, such as `notifications/initialized`) gets a `202` and no body.
- A batch holds at most 5 messages.
- `initialize` answers with the client's protocol version when it is `2025-06-18`, `2025-03-26` or `2024-11-05`, and with `2025-06-18` otherwise. The client decides whether it can work with that.
- There is no `Mcp-Session-Id`. Any isolate can answer any request.
- A client on the newer 2026-07-28 spec may probe with `server/discover` first. This server answers Method not found, and the Agents SDK client falls back to `initialize`.

`tools/list` returns the tools from `src/tools.ts`. Each has a `title`, an `inputSchema` and annotations. These tools only read, so they say `readOnlyHint: true` and `openWorldHint: false`.

`tools/call` checks the arguments against that same `inputSchema` with `validate()`, then runs the tool. The data is `src/docs.ts`, bundled into the Worker. Swap it for a KV read, a D1 query or a `fetch()` to your API.

There are two kinds of error, and they go to different readers:

```ts
failure(id, -32602, "Unknown tool search");                  // JSON-RPC error: for the client
toolError("limit must be between 1 and 20.");                  // isError result: for the model
```

A protocol problem (bad JSON, an unknown method or tool) is a JSON-RPC `error`. A problem the model can fix (a bad argument, a slug that does not exist) is a tool result with `isError: true` and a sentence that says what to change. The model reads that sentence and tries again.

`toolResult()` cuts any result over 20,000 characters and says so at the end of the text.

## How it breaks in production

**One large POST used memory in two Workers.** The backend called `request.json()` on whatever arrived. A security review found that one large body was read whole by the site Worker, then again by the backend behind it. `readBoundedText()` now refuses a declared `content-length` over 64 KB without reading it, and stops a streamed body at the limit. Either way the caller gets a `413`.

**An expected answer counted as a tool error.** I returned `isError: true` when a user had nothing connected for a tool, with a message that said to connect it and then call again. The model called again. In the ChatGPT app, 7% of all tool calls showed as errors, and this case was the largest share. An empty or "not set up yet" answer is a normal result. Keep `isError` for input the model can fix, and never tell it to repeat a call that will give the same answer.

**The connector directories refused the server.** Claude's directory flagged every tool for a missing `annotations.title`. It also refused server instructions that pitched our product and told the model to call a tool "before you change code", which the user never asked for. OpenAI's scan blocked two tools that wrote public data while saying `openWorldHint: false`. The fix was copy, not code: a title in the annotations, instructions that only say what each tool does, and hints that match what the tool does.

**The server could not read its own site.** A docs server fetched `https://docs.example.com/raw/page.md` to answer `get-page`. A Worker on a custom domain cannot fetch its own hostname: the request got a `522`, and the `catch` turned it into "Failed to get page" for every path. Bundle the data, read it from a binding (KV, R2, the Assets binding), or call the other Worker over a Service Binding.

## Deploy

```sh
npm install
npx wrangler deploy
```

```sh
URL=https://cloudflare-workers-mcp-server.<your-subdomain>.workers.dev/mcp

curl -X POST "$URL" -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1.0.0"}}}'

curl -X POST "$URL" -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

curl -X POST "$URL" -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_docs","arguments":{"query":"export csv"}}}'
```

Add it to Claude Code:

```sh
claude mcp add --transport http help-center "$URL"
```
