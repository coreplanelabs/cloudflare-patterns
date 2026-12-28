---
title: "Run untrusted code in Cloudflare Sandboxes"
description: "Cloudflare Sandboxes for untrusted code: one sandbox per user, no internet, a hard deadline, capped output and a new container when one breaks."
services: [worker, durable-object, container]
tags: [sandbox, code-execution, ai-agents, untrusted-code, python]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: Your app }
    - { id: worker, kind: worker, label: Runner Worker }
    - { id: object, kind: durable-object, label: CodeSandbox }
    - { id: container, kind: container, label: Python sandbox }
  edges:
    - { from: client, to: worker, label: POST /run }
    - { from: worker, to: object, label: "getByName(name)" }
    - { from: object, to: container, label: exec python3 }
---

## When to use it

Your AI agent writes Python to answer a question about a CSV. Or your product has a "run" button on a code editor. Either way you have code you didn't write, and you need to run it somewhere it can't hurt you or anyone else.

A sandbox is a container that one Durable Object owns. Give each user, chat or agent run its own name, and it gets its own filesystem and processes. Files stay between runs while the container is up, so an agent can write a file in one step and read it in the next.

If the code is JavaScript you control, a Worker or a Dynamic Worker is cheaper and starts in milliseconds. Reach for a sandbox when you need a real Linux box: Python, pip packages, a shell, a compiler.

## How it works

`POST /sandboxes/<name>/run` with `{ "code": "...", "timeoutMs": 10000 }`. The Worker checks the body (256 KiB of code at most, a timeout between 1 and 60 seconds) and calls `run()` on the `CodeSandbox` object for that name.

The object:

1. Starts the container if it isn't running, with `enableInternet: false` and the `lite` instance, so untrusted code gets no network.
2. Sets a 10 minute inactivity timeout. A Durable Object restart drops it, so the constructor sets it again when it finds the container running.
3. Writes the code to `/workspace/main.py` with `Files` from `@cloudflare/sandbox`.
4. Runs `timeout -k 2 <seconds> python3 /workspace/main.py`. No shell, so nothing in the code can turn into a second command.
5. Reads stdout and stderr up to 64 KiB each, then stops reading.
6. Races the whole call against its own deadline: the timeout, plus the kill window, plus 10 seconds.

`DELETE /sandboxes/<name>` destroys the container. Call it when the chat or the agent run ends. An idle sandbox sleeps after 10 minutes anyway, and the next run starts a fresh one.

The `Dockerfile` is Python plus the `sandbox-shim` helper that `Files` needs. Install whatever the code may import in the image. With no internet, `pip install` at run time won't work, and that's the point.

## Common pitfalls

**A command can outlive its timeout by minutes.** A frozen container holds `exec()` open long after `timeout` should have killed the command. A 15 second command can come back after several minutes. Put the deadline on the Worker side, with an `AbortSignal` on `exec()`. If it fires, assume the container is broken: destroy it and tell the caller.

**`timeout -k` behind a shell never sends its SIGKILL.** If you wrap the command in `bash -c`, `timeout` signals the group, bash dies, and `timeout` exits because its direct child is gone. A grandchild that ignores SIGTERM keeps its CPU and memory into the next run. Run `timeout` directly, with no shell in between, so it waits on the process that matters.

**A fork bomb leaves the container unusable.** Code that spawns processes in a loop fills the process table, and after that every command fails with `fork: Resource temporarily unavailable`, even `ls`. The runner looks for that text in stderr and destroys the container. Match the fork error specifically: a bare "Resource temporarily unavailable" also shows up on healthy containers.

**A full disk breaks the next run too.** Code that writes forever fills `/workspace`, and then the next `writeFile` fails as well. Destroy the container and start over. If users need their files to survive that, back the directory up to R2 first.

**Unbounded output takes the isolate down.** A `print` in a loop produces hundreds of megabytes, and `proc.output()` buffers all of it. Read the streams yourself, stop at a cap, cancel the rest and return `truncated: true`.

**Running sandboxes keep the old image.** A deploy doesn't replace a running container, so sandboxes stay on the old image, with the old Python packages, until they go idle. If a change has to land now, destroy the sandboxes you care about after the deploy.

## Deploy

Docker must be running: Wrangler builds the image and pushes it to Cloudflare's registry.

```sh
npm install
npx wrangler deploy
```

The first deploy takes a few minutes. The first run on a new name waits for its container to start.

```sh
curl -X POST https://cloudflare-sandbox-code-runner.<your-subdomain>.workers.dev/sandboxes/alice/run \
  -H 'content-type: application/json' \
  -d '{"code": "import sys; print(sys.version)"}'

curl -X DELETE https://cloudflare-sandbox-code-runner.<your-subdomain>.workers.dev/sandboxes/alice
```

This Worker has no auth, so put your own in front of it before anyone else can reach it, and derive the sandbox name from the signed-in user, never from the request body.
