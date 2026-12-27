---
title: Say what the pattern does in a few words
description: One or two sentences on the problem it solves and how, between 40 and 180 characters.
services: [worker]
tags: []
authors:
  - name: Your Name
    github: your-github-username
added: __DATE__
diagram:
  nodes:
    - { id: client, kind: client, label: Client }
    - { id: api, kind: worker, label: API Worker }
  edges:
    - { from: client, to: api, label: request }
---

## When to use it

Start with a real example: who needs this and what they are building. "You run a status page, and every customer wants it on their own domain." Then say when this pattern is the wrong choice, and link to the one that fits better.

## How it works

Walk through the diagram from left to right. Name each binding and say what it does.

## How it breaks in production

**Start each failure with a bold one-line summary.** Then say what you saw, why it happened and what fixed it. Write the ones you have hit, not the ones you have imagined.

## Deploy

```sh
npm install
npx wrangler deploy
```
