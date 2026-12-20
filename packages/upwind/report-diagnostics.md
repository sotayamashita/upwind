# Check environment settings

## Moving a Wrangler environment

```sh
upwind report --environment staging \
  --env-file .env.shared --env-file .env.staging > staging.html
```

Use `default` for top-level Wrangler settings, or the name of a section under `env`. If the configuration also declares `env.default`, the command rejects the ambiguous name. Select the Upwind project you plan to deploy. The command reads the project's deploy configuration, which may run code in `upwind.config.ts`. It checks the named Wrangler environment against that one local project. It does not select a Cloudflare environment, inspect an account or change bindings.

- A match means that the local declarations agree. It cannot establish that a resource exists or that a token can reach it.
- A missing binding, different kind or different target needs attention before deploying. Compare the corresponding entries in the two local configurations. The report omits resource IDs and secret values.
- An unverified target needs manual checking. For example, Upwind creates its own KV storage, so the same name cannot establish that Wrangler's data is present.
- For a variable in `deploy.secrets`, a process value wins over files. Otherwise the last file that sets it wins. `File 2` means the second `--env-file` on the command line. Wrangler variable values are never compared. Check that the source belongs to the intended environment before deploying.

Reports include module and binding names. Review them before sharing.
