---
title: "Cloudflare WebSockets with Durable Objects and hibernation"
description: "Cloudflare Durable Objects as chat rooms: one object per room holds the WebSockets, keeps history in SQLite and hibernates when idle."
services: [worker, durable-object]
tags: [websockets, real-time, chat]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: browsers, kind: client, label: Browsers }
    - { id: router, kind: worker, label: Router Worker }
    - { id: room, kind: durable-object, label: Room "lobby" }
  edges:
    - { from: browsers, to: router, label: GET /rooms/lobby }
    - { from: router, to: room, label: getByName }
    - { from: room, to: browsers, label: broadcast, async: true }
---

## When to use it

You're building chat for a support tool. Every agent in a room has to see every message, and a plain Worker can't help: each connection lands on a different isolate in a different city, and none of them know about the others.

Use this for chat, presence, multiplayer cursors and live dashboards, where a group of clients shares state and you can split them by a natural key (room, document, game). If clients only need updates from the server and never talk to each other, Server-Sent Events from a Worker are simpler.

## How it works

The Worker turns the room name into an object with `env.ROOMS.getByName("lobby")`. Same name, same object, wherever the request comes from. So one object sees every connection in the room.

The object accepts each socket with `ctx.acceptWebSocket()`. That's the hibernation API: when the room goes quiet, the object is evicted from memory and the connections stay open. The next message wakes it and calls `webSocketMessage()`, which stores the message and sends it to every socket in `ctx.getWebSockets()`.

The object can be evicted at any moment, so nothing lives in class fields:

- The sender's name rides on the socket with `serializeAttachment()`.
- The last 50 messages live in SQLite (`ctx.storage.sql`), and new connections get them as history.
- `ctx.setWebSocketAutoResponse()` answers `ping` with `pong` without waking the object. Keep-alives are free.

## Common pitfalls

**A room is one thread.** A Durable Object handles one event at a time, so a room with thousands of chatty clients hits the limit of a single object, and adding servers won't help. Shard hot rooms, or fan the broadcast out through a tree of objects.

**Class fields are wiped on hibernation.** Keeping users in a `Map` on the class works in testing. In production the object gets evicted and the map comes back empty. Put per-connection data in the attachment and shared data in storage.

**Every deploy disconnects every client.** A new version restarts the objects and closes their sockets, and if every client reconnects at once you get a spike after each deploy. Reconnect with jittered backoff on the client.

**Broadcast cost grows with the square of the room.** If 1,000 clients each send one message, that's a million frames out. Throttle, batch updates into ticks, or send diffs.

**Memory is shared and capped.** Objects in the same isolate share 128 MB. Load the full history into memory, or buffer large payloads for many sockets, and the object runs out of memory and restarts, which disconnects everyone too.

## Deploy

```sh
npm install
npx wrangler deploy
npx wscat -c "wss://cloudflare-websockets-durable-objects.<your-subdomain>.workers.dev/rooms/lobby?name=ada"
```
