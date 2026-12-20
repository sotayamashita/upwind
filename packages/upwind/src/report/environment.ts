import { readDeploySettings, type DeploySettings } from '../deploy/config.ts';
import { reservedNames, secretSources } from '../deploy/env.ts';
import { wranglerEnvironment, type WranglerItem } from '../migrate/wrangler.ts';
import type { Row } from './model.ts';

const DIFFERENT_KIND = 'Different kind';
const kinds = new Map([
  ['d1_database', 'd1'],
  ['durable_object', 'durable-object'],
  ['kv_namespace', 'kv'],
  ['r2_bucket', 'r2'],
  ['secrets_store_secret', 'secrets-store-secret'],
]);

function compare(
  item: WranglerItem,
  settings: DeploySettings,
  sources: ReadonlyMap<string, string>,
): string {
  if (item.name === undefined || item.readiness === 'unsupported') return 'Unverified';
  const binding = settings.bindings.find((candidate) => candidate.name === item.name);
  const storage = settings.storage.find((candidate) => candidate.name === item.name);
  if (binding === undefined && storage === undefined)
    return sources.has(item.name) ? DIFFERENT_KIND : 'Missing';
  if ((binding?.type ?? storage?.kind) !== (kinds.get(item.kind) ?? item.kind))
    return DIFFERENT_KIND;
  if (binding === undefined || item.binding === undefined) return 'Unverified';
  if (Object.values(item.binding).includes('')) return 'Unverified';
  // An optional field written as `undefined` (`entrypoint`) is the same binding as one without it.
  const fields = Object.entries(binding).filter(
    ([key, value]) => key !== 'name' && value !== undefined,
  );
  const source = item.binding;
  return fields.length === Object.keys(source).length &&
    fields.every(([key, value]) => source[key] === value)
    ? 'Matches'
    : 'Different target';
}

const FAILED = new Set([DIFFERENT_KIND, 'Different target', 'Invalid', 'Missing']);

function row(name: string, check: string, value: string, detail: string): Row {
  let state: Row['state'] = 'ok';
  if (FAILED.has(value)) state = 'failed';
  else if (value === 'Unverified') state = 'unknown';
  return { area: 'Environment', name, check, value, state, detail };
}

export async function environmentRows(
  projectDir: string,
  environment: string,
  envFiles: readonly string[],
): Promise<Row[]> {
  const items = await wranglerEnvironment(projectDir, environment);
  let settings: DeploySettings;
  let sources: Map<string, string>;
  const write = process.stdout.write.bind(process.stdout);
  try {
    // Project config can log while it loads. Keep stdout for the report alone.
    process.stdout.write = process.stderr.write.bind(process.stderr);
    settings = await readDeploySettings(projectDir);
    sources = await secretSources({
      files: envFiles,
      names: settings.secrets,
      env: process.env,
      reserved: reservedNames([...settings.storage, ...settings.bindings]),
    });
  } catch {
    throw new Error(
      'Cannot read deploy settings or secrets. Check the project adapter, configuration and --env-file arguments.',
    );
  } finally {
    process.stdout.write = write;
  }
  const rows: Row[] = [];
  for (const item of items) {
    const name = item.name ?? item.at;
    if (item.kind === 'var') {
      if (!sources.has(name)) sources.set(name, compare(item, settings, sources));
      continue;
    }
    rows.push(
      row(
        name,
        `${environment} · ${item.kind}`,
        compare(item, settings, sources),
        `Wrangler ${item.at} compared with the local deploy configuration`,
      ),
    );
  }
  for (const [name, value] of sources) {
    rows.push(
      row(
        name,
        `${environment} · secret`,
        value,
        'Secret source in deploy order. Values are never included.',
      ),
    );
  }
  if (rows.length === 0)
    rows.push(row(environment, 'Bindings', 'Unverified', 'No bindings or secrets to compare'));
  return rows;
}
