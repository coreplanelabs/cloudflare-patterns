---
title: "Cloudflare Workflows example: a multi-day onboarding email sequence"
description: "Cloudflare Workflows for an onboarding email sequence: a welcome email now, a nudge three days later, retries on every step and no cron jobs."
services: [worker, workflow, d1]
tags: [email, onboarding, durable-execution]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: app, kind: client, label: Your app }
    - { id: api, kind: worker, label: API Worker }
    - { id: flow, kind: workflow, label: Onboarding }
    - { id: db, kind: d1, label: users }
    - { id: email, kind: external, label: Email API }
  edges:
    - { from: app, to: api, label: POST /signups }
    - { from: api, to: flow, label: create, async: true }
    - { from: flow, to: db, label: "insert, check" }
    - { from: flow, to: email, label: "welcome, nudge" }
---

## When to use it

You run a SaaS app, and when a user signs up you want to send a welcome email now, then a nudge three days later if they haven't come back. Without Workflows that's a cron job, a state table and a lot of hoping nothing crashes in between.

Use this when a process has several steps that can each fail, or has to wait for hours, days or an event (`step.waitForEvent()`). For a single fire-and-forget call, a [queue](/patterns/cloudflare-queues-background-jobs) is simpler and cheaper.

## How it works

`POST /signups` calls `env.ONBOARDING.create()` with the id `signup-<userId>`, so there's one instance per user. It runs:

1. `step.do("create user")`: insert the row in D1.
2. `step.do("send welcome email")`: call the email API, up to 5 retries with exponential backoff.
3. `step.sleep("wait three days", "3 days")`, which costs nothing while it sleeps.
4. `step.do("check activity")`: read `last_seen_at` from D1.
5. `step.do("send nudge email")`: only if the user hasn't been back.

Every `step.do()` result is saved. When the instance restarts (a deploy, a crash, the end of a sleep), `run()` starts from the top, finished steps return their saved result instantly, and it carries on from the first unfinished one.

`GET /signups/<userId>` returns the instance status.

## Common pitfalls

**Code outside a step runs on every restart.** `run()` starts from the top each time the instance wakes, so a `fetch()` or `Date.now()` between steps runs again and can return something different. Put every side effect and every non-deterministic value inside `step.do()`.

**A step can run twice.** The email API accepts the request, the step times out and retries, and the user gets two welcome emails. Pass an idempotency key that stays the same across retries: the instance id plus the step name.

**Renaming a step runs it again.** Saved results are matched by step name, and instances asleep during a deploy wake up on the new code. A renamed step looks new, so it runs again. Add new steps at the end, and keep old names until the old instances finish.

**Big step results are slow, then they fail.** Every result is stored, so returning a full API response or a large array eventually hits the size limit. Return only the ids and flags you need later.

**Permanent errors get retried anyway.** A 400 from the email API will never succeed, but a plain `throw` retries it 5 times over several minutes. Throw `NonRetryableError` for anything a retry can't fix.

**A double-submitted form throws.** Two `create()` calls with the same id, and the second one fails. Catch it and treat it as "already started", as this example does.

## Deploy

Set `EMAIL_API_URL` in `cloudflare.config.ts` to your email provider. The first `cf deploy` creates the D1 database. `cf d1 list` prints the database's `uuid`. Pass it as `<DATABASE_ID>`.

```sh
npm install
npx cf deploy
npx cf d1 list --name onboarding
npx cf d1 migrations apply <DATABASE_ID>
curl -X POST https://cloudflare-workflows-email-sequence.<your-subdomain>.workers.dev/signups \
  -H 'content-type: application/json' \
  -d '{"userId":"u_123","email":"ada@example.com"}'
```
