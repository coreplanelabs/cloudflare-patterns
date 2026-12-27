---
title: "Build a data lake on Cloudflare R2 with Pipelines and Iceberg"
description: "Workers send events to Cloudflare Pipelines, which writes Iceberg tables to R2 Data Catalog. Query them with R2 SQL, DuckDB, Spark or PyIceberg."
services: [worker, cron, pipeline, r2]
tags: [data-lake, iceberg, pipelines, r2-sql, retention, schema-design]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: app, kind: client, label: Your Workers }
    - { id: cron, kind: cron, label: Every 5 minutes }
    - { id: api, kind: worker, label: Ingest Worker }
    - { id: stream, kind: pipeline, label: lake_events_stream }
    - { id: lake, kind: r2, label: Iceberg on R2 }
    - { id: sql, kind: external, label: R2 SQL }
    - { id: engines, kind: external, label: "DuckDB, Spark" }
  edges:
    - { from: app, to: api, label: POST /events }
    - { from: cron, to: api, label: heartbeat }
    - { from: api, to: stream, label: send() in 4 MB chunks, async: true }
    - { from: stream, to: lake, label: Parquet every 60s, async: true }
    - { from: api, to: sql, label: freshness check }
    - { from: sql, to: lake, label: scan by __ingest_ts }
    - { from: engines, to: lake, label: Iceberg REST catalog }
---

## When to use it

You run a SaaS on Workers, and every request, job and webhook should leave a row you can query next month. Your product team wants SQL. Your data team wants Spark. Nobody wants to run Kafka. Pipelines takes events from a Worker binding, writes Parquet into Apache Iceberg tables in R2 Data Catalog, and every engine that speaks the Iceberg REST catalog can read them.

This pattern is the part that decides whether the lake still works in three months: the event envelope, the stream, sink and catalog setup, partitioning, compaction, retention, freshness, batching, and reading the tables from outside Cloudflare.

It is the wrong tool for a dashboard that must load in under a second. Data shows up a minute or more after you send it, and each R2 SQL query takes seconds. For that, put a sample in Analytics Engine next to the lake (see the [Pipelines and Analytics Engine pattern](/patterns/cloudflare-pipelines-analytics-engine)). To query the lake from your own API with timeouts, retries and a size cap, use the [R2 SQL pattern](/patterns/cloudflare-r2-sql).

## How it works

**The envelope.** Every row has the same shape, in `schema.json`:

- `id`, `timestamp`, `version`, `type` and `tenantId` are required. `id` comes from the caller when it has one, so a retried request can be deduplicated on read.
- `source`, `status` and `durationMs` are typed, top-level columns. Anything you filter or group by often goes here.
- Everything else goes in `attributes`, which the Worker splits into four lists: `attrNames` and `attrValues` for text, `numNames` and `numValues` for numbers.

Why not one JSON `data` column? R2 SQL's JSON functions failed whole queries on large documents, and the [Pipelines and Analytics Engine pattern](/patterns/cloudflare-pipelines-analytics-engine) tells that story. Why not nested structs? I saw a `WHERE` on a struct field in R2 SQL match every row, in August 2026. So the columns you filter on are flat, and the lists hold the long tail. The lists also let you add an attribute without touching the schema, which matters because you can't change it (see below).

Read an attribute like this:

```sql
SELECT attrValues[CAST(array_position(attrNames, 'plan') AS BIGINT)] AS plan, count(*)
FROM lake.events
WHERE __ingest_ts >= NOW() - INTERVAL '1' DAY AND array_has(attrNames, 'plan')
GROUP BY 1
```

**Ingest.** `POST /events` takes one event or up to 1,000. `toRow()` in `src/lake.ts` checks each one: a `type` and a `tenantId` that match a pattern, a timestamp within the last 7 days, attributes capped at 64 and at 1,024 characters each, and at most 16 KB per stored row. Bad events come back in `refused` with their index and the reason. Good ones go to `LakeWriter`.

