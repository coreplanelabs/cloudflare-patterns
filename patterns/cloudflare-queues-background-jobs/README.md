---
title: "Background jobs with Cloudflare Queues and a dead letter queue"
description: "Cloudflare Queues for background jobs: answer with a 202, retry each job with backoff, and park the ones that keep failing in a dead letter queue."
services: [worker, queue]
tags: [background-jobs, dead-letter-queue, retries]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: Caller }
    - { id: worker, kind: worker, label: Jobs Worker }
    - { id: jobs, kind: queue, label: jobs }
    - { id: webhook, kind: external, label: Webhook target }
    - { id: dlq, kind: queue, label: jobs-dead-letters }
  edges:
    - { from: client, to: worker, label: POST /jobs }
    - { from: worker, to: jobs, label: send, async: true }
    - { from: jobs, to: worker, label: batch of 10, async: true }
    - { from: worker, to: webhook, label: POST + idempotency }
    - { from: jobs, to: dlq, label: after 5 retries, async: true }
---

## When to use it

You run an API, and every signup has to fire a webhook to a partner whose endpoint takes three seconds on a good day. You don't want your users waiting on someone else's server, and you don't want to lose the call when it's down.

Use this when the caller doesn't need the result in the response: webhooks, emails, syncing to a third-party API. If the caller needs the answer, or the work has several steps that each need to survive a failure, use [Workflows](/patterns/cloudflare-workflows-email-sequence) instead.

## How it works

`POST /jobs` validates the body, calls `env.JOBS.send(job)` and returns `202` with the job id, and the caller is done.

The same Worker consumes the `jobs` queue in batches of up to 10. Each message gets its own verdict:

- **2xx**: `message.ack()`. Done.
- **429 or 5xx**: `message.retry({ delaySeconds })` with exponential backoff: 10s, 20s, 40s, capped at 10 minutes. The target is busy or down, so later might work.
- **Any other 4xx**: log it and `message.ack()`. The target said no, and it will say no again.

After 5 failed attempts (`max_retries`), Queues moves the message to `jobs-dead-letters`. `max_concurrency: 5` caps how many consumers hit the target at once.

## Common pitfalls

**Throwing from the handler retries the whole batch.** If one message throws, all 10 go back on the queue, including the 9 that already succeeded. Call `ack()` or `retry()` on each message and never let `queue()` throw.

**Jobs can run twice.** Delivery is at least once, and a consumer can finish the work and crash before its `ack()` lands. Send a stable idempotency key (the job id here) and have the target ignore repeats.

**Retries with no delay are used up in seconds.** If the target is down for two minutes and the consumer retries immediately, all 5 attempts are gone before it comes back, and every job ends up in the dead letter queue. Set `delaySeconds` so the retries outlast a typical outage.

**Nobody notices the dead letter queue filling up.** Nothing consumes `jobs-dead-letters`, and messages there expire after the retention period. Alert when its backlog is above zero, and keep a replay script ready.

**A recovering target gets flooded.** Queues adds consumers as the backlog grows, so after an outage the whole backlog hits the target at once, often knocking it over again. Set `max_concurrency`.

## Deploy

Set `WEBHOOK_URL` in `wrangler.jsonc` first. Wrangler creates both queues on the first deploy.

```sh
npm install
npx wrangler deploy
curl -X POST https://cloudflare-queues-background-jobs.<your-subdomain>.workers.dev/jobs \
  -H 'content-type: application/json' \
  -d '{"event":"user.signed_up","data":{"id":"u_123"}}'
```
