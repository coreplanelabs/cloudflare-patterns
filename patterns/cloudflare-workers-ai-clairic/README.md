---
title: "Forecast metrics with Clairic on Cloudflare Workers AI"
description: "Forecast hourly metrics with Clairic on Cloudflare Workers AI from a cron Worker, keep the p10 to p90 band in D1, and flag the hours that land outside it."
services: [worker, cron, d1, ai-gateway, workers-ai]
tags: [forecasting, anomaly-detection, metrics, cron]
authors:
  - name: Boris Tane
    github: boristane
added: 2026-12-26
diagram:
  nodes:
    - { id: cron, kind: cron, label: Every hour at :05 }
    - { id: worker, kind: worker, label: Forecast Worker }
    - { id: db, kind: d1, label: metric-forecasts }
    - { id: gateway, kind: ai-gateway, label: AI Gateway }
    - { id: clairic, kind: workers-ai, label: clairic }
    - { id: client, kind: client, label: Dashboard }
  edges:
    - { from: cron, to: worker, label: scheduled() }
    - { from: worker, to: db, label: "history, band, breaches" }
    - { from: worker, to: gateway, label: env.AI.run() }
    - { from: gateway, to: clairic, label: one metric per call }
    - { from: client, to: worker, label: GET /forecast }
---

## When to use it

Your signups per hour swing from 40 at night to 300 at lunch, so a fixed alert at 50 fires every night and misses a quiet Tuesday lunchtime. You want to know when an hour is unusual for that hour, not when it crosses a line you drew once.

Clairic does that: send it a metric's history as text and it returns, for every future hour, a median and an 80% band from p10 to p90. An actual value outside the band is worth a look. One inside it isn't, however spiky the chart looks.

It is the wrong tool for a hard limit. If the disk is full at 100%, alert at 100%. Use the forecast when "normal" moves with the hour of the day.

## How it works

Something you own posts hourly values to `POST /observations`, behind a bearer token. They land in the `observations` table in D1, one row per metric and hour.

At five past every hour, `scheduled()` runs for each metric:

1. It reads the newest contiguous run of hourly values, up to 1,024.
2. It looks up the forecast made an hour ago and checks the newest value against that hour's band. A value outside it goes into `breaches` and the logs.
3. It calls `env.AI.run("@cf/cloudflare/clairic", ...)` through AI Gateway for the next 24 hours, and replaces the stored forecast.

The request is a text `state` and one `forecast` field:

```ts
{
  model: "clairic",
  state: "Current time: 2026-12-26T10:05Z\nSeries signups, one observation every 3600 seconds, oldest first:\n112, 98, 87, ...\nForecast: the next 24 observations, from 2026-12-26T10:00Z to 2026-12-27T09:00Z.",
  fields: { forecast: { type: "forecast", horizon: 24, interval: "hour", min: 0, max: 3112 } },
}
```

Each of the 24 steps comes back with `p10`, `median` and `p90`. The Worker checks there are exactly 24, that each value is a finite number and that `truncated` is `false`, then stores the three arrays. `GET /forecast?metric=signups` returns them with the last 20 breaches.

Act on the band, not the median. On our own production metrics, Clairic's median was further off than another forecasting model's, but its band held about 82% of real values against an expected 80%. The band is the part you can trust.

## Common pitfalls

**A wide range costs you resolution.** Clairic needs a `min` and a `max`, clips to them and spreads its precision across the range. On synthetic series, bounds 10 spans either side of the history keep the forecast accurate, and 100 spans don't. Set the range from the history with some room to spare, and cap it at limits you know, like 0 for a count.

**Stretching the range for one value gives you nonsense.** If you tell Clairic about a planned change with a target well above the history, and widen the span to include the target, it forecasts spurious drops and negative rates. Extend the range only far enough to cover the extra value, and keep the span from the history.

**Every number in the state goes into the forecast.** Two metrics in one state come back as a single forecast that mixes both. Adding the same hours from previous days sounds like helpful context and makes the forecast worse. Send one metric per call, with one list of numbers, and run the calls in parallel.

**Clairic doesn't know what time it is.** It only knows the date if the state says so. Put the current time and the forecast window in the state. On synthetic test series, that plus known events cuts the typical median error from 13.8% to 12.4%.

**The limits are 1,024 points in and 64 steps out.** Keep the newest 1,024 values and drop the rest. 64 steps of hourly data is a little under three days. Check both before you call, so a bad request fails in your code with a clear error instead of at the model.

## Deploy

The demo loads 72 hours of a daily wave, so the first cron run has a forecast to make. The breach check starts on the run after. `cf d1 list` prints the database's `uuid`. Pass it as `<DATABASE_ID>`.

```sh
npm install
npx cf deploy
npx cf d1 list --name metric-forecasts
npx cf d1 migrations apply <DATABASE_ID>
echo "$INGEST_TOKEN" | npx cf workers secrets update INGEST_TOKEN --worker cloudflare-workers-ai-clairic --type secret_text
node -e 'const h=Math.floor(Date.now()/36e5)*36e5;console.log(JSON.stringify({metric:"signups",points:Array.from({length:72},(_,i)=>({hour:new Date(h-(72-i)*36e5).toISOString(),value:Math.round(150+100*Math.sin(i*Math.PI/12))}))}))' > points.json
curl -X POST https://cloudflare-workers-ai-clairic.<your-subdomain>.workers.dev/observations \
  -H "authorization: Bearer $INGEST_TOKEN" -H 'content-type: application/json' -d @points.json
curl "https://cloudflare-workers-ai-clairic.<your-subdomain>.workers.dev/forecast?metric=signups"
```
