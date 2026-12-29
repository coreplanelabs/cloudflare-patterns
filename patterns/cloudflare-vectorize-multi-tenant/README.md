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

## Common pitfalls

**An index per tenant doesn't scale.** Creating indexes for each new tenant through the REST API makes signup fragile: any one call can fail with a `500` and leave the tenant half set up. It also runs into the account limit of 50,000 indexes, which at 11 indexes per tenant is about 4,545 tenants. Namespaces in one shared index need no setup at all.

**Vector ids are capped at 64 bytes.** Prefix ids with a raw tenant id and ordinary ids go over, and writes fail with error `40008`. The 16-character hash prefix keeps them short, and the Worker checks id length before it writes.

**One index tops out at 10 million vectors.** Past a few million, shard: keep a tenant-to-index map in KV, pin each tenant to one index, and open the next index well before the current one is full, so pinned tenants have room to grow. Opening a new one at 8 million leaves plenty of room. Bindings are fixed at deploy time, so indexes you create at runtime go through the Vectorize REST API.

## Deploy

```sh
npm install
npx cf vectorize create --name rag-docs --index-config-dimensions 768 --index-config-metric cosine
npx cf deploy
echo "$API_SECRET" | npx cf workers secrets update API_SECRET --worker cloudflare-vectorize-multi-tenant --type secret_text
curl -X POST https://cloudflare-vectorize-multi-tenant.<your-subdomain>.workers.dev/v1/tenants/acme/documents \
  -H "authorization: Bearer $API_SECRET" \
  -d '{"documents":[{"id":"refunds","text":"Refunds are paid within 5 working days."}]}'
curl -X POST https://cloudflare-vectorize-multi-tenant.<your-subdomain>.workers.dev/v1/tenants/acme/ask \
  -H "authorization: Bearer $API_SECRET" -d '{"question":"How long do refunds take?"}'
```
