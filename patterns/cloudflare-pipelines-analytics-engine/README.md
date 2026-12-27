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

You want product analytics: every click stored, and a dashboard that loads in under a second. One store can't do both. So every event goes to an Iceberg table on R2 through Pipelines, and a weighted sample goes to Workers Analytics Engine for the charts.

The same shape fits audit trails, API usage and webhook logs, and anything where you want the raw rows in open tables that Spark, DuckDB or Snowflake can read later.

If you only need counts, Analytics Engine alone is simpler. If every answer must be exact, read the lake and accept a few seconds per query.

## How it works

**Ingest.** Your app sends `POST /events`: one event or an array, each with a `type` and optional `path`, `durationMs` and `properties`. The Worker sends every row to the stream with `env.EVENTS.send()`, in chunks of at most 4 MB. Only after that succeeds does it write to Analytics Engine. A failed send returns `503`, the app retries, and nothing is half stored.

**The lake.** The sink writes zstd Parquet and commits to the Iceberg table every 60 seconds. Pipelines adds `__ingest_ts` and partitions by it. Properties are two parallel arrays, `propNames` and `propValues`, not one JSON column (more on that below).

**The sample.** Analytics Engine takes 250 `env.STATS.writeDataPoint()` calls per invocation. The Worker writes at most 200: with more events, it keeps 200 spread evenly across the batch, and each point carries `weight = events / points kept` in `double1`. Analytics Engine has no NULL, so a missing duration is `-1` and the averages skip it. A refused write is logged and ignored. The events are already in the lake.

**Reads.**

- `GET /stats?groupBy=type|path|country` calls the Analytics Engine SQL API. Counts are `SUM(double1 * _sample_interval)`, never `count()`. One factor is your weight, the other is Analytics Engine's own sampling.
- `GET /events?type=&search=&limit=` calls R2 SQL for rows. Every query bounds `__ingest_ts`, which prunes files, and `timestamp`, which gives the exact window.

## How it breaks in production

**A JSON column broke R2 SQL queries.** Our first schema kept properties in one JSON string. `json_get_*` refuses documents over 2,000 bytes, about 14% of rows were bigger, and one such row in a scan fails the whole query. Parallel arrays read any row: `propValues[CAST(array_position(propNames, 'plan') AS BIGINT)]`.

**Sends failed at the Pipelines cap.** A send takes at most 5 MB. We sized batches by the incoming request, but a stored row can be many times bigger than the event it came from. The Worker now measures the rows themselves and sends 4 MB chunks.

**A rare event showed in the list and as zero on the chart.** In a sampled batch, one event among thousands often gets no point. The chart says zero, the lake lists it. Uniform sampling is fine for totals. If rare events matter, sample per group (per `type` and error state, smallest groups first) or re-read small answers from the lake.

**Analytics Engine keeps 90 days and can't delete.** Data ages out on its own, and you can't honour a deletion request there. Keep personal data and free text out of the blobs. `/stats` refuses windows older than 90 days, so send those to the lake.

**New events are missing from the lake for about a minute.** The sink commits every roll interval, 60 seconds here. Analytics Engine sees the event in seconds, so a chart and a row list disagree for that long.

**R2 SQL returns 404 before the first write.** The sink creates the table with its first file. Until then the Worker returns no rows instead of an error.

## Deploy

Create the bucket, turn on the catalog and save the stream schema:

```sh
npm install
npx wrangler r2 bucket create events-lake
npx wrangler r2 bucket catalog enable events-lake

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

Create the stream, the sink and the pipeline. `CATALOG_TOKEN` needs R2 Data Catalog and R2 Storage write access:

```sh
npx wrangler pipelines streams create events_stream --schema-file schema.json --http-enabled=false
npx wrangler pipelines sinks create events_sink --type r2-data-catalog \
  --bucket events-lake --namespace analytics --table events \
  --catalog-token "$CATALOG_TOKEN" --compression zstd --roll-interval 60
npx wrangler pipelines create events_pipeline \
  --sql "INSERT INTO events_sink SELECT * FROM events_stream"
```

In `wrangler.jsonc`, set `pipelines[0].stream` to the id from `npx wrangler pipelines streams list`, and `ACCOUNT_ID` to your account id. Then the secrets: `AE_API_TOKEN` needs Account Analytics Read, `R2_SQL_TOKEN` needs R2 SQL Read, R2 Data Catalog Read and R2 Storage Read, and `API_TOKEN` is any long random string your app sends.

```sh
npx wrangler secret put API_TOKEN
npx wrangler secret put AE_API_TOKEN
npx wrangler secret put R2_SQL_TOKEN
npx wrangler deploy
```

Send an event and read it back:

```sh
URL=https://cloudflare-pipelines-analytics-engine.<your-subdomain>.workers.dev
curl -X POST "$URL/events" -H "authorization: Bearer $API_TOKEN" \
  -d '[{"type":"signup","path":"/pricing","properties":{"plan":"pro"}}]'
curl "$URL/stats?groupBy=type" -H "authorization: Bearer $API_TOKEN"
curl "$URL/events?type=signup" -H "authorization: Bearer $API_TOKEN"
```
