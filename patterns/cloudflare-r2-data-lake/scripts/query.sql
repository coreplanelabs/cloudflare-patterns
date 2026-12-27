INSTALL iceberg;
LOAD iceberg;
INSTALL httpfs;
LOAD httpfs;

CREATE SECRET lake_secret (
    TYPE ICEBERG,
    TOKEN '<CATALOG_TOKEN>'
);

ATTACH '<WAREHOUSE>' AS lake (
    TYPE ICEBERG,
    ENDPOINT '<CATALOG_URI>'
);

SELECT
    type,
    date_trunc('hour', "timestamp") AS hour,
    count(*) AS events,
    round(avg(durationMs), 1) AS avg_duration_ms
FROM lake.lake.events
WHERE __ingest_ts >= now() - INTERVAL 1 DAY
GROUP BY ALL
ORDER BY hour DESC, events DESC
LIMIT 50;
