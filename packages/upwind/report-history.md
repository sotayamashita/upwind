# Compare saved reports over time

Save one report per build of the same app. Ask the same paths each time so the sample stays comparable.

```sh
upwind report --path /pricing --format json > first.json
# After the next build
upwind report --path /pricing --format json > second.json
# After a third build
upwind report --path /pricing \
  --history first.json --history second.json \
  --format json > latest.json
upwind report --input latest.json --format html > history.html
upwind report --input latest.json --format markdown > history.md
```

Each `--history` names one earlier JSON report. Supply all the snapshots to compare, in any
order. Upwind sorts by capture time in UTC, rejects duplicate times and future samples, and
reads only each snapshot's own observations. A saved JSON report keeps its rendered series
for offline use. With `--compare`, the current report's Before column still uses the named
baseline. History compares consecutive captures independently.

- **To Function** counts `passthrough` responses among known delivery decisions. A browser
  navigation and an anonymous request to the same path count as separate observations.
- **Next.js hits** counts `HIT` among `HIT`, `MISS`, `STALE` and `REVALIDATED` cache answers.
  This measures the sample of local requests. It cannot predict a production hit rate or cost.
- **Function bytes** sums measured Function sizes once each when size data is present.
  The longest bar marks the largest measured total. A dash means no measurement.
- **Failed checks** counts failed observations in each capture.

A **Review** label highlights a stored response switching to passthrough, a lost cache hit,
growth in a Function or a newly failed check. Rows match by area, subject and check. Missing
observations break the comparison for that row. A review label alone does not fail the run.
