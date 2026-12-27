---
title: "Process Cloudflare R2 uploads with event notifications and Queues"
description: "Cloudflare R2 event notifications send every new upload to a Queue, and a consumer Worker indexes it in D1 without slowing the upload."
services: [worker, r2, queue, d1]
tags: [file-upload, event-notifications, indexing]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: Uploader }
    - { id: api, kind: worker, label: Upload Worker }
    - { id: bucket, kind: r2, label: uploads }
    - { id: events, kind: queue, label: upload-events }
    - { id: indexer, kind: worker, label: Indexer }
    - { id: db, kind: d1, label: objects }
  edges:
    - { from: client, to: api, label: PUT /uploads/... }
    - { from: api, to: bucket, label: put }
    - { from: bucket, to: events, label: object-create, async: true }
    - { from: events, to: indexer, label: batch, async: true }
    - { from: indexer, to: db, label: upsert }
---

## When to use it

You run a photo app. Files land in R2 from your Worker, from presigned URLs and from a customer's S3 script, and you need every one of them in your database, with thumbnails, without making the upload wait.

Use this when files arrive from more than one place or processing is slower than an upload should feel. If you only ever upload through one Worker and the processing takes milliseconds, do it inline and skip the queue.

## How it works

`PUT /uploads/incoming/<name>` checks `content-length` (100 MB max) and streams the body into R2 with `env.UPLOADS.put()`. No buffering, no processing.

An R2 event notification rule sends a message to the `upload-events` queue for every object created or deleted under `incoming/`. The same Worker consumes it:

- On a create, it calls `env.UPLOADS.head()` for the object's current metadata and upserts a row in D1.
- On a delete, it sets `deleted_at` on the row.

Thumbnails, virus scans and text extraction go in the consumer too. Never in the request path.

## How it breaks in production

**Writing back to the same bucket loops forever.** The consumer writes a thumbnail under a prefix the rule watches. That write fires a new event, which writes another thumbnail. Scope the rule to a prefix (`incoming/` here) and write derived files somewhere else.

**Events arrive out of order, and more than once.** An overwrite can be processed before the original upload, and the same event can come twice. Don't trust the event payload. Read the object's current state with `head()`, and only let newer uploads win (`WHERE excluded.uploaded_at >= objects.uploaded_at`).

**Staging has a bucket with no events.** The notification rule isn't in `wrangler.jsonc`. It's created with a separate command, and it's easy to forget in a new environment, so the index never fills. Put `wrangler r2 bucket notification create` in your deploy script.

**The object is gone by the time you read it.** A file can be deleted between the event and the consumer run, and `head()` returns `null`. Acknowledge the message. Retrying it only walks it into the dead letter queue.

**One client fills your bucket.** A Worker that accepts any body stores whatever it is sent. Check `content-length` before you write.

## Deploy

Wrangler creates the bucket and the database on the first deploy. The last command connects the bucket to the queue.

```sh
npm install
npx wrangler queues create upload-events
npx wrangler queues create upload-events-dead-letters
npx wrangler deploy
npx wrangler d1 migrations apply uploads-index --remote
npx wrangler r2 bucket notification create uploads \
  --event-types object-create object-delete \
  --prefix incoming/ --queue upload-events
curl -X PUT --data-binary @photo.jpg -H 'content-type: image/jpeg' \
  https://cloudflare-r2-upload-events.<your-subdomain>.workers.dev/uploads/incoming/photo.jpg
```
