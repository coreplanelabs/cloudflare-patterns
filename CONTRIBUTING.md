# Submitting a pattern

A pattern is one folder under `patterns/`. When your pull request is merged, it gets its own page with a diagram, your code and a "Deploy to Cloudflare" button.

## What makes a good pattern

- **It solves one problem.** "Fan out webhooks with retries" is a pattern. "A SaaS backend" is an app.
- **It deploys.** `npx wrangler deploy` works from a clean checkout with no manual setup beyond what the README lists.
- **It lists its common pitfalls.** The "Common pitfalls" section is the reason people read these pages. Write down the problems you have hit or tested, in the present tense: what goes wrong, how you notice, what to do. Write them as facts about the platform, not stories about your team ("exit code 137 means out of memory", not "we saw 137 every day"). Leave out the ones you have only imagined.
- **It is small.** One `src/index.ts` is ideal. If it needs more than a few hundred lines, it is probably two patterns.

## Steps

```sh
git clone https://github.com/coreplanelabs/cloudflare-patterns
cd cloudflare-patterns
bun install
bun run new cloudflare-my-pattern
bun run dev
```

`bun run new` copies the template into `patterns/cloudflare-my-pattern`. Then:

1. Write the Worker in `src/index.ts` and its bindings in `wrangler.jsonc`.
2. Fill in the README: the frontmatter, the diagram and the four sections.
3. Open `http://localhost:4321/patterns/cloudflare-my-pattern` to see the page.
4. Run `bun run check`. CI runs the same command on your pull request.
5. Open a pull request.

## The README

`README.md` starts with frontmatter. The site and the checks read it:

```yaml
---
title: "Background jobs with Cloudflare Queues and a dead letter queue"   # 8 to 70 characters
description: "One or two sentences, 40 to 180 characters, that name the Cloudflare product and the task."
services: [worker, queue]       # every Cloudflare service drawn in the diagram
tags: [async, retries]          # up to 6, lowercase-with-dashes
authors:
  - name: Ada Lovelace
    github: ada                 # your GitHub username
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: Caller }
    - { id: api, kind: worker, label: API Worker }
    - { id: jobs, kind: queue, label: jobs }
  edges:
    - { from: client, to: api, label: POST /jobs }
    - { from: api, to: jobs, label: send, async: true }
---
```

Then four sections, in this order: `## When to use it`, `## How it works`, `## Common pitfalls`, `## Deploy`. Start "When to use it" with a real example: who needs this, and what they are building.

### The diagram

You describe boxes and arrows; the site draws them. Columns go left to right in the order the arrows flow, and long chains wrap onto a second row.

- `kind` sets the box's color and caption. Cloudflare services: `worker`, `dynamic-worker`, `durable-object`, `workflow`, `container`, `cron`, `browser-rendering`, `d1`, `kv`, `r2`, `hyperdrive`, `analytics-engine`, `queue`, `email-routing`, `workers-ai`, `vectorize`, `ai-gateway`. Things outside Cloudflare: `client`, `external`, `database`.
- `label` is up to 20 characters on a box and 24 on an arrow.
- `async: true` draws a dashed arrow. Use it for anything that does not wait for a response: queue sends, events, broadcasts.
- Keep it to the parts that matter: 2 to 10 boxes.

If a label contains a comma, quote it: `label: "insert, check"`.

## The code

- `wrangler.jsonc` must not contain an `account_id` or resource ids. Wrangler creates KV namespaces, D1 databases, R2 buckets and queues on the first deploy.
- Put placeholder URLs (`https://example.com/...`) in `vars`, never real endpoints or secrets.
- Handle errors the way you would in production. The code is the example people will copy.
- Keep comments out of the code and put the explanation in the README.

## Naming a pattern

Name it the way someone would search for it: the Cloudflare product, then the job it does. "Rate limiting Cloudflare Workers with a Durable Object token bucket" is found; "Exact limits, everywhere" is not.

- Put the product name early in the title: Cloudflare Queues, Durable Objects, R2, Workflows.
- Use the words people type for the task: rate limiting, WebSockets, background jobs, file uploads, email.
- Start the folder name with `cloudflare-` and use the same words, for example `cloudflare-workers-rate-limiting`. It becomes the URL.
- Wrap the title and description in double quotes when they contain a colon.

## Writing style

Write it the way you would explain it to a friend who builds on Cloudflare.

- Talk to the reader. "You" and "I" are fine. "One might leverage" is not.
- Short sentences. One idea per sentence. A paragraph is one to four sentences.
- Say what happened and why. "The alarm threw, so the next one was never set" beats "alarm reliability concerns may arise".
- Be blunt. If something is a trap, say it is a trap.
- No filler and no formal transitions: no "furthermore", "additionally", "it is important to note", "robust", "seamless", "leverage".
- No em dashes.
- Use the names of the APIs (`step.do()`, `message.retry()`) so readers can search the docs for them.
