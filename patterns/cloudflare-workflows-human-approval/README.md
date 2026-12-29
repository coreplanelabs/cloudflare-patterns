---
title: "Human approval steps with Cloudflare Workflows waitForEvent"
description: "A Cloudflare Workflow that pauses for a person to approve or reject, with step.waitForEvent(), reminders and a timeout, then carries on, and an endpoint that sends the decision."
services: [worker, workflow]
tags: [human-in-the-loop, approvals, waitforevent, durable-execution]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: app, kind: client, label: Your app }
    - { id: api, kind: worker, label: API Worker }
    - { id: flow, kind: workflow, label: Approval }
    - { id: notify, kind: external, label: Chat or email }
    - { id: approver, kind: client, label: Approver }
    - { id: target, kind: external, label: System to change }
  edges:
    - { from: app, to: api, label: POST /requests }
    - { from: api, to: flow, label: create, async: true }
    - { from: flow, to: notify, label: "notify, remind" }
    - { from: approver, to: api, label: POST decision }
    - { from: api, to: flow, label: sendEvent, async: true }
    - { from: flow, to: target, label: apply if approved }
---

## When to use it

Your support team can issue refunds, and anything over £200 needs finance to sign it off. Finance answers in an hour, or tomorrow, or never, and the request must not vanish when you deploy in the meantime.

Use this when a change needs a person's yes first: big refunds, production deploys, access requests, an agent's proposed action. The answer can take minutes or days, and you want a record of who decided.

Don't use it when the decision always comes back within the same request, because a form is simpler. If the approval is one step inside a bigger stateful thing, like a chat thread, keep the state in a [Durable Object](/patterns/cloudflare-durable-objects-rpc) and send the events from there.

## How it works

`POST /requests` with `{ action, requestedBy, details }` calls `env.APPROVALS.create()` and returns the instance id. The `Approval` Workflow then runs:

1. `prepare` builds the summary and the approver's link.
2. `notify` posts it to `NOTIFY_URL`, a Slack or email webhook.
3. `wait-0` parks on `step.waitForEvent("wait-0", { type: "decision", timeout: "8 hours" })`, which costs nothing while it waits.
4. On timeout, `remind-1` nudges and `wait-1` waits again. Three reminders, then `expire` posts that the request lapsed and the instance ends.
5. Rejected: the instance ends and records who said no. Approved: `apply` posts the change to `APPLY_URL`.

The approver hits `POST /requests/<id>/decision` with `{ approved, by, comment? }` and the `APPROVER_TOKEN`. The Worker calls:

```ts
const instance = await env.APPROVALS.get(id);
await instance.sendEvent({ type: "decision", payload: decision });
```

`GET /requests/<id>` returns `instance.status()`.

Every outbound call sends an `idempotency-key` built from the instance id and the step, so a retried step doesn't notify or refund twice. A `4xx` other than `429` throws `NonRetryableError`, because retrying won't fix it.

Every engine call from the Worker (`create()`, `get()`, `status()`, `sendEvent()`) races a 10 second timeout. A timeout means "unknown", not "failed". You get a `503` telling you to check the status before you retry, and a finished instance answers `409`.

## Common pitfalls

**Renaming steps reruns their side effects.** Workflows match saved results by step name, and a waiting instance resumes on whatever code is deployed now. Rename a step and parked instances see it as new, so it runs again. Keep step names stable while old instances can still be waiting, and if the sequence has to change, put a version in the names or let the old ones finish.

**Loops eat into the step limit.** Every pass of a loop adds steps, and a long-lived instance that loops without a bound eventually hits the default cap and dies. Bound your loops, the way the three reminders are bounded here. If an instance really has to loop for days, raise `limits.steps` on the Workflow export in `cloudflare.config.ts` and end it well before the cap.

**Engine calls can hang for tens of seconds.** When the Workflows engine is degraded, `get()`, `create()` and `sendEvent()` stall, and everything waiting on them stalls too. Each call here has a 10 second timeout. A timed-out `sendEvent()` may still have landed, so the approver is told to check the status rather than that their decision was lost.

## Deploy

```sh
npm install
npx cf deploy
echo "$APPROVER_TOKEN" | npx cf workers secrets update APPROVER_TOKEN --worker cloudflare-workflows-human-approval --type secret_text
URL=https://cloudflare-workflows-human-approval.<your-subdomain>.workers.dev
ID=$(curl -s -X POST $URL/requests -d '{"action":"refund order 1042","requestedBy":"support","details":{"amount":250}}' | jq -r .id)
curl -X POST $URL/requests/$ID/decision -H "authorization: Bearer $APPROVER_TOKEN" -d '{"approved":true,"by":"finance"}'
curl $URL/requests/$ID
```
