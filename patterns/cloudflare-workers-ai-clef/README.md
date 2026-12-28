---
title: "Classify and route with Clef on Cloudflare Workers AI"
description: "Triage support tickets with Clef, the decision model on Cloudflare Workers AI: a route with a confidence, checked strictly, with a safe default when it is unsure."
services: [worker, ai-gateway, workers-ai]
tags: [classification, triage, decision-model, llm]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: Helpdesk webhook }
    - { id: worker, kind: worker, label: Triage Worker }
    - { id: gateway, kind: ai-gateway, label: AI Gateway }
    - { id: flash, kind: workers-ai, label: clef-flash }
    - { id: clef2, kind: workers-ai, label: clef-2 }
  edges:
    - { from: client, to: worker, label: POST /triage }
    - { from: worker, to: gateway, label: env.AI.run() }
    - { from: gateway, to: flash, label: every ticket }
    - { from: gateway, to: clef2, label: if too long for flash }
---

## When to use it

Your helpdesk gets 2,000 tickets a day, and someone spends the first hour of every shift deciding which ones are on fire. You want each ticket sorted into escalate, queue or dismiss the moment it arrives, with a number that says how sure the sort is.

Clef is built for this, and it doesn't write text: you give it a state and a typed question, and it returns a choice, a probability for every option and a confidence, in tens of milliseconds. There is no prose to parse and no JSON to repair.

Use it when the answer is one of a fixed set: route, label, yes or no, a score on a rubric. If you need a summary or a reply, you need a text model. If the right answer is often "none of these", read the second failure below first.

## How it works

The helpdesk posts each ticket to `POST /triage`. The Worker checks the body, then calls `env.AI.run("@cf/cloudflare/clef-flash", ...)` with the ticket as the `state` and one `choice` question:

```ts
{
  model: "clef-flash",
  state: "Subject: Checkout down\nCustomer plan: enterprise\n\n...",
  questions: {
    route: { type: "choice", instructions: "Where should this ticket go?", criteria: { escalate: "...", queue: "...", dismiss: "..." } },
  },
}
```

The `model` selector in the body has to match the model id. Clef answers with `answers.route.choice`, `answers.route.probabilities` and `answers.route.confidence`.

The call goes through AI Gateway (`gateway: { id: "default" }`), so every decision is logged with its latency and cost. The `default` gateway creates itself on the first request.

The Worker trusts the answer only when it passes every check and its confidence is at least 0.7. Anything else becomes `queue`, the route where a person looks at it. A failed call, a timeout or a malformed answer also become `queue`, and the response says why in `decidedBy`.

## Common pitfalls

**Clef sometimes answers a question you didn't ask.** It can come back with a served model you didn't request, a choice that isn't one of your keys, or a confidence of `NaN`. It's rare, but a router that acts on it sends a ticket nowhere. Check the `model` field, the choice, the confidence and every probability, and treat anything off as no answer. This Worker throws rather than guesses.

**"None of these" is where clef-flash is weakest.** On Cloudflare's own benchmarks it beats older decision models on closed-set intent, and falls well behind when the right answer is to abstain (CLINC150 with out-of-scope: 66.8 against 89.3). So an `other` option gets picked badly. Don't let `other` or a low-confidence answer do anything: send it to the safe default, which here is a person.

**A threshold tuned on one model is wrong for the next.** A 0.8 cut tuned on an older decision model is a good example: clef-flash almost never reaches 0.8, so after the switch nearly every call falls through to a second, more expensive model. Retune the cut from real answers whenever you change models, and log the confidence so you can.

**Long tickets don't fit.** clef-flash has a 24,576-token window, and a pasted log blows past it with `Request requires N tokens; the maximum is M`. Match that message and retry on `@cf/cloudflare/clef-2`, which has 65,536. Cap the body as well, so even clef-2 has a limit you chose.

**A hung call holds the webhook open.** With no timeout, a slow call keeps the helpdesk waiting, it retries, and you triage the ticket twice. Pass `requestTimeoutMs` to the gateway and an `AbortSignal.timeout()` to `env.AI.run()`, and keep the budget between 1 and 30,000 ms. This Worker refuses any other `CLEF_TIMEOUT_MS` and queues the ticket. A choice question also takes at most 255 options and a score question 10 levels, so keep criteria short and split a big taxonomy into two questions.

## Deploy

```sh
npm install
npx wrangler deploy
curl -X POST https://cloudflare-workers-ai-clef.<your-subdomain>.workers.dev/triage \
  -H 'content-type: application/json' \
  -d '{"id":"t_1042","plan":"enterprise","subject":"Checkout is down","body":"Every payment has failed since 09:10 UTC."}'
```