**Batching.** `LakeWriter.add()` buffers rows and `flush()` sends them with `env.EVENTS.send()` in chunks of at most 4 MB, under the 5 MB cap on one send. One request with 1,000 events is one subrequest, not 1,000. If a chunk fails, `flush()` throws `LakeSendFailed` with how many rows were sent, and the Worker returns `503`. The caller retries with the same ids. In your own Workers, use the same class and flush once per request:

```ts
const lake = new LakeWriter(env.EVENTS);
lake.add(row);
ctx.waitUntil(lake.flush().catch((error) => console.error("lake send failed", { error: String(error) })));
```

**Stream, sink, pipeline.** The stream has the schema and a Worker binding, with its HTTP endpoint off. The sink writes zstd Parquet into `lake.events` and commits every 60 seconds, the minimum for an R2 Data Catalog sink. The pipeline is one statement: `INSERT INTO lake_events_sink SELECT * FROM lake_events_stream`.

**Partitioning.** Pipelines adds `__ingest_ts` to every row and partitions the table by its day. That is the only column R2 SQL prunes files by. Your `timestamp` is when the event happened, and a late event lands in the partition of the day it arrived. So bound every query on both: `__ingest_ts` with a margin to skip files, `timestamp` for the exact window.

**Compaction and snapshots.** A sink that commits every minute makes at least 1,440 commits a day, each with new small files and a new snapshot. Catalog compaction merges files into 128 MB targets. Snapshot expiration drops snapshots older than 7 days and deletes the data files no kept snapshot references.

**Retention.** Snapshot expiration does not delete rows. `scripts/expire.py` does: it deletes every row whose `__ingest_ts` is before a UTC midnight `KEEP_DAYS` ago. That filter covers whole day partitions, so PyIceberg drops their files without rewriting any Parquet. Seven days later, snapshot expiration removes the files from R2.

**Freshness.** Every 5 minutes the cron writes a `lake.heartbeat` row, then asks R2 SQL for the newest heartbeat. The gap is your real emit-to-queryable delay. With a 60-second roll it should stay under 10 minutes (`MAX_LAG_MINUTES`); the Worker logs `lake is behind` when it doesn't. `GET /freshness` returns the same number.

**Other engines.** The catalog speaks the Iceberg REST protocol. `scripts/query.sql` attaches it to DuckDB; Spark, Trino, Snowflake and PyIceberg take the same catalog URI, warehouse and token. Give readers a read-only token: R2 Data Catalog Read plus R2 Storage Read.

## How it breaks in production

**Queries got slower every day, then R2 SQL refused them.** The error was `scan limit exceeded: the query references N Iceberg manifests, exceeding the maximum of 5000`. One table had 11,917 snapshots and 11,350 small files, all from plain appends. The catalog said compaction was `enabled`, but its status also showed `credential_status: absent`. Maintenance runs need a stored service credential, and without one every job was skipped. Enabling compaction at the catalog level with `--token` stores it. After setup, read the catalog from the API (`GET /accounts/{account_id}/r2-catalog/{bucket}`) and check `credential_status`, not only the toggle. Recovery wasn't instant either: compaction caught up over hours, not minutes.

**Rows past retention never went away.** Snapshot expiration removes old snapshots and the files only they referenced. Rows that are still in the current snapshot stay forever, and R2 storage grows with them. We added a scheduled delete of whole `__ingest_ts` days. Now and then its commit collides with a compaction commit (`CommitFailedException`); the next run retries it. And keep `--retain-last` low: a snapshot expires only when it is past the age limit and outside the newest N, so on a quiet table a high N keeps deleted files for weeks.

**Events were accepted and never showed up.** A structured stream takes an event that doesn't match its schema, answers fine, and drops it at the sink. A missing required field did that to us; so did a top-level field the schema didn't declare, which was silently left out. The Worker now refuses those events up front with a reason. For anything that gets past it, the `pipelinesUserErrorsAdaptiveGroups` GraphQL dataset counts drops by `errorType` (`missing_field`, `type_mismatch` and so on).

