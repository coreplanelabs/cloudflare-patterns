---
title: "Multi-tenant RAG with Cloudflare Vectorize and Workers AI"
description: "Retrieval-augmented generation for many customers on one Cloudflare Vectorize index: a namespace per tenant, Workers AI embeddings and answers that cite their sources."
services: [worker, vectorize, workers-ai]
tags: [rag, vector-search, multi-tenant, embeddings, llm]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: app, kind: client, label: Your app }
    - { id: api, kind: worker, label: RAG Worker }
    - { id: ai, kind: workers-ai, label: "bge-base, llama" }
    - { id: index, kind: vectorize, label: rag-docs }
  edges:
    - { from: app, to: api, label: "documents, ask" }
    - { from: api, to: ai, label: "embed, answer" }
    - { from: api, to: index, label: query namespace }
---

## When to use it

You're building a support bot that answers from each customer's own help articles. Customer A must never get an answer built from customer B's documents, and you don't want to create infrastructure every time someone signs up.

Use this when many tenants each search their own documents with the same embedding model, and most tenants have thousands of documents, not millions.

Don't use it when one tenant needs a different model, different dimensions or its own deletion lifecycle. Give that tenant its own index.

## How it works

`POST /v1/tenants/<tenant>/documents` takes `{ documents: [{ id, text }] }`. The Worker embeds all the texts in one `env.AI.run("@cf/baai/bge-base-en-v1.5", { text })` call (768 dimensions) and calls `env.VECTORS.upsert()` with `namespace: tenantId`. The text goes into the vector's metadata, so search results can go straight to the model.

`POST /v1/tenants/<tenant>/ask` takes `{ question }`. The Worker embeds it and runs:

```ts
env.VECTORS.query(vector, { topK: 5, namespace: tenantId, returnMetadata: "all" });
```

It sends the matching texts to `@cf/meta/llama-3.1-8b-instruct`, tells it to answer only from them and cite them, and returns the answer with its sources.

The namespace is a filter inside the index. A query never sees another namespace. Vector ids are unique across the whole index though, not per namespace, so two tenants uploading `faq` would overwrite each other. Each id gets a prefix: a 16-character FNV-1a hash of the tenant id plus a colon. The Worker strips it from results.

Every request needs the `API_SECRET` bearer token. Put this behind your own API, which decides which tenant the user belongs to. Never take the tenant id from the end user.

This example embeds each document whole. Split long documents into chunks of a few hundred words before you upload them.

## How it breaks in production

**An index per tenant fell over at signup.** Our first design created 11 indexes for each new tenant through the REST API. Any one of them could fail with a `500` and leave the tenant half set up. At 11 per tenant, the account limit of 50,000 indexes would run out at about 4,545 tenants. Namespaces in one shared index need no setup at all.

**Vector ids went over 64 bytes.** We prefixed ids with the raw tenant id, 35 bytes, and normal ids went past Vectorize's 64-byte cap. Writes failed with error `40008`. The 16-character hash prefix fixed it, and the Worker now checks id length before it writes.

**One index has a ceiling.** A Vectorize index holds 10 million vectors. Past a few million, shard: keep a tenant-to-index map in KV, pin each tenant to one index, and open the next index well before the current one is full so pinned tenants have room to grow. We open a new one at 8 million. Bindings are fixed at deploy time, so indexes you create at runtime need the Vectorize REST API.

## Deploy

```sh
npm install
npx wrangler vectorize create rag-docs --dimensions=768 --metric=cosine
npx wrangler deploy
npx wrangler secret put API_SECRET
curl -X POST https://cloudflare-vectorize-multi-tenant.<your-subdomain>.workers.dev/v1/tenants/acme/documents \
  -H "authorization: Bearer $API_SECRET" \
  -d '{"documents":[{"id":"refunds","text":"Refunds are paid within 5 working days."}]}'
curl -X POST https://cloudflare-vectorize-multi-tenant.<your-subdomain>.workers.dev/v1/tenants/acme/ask \
  -H "authorization: Bearer $API_SECRET" -d '{"question":"How long do refunds take?"}'
```
