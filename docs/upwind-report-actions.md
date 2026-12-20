# Pull request reports on sotayamashita/upwind

Open **Upwind report** in the pull request checks. The run summary compares the
base commit with GitHub’s test merge of the pull request into that base. Download the `upwind-report-<attempt>`
artifact within 14 days to open `report.html` offline, share `report.md`, or
compare `base.json` and `report.json` programmatically.

Each checkout packs its own Upwind packages and builds its own copy of
`fixtures/next-minimal` using the same fixture setup as the deploy tests. Changes
to the fixture itself can therefore affect the results.

- `migrate --dry-run` lists suggested edits and manual steps. Local package
  archives can prompt a manual review on both commits.
- `inspect /` compares how the local build serves an anonymous request and a
  browser navigation.
- `preview --check` tests the build and requests `/`, `/hello`, `/blog/first`
  and `/api/ping`.

The test merge’s CLI renders both sets of results. A failure confined to the
baseline stays in the comparison. A failed check on the test merge fails the job, and
the workflow uploads any reports it could generate. A setup or build error may
leave no report. The workflow uses local previews and never deploys the app.

## Optional pull request link

Set the repository Actions variable `UPWIND_REPORT_COMMENT` to `true` to keep
one comment linking to the latest run on same-repository pull requests.
Comments are off by default and skipped for Dependabot and external forks.
Only the comment job can write to pull requests. It does not check out code
or read artifacts from the build.
