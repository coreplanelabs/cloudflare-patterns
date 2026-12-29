---
title: "Query an R2 data lake with Cloudflare R2 SQL from a Worker"
description: "Cloudflare R2 SQL from a Worker: query Iceberg tables on R2 with a timeout, a retry for shed scans and a size cap."
services: [worker, r2]
tags: [r2-sql, iceberg, data-lake, sql, retries]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: client, kind: client, label: Dashboard }
    - { id: api, kind: worker, label: Query Worker }
    - { id: sql, kind: external, label: R2 SQL API }
    - { id: lake, kind: r2, label: Iceberg table }
  edges:
    - { from: client, to: api, label: GET /events?type= }
    - { from: api, to: sql, label: "POST query, 30s timeout" }
    - { from: sql, to: lake, label: scan Parquet }
---

## When to use it

Your events land as Iceberg tables in R2 and you want to query them from your API. The R2 SQL endpoint is one `fetch()` away. Then a scan takes 16 seconds, the engine sheds it with a bare `422`, or a wide result takes the isolate down. This is the small client that handles all three, plus a Worker that serves parameterised queries.

Use it for admin pages, exports and scheduled reports. Don't put it behind every page view: queries take seconds. Put Analytics Engine, D1 or a cache in front for that (see the [Pipelines and Analytics Engine pattern](/patterns/cloudflare-pipelines-analytics-engine)).

## How it works

The Worker builds SQL from a fixed shape. `GET /events?type=signup&from=&to=&limit=` lists rows, and `GET /summary` runs three aggregate panels. Values go in as escaped literals, after validation: a pattern for `type`, a range for `limit`, numbers for a window of at most 31 days. Every query bounds `__ingest_ts`, the column Pipelines partitions by, so R2 SQL reads only the files for that window.

The client in `src/r2-sql.ts` posts to `https://api.sql.cloudflarestorage.com/api/v1/accounts/{account}/r2-sql/query/{bucket}`, and:

- Gives up after 30 seconds with `AbortSignal.timeout()`.
- Retries only a shed query: a `422` with no error message. The client waits 17 seconds plus up to 5 seconds of jitter, at most 3 tries. A `400`, `401`, `403` or a timeout is never retried.
- Reads at most 8 MB of response as a stream, instead of calling `response.json()` on whatever shows up.
- Returns a failure kind, never the engine's text. The Worker maps the kind to a status and a fixed message, and logs only the kind, the status and `bytesScanned`.

`/events` is user-facing, so it gets one attempt. Nobody should sit through 40 seconds of retries. The three `/summary` panels get three.

## Common pitfalls

**Latency swings a lot, and busy scans get shed with 422.** The same query can take 3 seconds or 16, and the engine sheds scans when too many run at once. Retrying straight away just recreates the load. Back off for about as long as a typical scan, with jitter, and keep dashboard scans to 3 at a time.

**A large result can crash the isolate.** A Worker has 128 MB, and parsed JSON takes several times its size on the wire. One wide `SELECT *` with a high limit is enough. The 8 MB cap turns that into a `400` that tells the caller to narrow the query.

**Retrying a timeout can bill you twice.** R2 SQL bills the bytes it scans, and a query that timed out on your side may have scanned everything anyway. That's why only the `422` shed is retried: it didn't scan.

**Engine errors can quote row data.** A failed cast or parse can include values from the rows it read, so the Worker never returns or logs the engine's message. If tenants share a table, also project each column as `CASE WHEN tenant = X THEN col END` in a CTE. The engine can reorder conditions, so otherwise a cast that fails on another tenant's row could leak into an error.

**The table doesn't exist until the first write.** Pipelines creates it with its first committed file, and R2 SQL answers `404` until then. The Worker treats that as no rows.

## Deploy

You need an R2 bucket with R2 Data Catalog and a table with at least `timestamp` and `type`. The [Pipelines and Analytics Engine pattern](/patterns/cloudflare-pipelines-analytics-engine) creates `analytics.events` in `events-lake`.

Set `ACCOUNT_ID`, `LAKE_BUCKET` and `LAKE_TABLE` in `cloudflare.config.ts`. `R2_SQL_TOKEN` needs R2 SQL Read, R2 Data Catalog Read and R2 Storage Read. `API_TOKEN` is any long random string your callers send.

```sh
npm install
npx cf deploy
echo "$R2_SQL_TOKEN" | npx cf workers secrets update R2_SQL_TOKEN --worker cloudflare-r2-sql --type secret_text
echo "$API_TOKEN" | npx cf workers secrets update API_TOKEN --worker cloudflare-r2-sql --type secret_text
```

```sh
URL=https://cloudflare-r2-sql.<your-subdomain>.workers.dev
curl "$URL/events?type=signup&limit=20" -H "authorization: Bearer $API_TOKEN"
curl "$URL/summary" -H "authorization: Bearer $API_TOKEN"
```
