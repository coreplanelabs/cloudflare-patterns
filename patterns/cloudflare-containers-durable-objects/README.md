---
title: "Run Cloudflare Containers behind a Durable Object"
description: "Cloudflare Containers behind a Durable Object: one container per name, started on demand, kept warm while it's busy."
services: [worker, durable-object, container]
tags: [containers, docker, cold-start]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: Client }
    - { id: worker, kind: worker, label: Router Worker }
    - { id: object, kind: durable-object, label: AppContainer }
    - { id: container, kind: container, label: Node server }
  edges:
    - { from: client, to: worker, label: /<name>/<path> }
    - { from: worker, to: object, label: "getByName(name)" }
    - { from: object, to: container, label: port 8080 }
---

## When to use it

You need ffmpeg to make video thumbnails, and it won't run in a Worker. Same story for a headless browser, a Python runtime or any long-lived process. Put it in a container, give each user, session or tenant their own, and let a Durable Object decide when it runs.

Two more reasons to reach for it: you want state in the container's memory or disk, or you want outbound traffic to come from container IPs instead of Workers.

If your code runs in a Worker, don't do this. A Worker is cheaper and starts faster.

## How it works

A request to `/<name>/<path>` hits the Router Worker. It reads the body in full (capped at 10 MiB), then calls `env.CONTAINERS.getByName(name).fetch()`. One name, one Durable Object, one container.

The object hands the request to `ContainerHost`, which:

1. Calls `ctx.container.start()` with the image, the instance type and the env, if the container isn't running.
2. Polls the port every 100 ms for up to 30 seconds. Any HTTP response means ready.
3. Destroys the container if it never gets there, and resets its ready promise. The next request starts clean instead of waiting on a dead start.
4. Sets the inactivity timeout to 10 minutes with `setInactivityTimeout()`.
5. Rewrites the URL to `http://container/<path>` and forwards the request through `getTcpPort(8080).fetch()`, body read into memory.

When the Durable Object restarts, the container can keep running but its inactivity timeout is gone. So the constructor calls `host.resume()` inside `ctx.blockConcurrencyWhile()`, and the timeout is back before any request runs.

`container/server.mjs` is a tiny Node server that echoes its instance id. Swap in your app and keep it listening on `PORT`.

## Pitfalls

**Streaming a request body to the container closes the connection.** If you pass `request.body` as a stream over RPC to the object and on into the container, the container connection drops. Read the body into an `ArrayBuffer` first. The 10 MiB cap in the Worker keeps that from costing you much memory.

**A rotated secret doesn't reach a running container.** A container reads its env once, at `start()`, and a deploy resumes the running container rather than starting a fresh one. So it keeps the old secret, its health check still says ok, and its real work fails. Put a fingerprint of the config in the container's env and compare it in the object. If they differ, destroy the container, and the next request starts it with the new values.

**You can't change the scheduling policy later.** A container app keeps the policy it was created with. Moving to `durable_object` means a new class name, a new container name and a hard cutover from the old one, so pick it up front.

**Exit code 137 means out of memory.** We saw it 27 to 57 times a day before we noticed. The work inside the container had no bound and the instance was too small. A bigger instance type and bounded batches inside the container stop it.

**Some upstream firewalls block Workers but not containers.** One API we call blocks the IP range Workers send from, but lets the container's traffic through. Routing those calls through a small proxy in a container works, and it's one of the more common reasons to run a container at all.

## Deploy

Docker must be running: Wrangler builds the image and pushes it to Cloudflare's registry.

```sh
npm install
npx wrangler deploy
```

The first deploy takes a few minutes. The first request to a new name waits for its container to start.

```sh
curl https://cloudflare-containers-durable-objects.<your-subdomain>.workers.dev/alice/hello
curl -X POST --data-binary @file.bin https://cloudflare-containers-durable-objects.<your-subdomain>.workers.dev/bob/upload
```

Need more memory or CPU? Change `instance` in `src/index.ts` (`lite`, `basic`, `standard-1` to `standard-4`).
