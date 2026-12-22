# Upwind deployment reports

This fork adds `upwind report`. Run it in a trusted Next.js project. It reads the migration plan
without applying it. When a Cloudflare build is present, it also runs a local inspection of
`/` or each requested path. This runs the project's code. It does not deploy anything.

```sh
upwind report > report.html
upwind report --path / --path /pricing --format json > before.json

# After rebuilding the same project
upwind report --path / --path /pricing --compare before.json --format json > after.json
upwind report --input after.json > report.html
upwind report --input after.json --format markdown > report.md
```

Open the standalone HTML file offline. Filter by result, area or text and open Evidence to
see why an observation was recorded. Comparison pairs the subject and check within an area.
An anonymous request and a browser navigation are distinct. A Next.js cache HIT does not prove
the edge served a static page. No baseline means no comparison. Changes require interpretation
and do not predict production traffic or cost.

## Reuse measurements

To include checks or inspect with custom environment files, collect the results separately.

```sh
upwind inspect /pricing --json > pricing.json
upwind migrate --dry-run --json > migration.json
upwind preview --check --json > preview.json
upwind report --input pricing.json --input migration.json --input preview.json > report.html
```

Use repeated `--input` for distinct observations from the same build, or a single saved
report. Rendering saved results runs no project code. JSON snapshots record the time the
report was assembled and the current Git revision for a local project. Use `--commit <sha>`
to identify a measured revision explicitly. A checkout revision alone cannot prove when an
existing build was produced. Keep original inputs and logs private. Reports omit migration
diffs, raw response headers and redirect targets, but may include paths, project names and
manual migration instructions. Review them before sharing.

The command writes the report to stdout. It exits with 1 on invalid input or failed
observations, including a failed source command. Review items, changes and unknowns are
visible without failing the run.

## Leave space for Cloudflare Workers

For a Cloudflare build, run `upwind report --sizes --cf-reserve 4`. Each Function gets
a separate reading against the 64 MiB uncompressed Worker limit. The reserve is a whole
number of MiB from 0 to 64. Exactly 4 MiB left passes this example. Below 4 MiB is a
review item, and exceeding the Worker limit fails the report. The check uses exact bytes,
even when the displayed value is rounded. Modules are included in their Function.

Use `--input saved.json --cf-reserve 4` to assess a saved size report without rebuilding.
Node containers identified in the build keep their sizes but skip the Worker limit.
Older reports lack this information. Regenerate them before checking a mixed build.
Omit the option on other hosts. A saved report retains its readings when reopened.
