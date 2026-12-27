import datetime as dt
import os
import sys

from pyiceberg.catalog.rest import RestCatalog
from pyiceberg.expressions import LessThan

KEEP_DAYS = int(os.environ.get("KEEP_DAYS", "30"))

catalog = RestCatalog(
    name="lake",
    uri=os.environ["CATALOG_URI"],
    warehouse=os.environ["WAREHOUSE"],
    token=os.environ["CATALOG_TOKEN"],
)
table = catalog.load_table(tuple(os.environ.get("LAKE_TABLE", "lake.events").split(".")))

today = dt.datetime.now(dt.timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
cutoff = today - dt.timedelta(days=KEEP_DAYS)
cutoff_micros = (cutoff - dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc)) // dt.timedelta(microseconds=1)

try:
    table.delete(LessThan("__ingest_ts", cutoff_micros))
except Exception as error:
    print(f"expiry before {cutoff.date()} did not commit, run it again: {type(error).__name__}: {error}", file=sys.stderr)
    sys.exit(1)

print(f"deleted rows ingested before {cutoff.date()}")
