# Cloudflare Patterns

Open-source architecture patterns for Cloudflare. Each pattern is a diagram, a Worker you can deploy, and its common pitfalls in production.

| Pattern | Services |
| --- | --- |
| [API gateway on Cloudflare Workers with Service Bindings](patterns/cloudflare-workers-api-gateway) | Workers |
| [Background jobs with Cloudflare Queues and a dead letter queue](patterns/cloudflare-queues-background-jobs) | Workers, Queues |
| [Build a data lake on Cloudflare R2 with Pipelines and Iceberg](patterns/cloudflare-r2-data-lake) | Workers, Cron Triggers, Pipelines, R2 |
| [Cache API responses in Cloudflare Workers KV](patterns/cloudflare-kv-cache-api) | Workers, Workers KV |
| [Caching in Cloudflare Workers: memory, the Cache API and KV](patterns/cloudflare-kv-cache) | Workers, Workers KV, D1 |
| [Classify and route with Clef on Cloudflare Workers AI](patterns/cloudflare-workers-ai-clef) | Workers, AI Gateway, Workers AI |
| [Cloudflare Pipelines and Analytics Engine for event analytics](patterns/cloudflare-pipelines-analytics-engine) | Workers, Pipelines, R2, Workers Analytics Engine |
| [Cloudflare WebSockets with Durable Objects and hibernation](patterns/cloudflare-websockets-durable-objects) | Workers, Durable Objects |
| [Cloudflare Workflows example: a multi-day onboarding email sequence](patterns/cloudflare-workflows-email-sequence) | Workers, Workflows, D1 |
| [Code Mode MCP server with Cloudflare Dynamic Workers](patterns/cloudflare-workers-code-mode) | Workers, Dynamic Workers |
| [Custom domains for your SaaS with Cloudflare for SaaS and Workers](patterns/cloudflare-for-saas-custom-domains) | Workers, D1 |
| [Forecast metrics with Clairic on Cloudflare Workers AI](patterns/cloudflare-workers-ai-clairic) | Workers, Cron Triggers, D1, AI Gateway, Workers AI |
| [Human approval steps with Cloudflare Workflows waitForEvent](patterns/cloudflare-workflows-human-approval) | Workers, Workflows |
| [Multi-tenant RAG with Cloudflare Vectorize and Workers AI](patterns/cloudflare-vectorize-multi-tenant) | Workers, Vectorize, Workers AI |
| [Process Cloudflare R2 uploads with event notifications and Queues](patterns/cloudflare-r2-upload-events) | Workers, R2, Queues, D1 |
| [Query an R2 data lake with Cloudflare R2 SQL from a Worker](patterns/cloudflare-r2-sql) | Workers, R2 |
| [Rate limiting Cloudflare Workers with a Durable Object token bucket](patterns/cloudflare-workers-rate-limiting) | Workers, Durable Objects |
| [Remote MCP server on Cloudflare Workers](patterns/cloudflare-workers-mcp-server) | Workers |
| [Run Cloudflare Containers behind a Durable Object](patterns/cloudflare-containers-durable-objects) | Workers, Durable Objects, Containers |
| [Run untrusted code in Cloudflare Sandboxes](patterns/cloudflare-sandbox-code-runner) | Workers, Durable Objects, Containers |
| [Share Cloudflare Durable Objects across Workers with RPC](patterns/cloudflare-durable-objects-rpc) | Workers, Durable Objects |

## Use a pattern

```sh
npx degit coreplanelabs/cloudflare-patterns/patterns/cloudflare-queues-background-jobs my-app
cd my-app
npm install
npx cf deploy
```

## Add a pattern

Read [CONTRIBUTING.md](CONTRIBUTING.md), then:

```sh
bun install
bun run new my-pattern
bun run dev
bun run check
```

## Repository layout

```
patterns/<name>/     one folder per pattern: README.md, cloudflare.config.ts, src/
src/                 the Astro site that renders patterns/ into pages
scripts/             check-patterns, typecheck-patterns, new-pattern and its template
```

The site is static and deploys to Workers with `bun run build && bun run --cwd worker deploy`.

Maintained by [Polylane](https://polylane.com). Not affiliated with or endorsed by Cloudflare, Inc. MIT licensed.
