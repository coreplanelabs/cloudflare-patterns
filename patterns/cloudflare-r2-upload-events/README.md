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

You run a photo app where files land in R2 from your Worker, from presigned URLs and from a customer's S3 script, and you need every one of them in your database, with thumbnails, without making the upload wait.

Use this when files arrive from more than one place or processing is slower than an upload should feel. If you only ever upload through one Worker and the processing takes milliseconds, do it inline and skip the queue.

## How it works

`PUT /uploads/incoming/<name>` checks `content-length` (100 MB max) and streams the body into R2 with `env.UPLOADS.put()`, without buffering or processing it.

An R2 event notification rule sends a message to the `upload-events` queue for every object created or deleted under `incoming/`. The same Worker consumes it:

- On a create, it calls `env.UPLOADS.head()` for the object's current metadata and upserts a row in D1.
- On a delete, it sets `deleted_at` on the row.

Thumbnails, virus scans and text extraction go in the consumer too, never in the request path.

## Common pitfalls

**Writing back to the watched prefix loops forever.** If the consumer writes a thumbnail somewhere the rule watches, that write fires another event, which writes another thumbnail, and so on. Scope the rule to a prefix (`incoming/` here) and write derived files somewhere else.

**Events arrive out of order, and sometimes twice.** An overwrite can be processed before the original upload. Don't trust the event payload: read the object's current state with `head()`, and only let newer uploads win (`WHERE excluded.uploaded_at >= objects.uploaded_at`).

**The notification rule isn't part of your config.** It lives outside `cloudflare.config.ts` and is created with its own command, so it's easy to forget in a new environment, and then the index never fills. Put `cf r2 buckets event-notifications create` in your deploy script.

**The object may be gone by the time you read it.** A file can be deleted between the event and the consumer run, and then `head()` returns `null`. Acknowledge the message. Retrying only walks it into the dead letter queue.

**One client can fill your bucket.** A Worker that accepts any body stores whatever it's sent. Check `content-length` before you write.

## Deploy

The first `cf deploy` creates the bucket and the database. `cf d1 list` prints the database's `uuid`. Pass it as `<DATABASE_ID>`. The last command connects the bucket to the queue, and takes the `queue_id` that `cf queues list` prints for `upload-events`.

```sh
npm install
npx cf queues create --queue-name upload-events
npx cf queues create --queue-name upload-events-dead-letters
npx cf deploy
npx cf d1 list --name uploads-index
npx cf d1 migrations apply <DATABASE_ID>
npx cf queues list
npx cf r2 buckets event-notifications create <QUEUE_ID> --bucket-name uploads \
  --rules '[{"actions":["PutObject","CopyObject","CompleteMultipartUpload","DeleteObject","LifecycleDeletion"],"prefix":"incoming/"}]'
curl -X PUT --data-binary @photo.jpg -H 'content-type: image/jpeg' \
  https://cloudflare-r2-upload-events.<your-subdomain>.workers.dev/uploads/incoming/photo.jpg
```
