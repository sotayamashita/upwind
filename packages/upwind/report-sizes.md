# Compare build sizes

Run `upwind build` in a trusted project, then save a report outside the build directory. This check reads `.arkor/dependencies.json` locally. It needs no Cloudflare token.

```sh
upwind report --sizes --format json > before.json
# Change the app, then build again.
upwind build
upwind report --sizes --compare before.json --format json > after.json
upwind report --input after.json > sizes.html
```

The first row in HTML and Markdown shows total uncompressed Function bytes. Each Function already includes its modules. If a Function grew, look for the modules with the largest increases. Both views show up to ten modules, with growth first. Without a size baseline, they show the ten largest modules.

The JSON report keeps every measured Function and module in `rows`. If both reports include sizes, `deltaBytes` gives the signed difference. New entries contribute their full size and have no `before` value. Check `removedSizes` for entries that disappeared. If either report lacks size measurements, the comparison omits both fields.

Module names match only within the same Function. A rename appears as a removal and an addition. A bundled module can include several npm packages, so its size alone cannot identify which package grew.
