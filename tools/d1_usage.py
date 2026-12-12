#!/usr/bin/env python3
"""D1 usage of the cc database, from Cloudflare's GraphQL analytics. Stdlib only.
    python3 cc/tools/d1_usage.py            rows read and written per day (UTC, last 7 days), and the queries that read the most
    python3 cc/tools/d1_usage.py 6          the same, queries over the last 6 hours (default 24)
The free plan allows 5 million rows read and 100,000 rows written a day. A query near the top of the list with far more rows
read than runs is missing its index. Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in for-fun/.env (analytics read).
"""
import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

CC = Path(__file__).resolve().parent.parent
for line in (CC.parent / ".env").read_text(encoding="utf-8").splitlines():
    if "=" in line and not line.lstrip().startswith("#"):
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip("\"'"))
TOKEN, ACCOUNT = os.environ["CLOUDFLARE_API_TOKEN"], os.environ["CLOUDFLARE_ACCOUNT_ID"]
DB = json.loads((CC / "db" / "d1.json").read_text())["database_id"]


def gql(query, variables):
    req = urllib.request.Request("https://api.cloudflare.com/client/v4/graphql",
                                 data=json.dumps({"query": query, "variables": variables}).encode(),
                                 headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    try:
        r = json.loads(urllib.request.urlopen(req, timeout=60).read())
    except urllib.error.HTTPError as e:
        sys.exit(f"HTTP {e.code}: {e.read().decode()[:500]}")
    if r.get("errors"):
        sys.exit(json.dumps(r["errors"])[:800])
    return r["data"]["viewer"]["accounts"][0]


def main():
    hours = float(sys.argv[1]) if len(sys.argv) > 1 else 24
    now = dt.datetime.now(dt.timezone.utc)
    days = gql("""query($a:String!,$db:String!,$s:Date!,$e:Date!){viewer{accounts(filter:{accountTag:$a}){
      d1AnalyticsAdaptiveGroups(limit:10, filter:{databaseId:$db, date_geq:$s, date_leq:$e}, orderBy:[date_ASC]){
        dimensions{date} sum{rowsRead rowsWritten readQueries writeQueries}}}}}""",
               {"a": ACCOUNT, "db": DB, "s": (now - dt.timedelta(days=6)).date().isoformat(), "e": now.date().isoformat()})
    print("Day (UTC)     rows read   rows written   (free: 5,000,000 / 100,000)")
    for d in days["d1AnalyticsAdaptiveGroups"]:
        s = d["sum"]
        print(f"{d['dimensions']['date']}  {s['rowsRead']:>11,}  {s['rowsWritten']:>12,}")
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    qs = gql("""query($a:String!,$db:String!,$s:Time!,$e:Time!){viewer{accounts(filter:{accountTag:$a}){
      d1QueriesAdaptiveGroups(limit:12, filter:{databaseId:$db, datetime_geq:$s, datetime_leq:$e}, orderBy:[sum_rowsRead_DESC]){
        dimensions{query} sum{rowsRead rowsWritten} count}}}}""",
             {"a": ACCOUNT, "db": DB, "s": (now - dt.timedelta(hours=hours)).strftime(fmt), "e": now.strftime(fmt)})
    print(f"\nQueries by rows read, last {hours:g} hours:")
    print("  rows read     runs   per run  query")
    for q in qs["d1QueriesAdaptiveGroups"]:
        n, rr = q["count"], q["sum"]["rowsRead"]
        text = " ".join(q["dimensions"]["query"].split())[:95]
        print(f"{rr:>11,} {n:>8,} {rr / max(n, 1):>9.1f}  {text}")


if __name__ == "__main__":
    main()
