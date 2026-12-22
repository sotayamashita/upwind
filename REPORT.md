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

## Require static delivery in CI

Use `upwind report --require-static /pricing` to inspect the route and require a stored
page or file for browser navigation. Add `--require-static anonymous:/pricing` to check
an anonymous GET too. Repeat the option for each path you want to protect.

`upwind report --input after.json --require-static /pricing` checks the saved observation
without running your app. Missing or unknown evidence, a partial shell or a request
passed to a Function fails the requirement (exit 1). The report keeps the original
delivery observations alongside the verdict. An App Router shell passes only when the
edge confirms it returned the complete document without a resume (`cont=none`).
Middleware can still run. A Next.js cache hit alone cannot satisfy the requirement.
Without an explicit requirement a delivery change alone still exits 0.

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