**A schema change lost 35 minutes of events.** You can't modify a stream's schema or a pipeline's SQL. You delete and recreate. Events sent between the delete and the create are gone; our staging lake lost about 35 minutes that way. The roll interval is stuck too: a sink can't be created for an Iceberg table that already exists, so changing it means dropping the table. That's why the envelope has lists and a `version` column. New attributes need no change at all. For a real change, create a new stream, sink and table next to the old ones, point the binding at the new stream, and query both until the old one ages out.

**One send per event ran a Workflow out of subrequests.** A bulk job emitted one event per row it deleted. Each emit was its own `send()`, and a Workflow instance shares one subrequest budget across its steps, so the job died long before it finished. Batching the same events into one send per chunk fixed it. That's `LakeWriter`.

## Deploy

`CATALOG_TOKEN` is an API token with R2 Data Catalog and R2 Storage read and write. Create the bucket, the catalog and its maintenance:

```sh
npm install
npx wrangler r2 bucket create events-lake
npx wrangler r2 bucket catalog enable events-lake
npx wrangler r2 bucket catalog compaction enable events-lake --target-size 128 --token "$CATALOG_TOKEN"
npx wrangler r2 bucket catalog snapshot-expiration enable events-lake --older-than-days 7 --retain-last 1 --token "$CATALOG_TOKEN"
npx wrangler r2 bucket catalog get events-lake
```

Create the stream from `schema.json`, the sink and the pipeline:

```sh
npx wrangler pipelines streams create lake_events_stream --schema-file schema.json --http-enabled=false
npx wrangler pipelines sinks create lake_events_sink --type r2-data-catalog \
  --bucket events-lake --namespace lake --table events \
  --catalog-token "$CATALOG_TOKEN" --compression zstd --roll-interval 60
npx wrangler pipelines create lake_events \
  --sql "INSERT INTO lake_events_sink SELECT * FROM lake_events_stream"
```

In `wrangler.jsonc`, set `pipelines[0].stream` to the id from `npx wrangler pipelines streams list`, and `ACCOUNT_ID` to your account id. `R2_SQL_TOKEN` needs R2 SQL Read, R2 Data Catalog Read and R2 Storage Read. `INGEST_TOKEN` is any long random string.

```sh
npx wrangler secret put INGEST_TOKEN
npx wrangler secret put R2_SQL_TOKEN
npx wrangler deploy
```

Send events:

```sh
URL=https://cloudflare-r2-data-lake.<your-subdomain>.workers.dev
curl -X POST "$URL/events" -H "authorization: Bearer $INGEST_TOKEN" -d '[
  {"id":"req-0001-a","type":"checkout.completed","tenantId":"acme","durationMs":182,"attributes":{"plan":"pro","items":3}},
  {"id":"req-0001-b","type":"email.sent","tenantId":"acme","status":"delivered"}
]'
```

After a couple of minutes, query them with R2 SQL:

```sh
export WRANGLER_BASIN_SQL_AUTH_TOKEN=$R2_SQL_TOKEN
npx wrangler r2 sql query "<ACCOUNT_ID>_events-lake" \
  "SELECT type, tenantId, count(*) AS events FROM lake.events WHERE __ingest_ts >= NOW() - INTERVAL '1' HOUR GROUP BY type, tenantId"
curl "$URL/freshness" -H "authorization: Bearer $INGEST_TOKEN"
```

Read the same table from DuckDB 1.4 or later. Put the catalog URI and warehouse from `npx wrangler r2 bucket catalog get events-lake` and a read-only token into `scripts/query.sql`, then:

```sh
duckdb < scripts/query.sql
```

Run retention daily from any machine or CI job:

```sh
pip install "pyiceberg[pyarrow]"
CATALOG_URI=... WAREHOUSE=... CATALOG_TOKEN=... KEEP_DAYS=30 python3 scripts/expire.py
```
