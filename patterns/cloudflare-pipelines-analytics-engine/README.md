---
title: "Cloudflare Pipelines and Analytics Engine for event analytics"
description: "Cloudflare Pipelines keeps every event in an Iceberg table on R2. Analytics Engine keeps a sample for fast charts."
services: [worker, pipeline, r2, analytics-engine]
tags: [analytics, events, iceberg, r2-sql, sampling]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: app, kind: client, label: Your app }
    - { id: dashboard, kind: client, label: Dashboard }
    - { id: api, kind: worker, label: Events Worker }
    - { id: stream, kind: pipeline, label: events stream }
    - { id: lake, kind: r2, label: Iceberg table }
    - { id: stats, kind: analytics-engine, label: events_stats }
  edges:
    - { from: app, to: api, label: POST /events }
    - { from: dashboard, to: api, label: GET /stats or /events }
    - { from: api, to: stream, label: every event, async: true }
    - { from: stream, to: lake, label: Parquet every 60s, async: true }
    - { from: api, to: stats, label: weighted sample, async: true }
    - { from: api, to: lake, label: R2 SQL row reads }
---

## When to use it

You want product analytics: every click stored, and a dashboard that loads in under a second, and no single store does both. So every event goes to an Iceberg table on R2 through Pipelines, and a weighted sample goes to Workers Analytics Engine for the charts.

The same shape fits audit trails, API usage and webhook logs, and anything where you want the raw rows in open tables that Spark, DuckDB or Snowflake can read later.

If you only need counts, Analytics Engine alone is simpler. If every answer must be exact, read the lake and accept a few seconds per query.

## How it works

**Ingest.** Your app sends `POST /events`: one event or an array, each with a `type` and optional `path`, `durationMs` and `properties`. The Worker sends every row to the stream with `env.EVENTS.send()`, in chunks of at most 4 MB. Only after that succeeds does it write to Analytics Engine. A failed send returns `503`, the app retries, and nothing is half stored.

**The lake.** The sink writes zstd Parquet and commits to the Iceberg table every 60 seconds. Pipelines adds `__ingest_ts` and partitions by it. Properties are two parallel arrays, `propNames` and `propValues`, not one JSON column (more on that below).

**The sample.** Analytics Engine takes 250 `env.STATS.writeDataPoint()` calls per invocation. The Worker writes at most 200: with more events, it keeps 200 spread evenly across the batch, and each point carries `weight = events / points kept` in `double1`. Analytics Engine has no NULL, so a missing duration is `-1` and the averages skip it. A refused write is logged and ignored. The events are already in the lake.

**Reads.**

- `GET /stats?groupBy=type|path|country` calls the Analytics Engine SQL API. Counts are `SUM(double1 * _sample_interval)`, never `count()`. One factor is your weight, the other is Analytics Engine's own sampling.
- `GET /events?type=&search=&limit=` calls R2 SQL for rows. Every query bounds `__ingest_ts`, which prunes files, and `timestamp`, which gives the exact window.

## Common pitfalls

**A JSON column breaks R2 SQL queries.** `json_get_*` refuses documents over 2,000 bytes, and one such row anywhere in a scan fails the whole query. Store properties as parallel arrays instead, which read any row: `propValues[CAST(array_position(propNames, 'plan') AS BIGINT)]`.

**A Pipelines send is capped at 5 MB.** Sizing batches by the incoming request isn't enough, because a stored row can be several times bigger than the event it came from. The Worker measures the rows themselves and sends 4 MB chunks.

**Sampling can hide rare events.** In a sampled batch, one event among thousands often gets no point at all, so the chart says zero while the lake lists it. Uniform sampling is fine for totals. If rare events matter, sample per group (per `type` and error state, smallest groups first), or re-read small answers from the lake.

**Analytics Engine keeps 90 days and can't delete.** Data ages out on its own, and you can't honour a deletion request in there. Keep personal data and free text out of the blobs. `/stats` refuses windows older than 90 days, so send those questions to the lake.

**The lake is about a minute behind.** The sink commits every roll interval, 60 seconds here, while Analytics Engine sees an event within seconds. For that minute, a chart and a row list disagree.

**R2 SQL returns 404 until the first write.** The sink creates the table with its first file, so a brand-new setup has no table. The Worker returns no rows rather than an error.

## Deploy

Create the bucket, turn on the catalog and save the stream schema:

```sh
npm install
npx cf r2 buckets create --name events-lake
npx cf basin-catalog enable events-lake

cat > schema.json <<'EOF'
{
  "fields": [
    { "name": "timestamp", "type": "timestamp", "required": true },
    { "name": "type", "type": "string", "required": true },
    { "name": "path", "type": "string", "required": false },
    { "name": "country", "type": "string", "required": false },
    { "name": "durationMs", "type": "float64", "required": false },
    { "name": "propNames", "type": "list", "required": false, "items": { "type": "string" } },
    { "name": "propValues", "type": "list", "required": false, "items": { "type": "string" } }
  ]
}
EOF
```

Create the stream, the sink and the pipeline. `CATALOG_TOKEN` needs R2 Data Catalog and R2 Storage write access, and `ACCOUNT_ID` is your account id:

```sh
npx cf pipelines streams create --name events_stream \
  --http-enabled=false --http-authentication=false --worker-binding-enabled \
  --schema-fields "$(node -p 'JSON.stringify(require("./schema.json").fields)')"
npx cf pipelines sinks create --name events_sink --type r2_data_catalog \
  --sink-config-account-id "$ACCOUNT_ID" --sink-config-bucket events-lake \
  --sink-config-namespace analytics --sink-config-table-name events \
  --sink-config-token "$CATALOG_TOKEN" --sink-config-rolling-policy-interval-seconds 60 \
  --format-type parquet --format-compression zstd
npx cf pipelines create --name events_pipeline \
  --sql "INSERT INTO events_sink SELECT * FROM events_stream"
```

In `cloudflare.config.ts`, set the `streamId` of the `EVENTS` binding to the id from `npx cf pipelines streams list`, and `ACCOUNT_ID` to your account id. Then the secrets: `AE_API_TOKEN` needs Account Analytics Read, `R2_SQL_TOKEN` needs R2 SQL Read, R2 Data Catalog Read and R2 Storage Read, and `API_TOKEN` is any long random string your app sends.

```sh
npx cf deploy
echo "$API_TOKEN" | npx cf workers secrets update API_TOKEN --worker cloudflare-pipelines-analytics-engine --type secret_text
echo "$AE_API_TOKEN" | npx cf workers secrets update AE_API_TOKEN --worker cloudflare-pipelines-analytics-engine --type secret_text
echo "$R2_SQL_TOKEN" | npx cf workers secrets update R2_SQL_TOKEN --worker cloudflare-pipelines-analytics-engine --type secret_text
```

Send an event and read it back:

```sh
URL=https://cloudflare-pipelines-analytics-engine.<your-subdomain>.workers.dev
curl -X POST "$URL/events" -H "authorization: Bearer $API_TOKEN" \
  -d '[{"type":"signup","path":"/pricing","properties":{"plan":"pro"}}]'
curl "$URL/stats?groupBy=type" -H "authorization: Bearer $API_TOKEN"
curl "$URL/events?type=signup" -H "authorization: Bearer $API_TOKEN"
```
