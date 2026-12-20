import { readDeploySettings, type DeploySettings } from '../deploy/config.ts';
import { reservedNames, secretSources } from '../deploy/env.ts';
import { wranglerEnvironment, type WranglerItem } from '../migrate/wrangler.ts';
import type { Row } from './model.ts';

const kinds = new Map([
  ['d1_database', 'd1'],
  ['durable_object', 'durable-object'],
  ['kv_namespace', 'kv'],
  ['r2_bucket', 'r2'],
  ['secrets_store_secret', 'secrets-store-secret'],
]);

function compare(item: WranglerItem, settings: DeploySettings): string {
  if (item.name === undefined || item.readiness === 'unsupported') return 'Unverified';
  const binding = settings.bindings.find((candidate) => candidate.name === item.name);
  const storage = settings.storage.find((candidate) => candidate.name === item.name);
  if (binding === undefined && storage === undefined) return 'Missing';
  if ((binding?.type ?? storage?.kind) !== (kinds.get(item.kind) ?? item.kind))
    return 'Different kind';
  if (binding === undefined || item.binding === undefined) return 'Unverified';
  if (Object.values(item.binding).includes('')) return 'Unverified';
  const fields = Object.entries(binding).filter(([key]) => key !== 'name');
  const source = item.binding;
  return fields.length === Object.keys(source).length &&
    fields.every(([key, value]) => source[key] === value)
    ? 'Matches'
    : 'Different target';
}

function state(value: string): Row['state'] {
  if (
    value === 'Missing' ||
    value === 'Different target' ||
    value === 'Different kind' ||
    value === 'Invalid'
  )
    return 'failed';
  if (value === 'Unverified') return 'unknown';
  return 'ok';
}

export async function environmentRows(
  projectDir: string,
  environment: string,
  envFiles: readonly string[],
): Promise<Row[]> {
  const items = await wranglerEnvironment(projectDir, environment);
  let settings: DeploySettings;
  let sources: Map<string, string>;
  try {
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
  }
  const rows: Row[] = [];
  for (const item of items) {
    const name = item.name ?? item.at;
    if (item.kind === 'var') {
      if (!sources.has(name)) sources.set(name, 'Missing');
      continue;
    }
    const value = compare(item, settings);
    rows.push({
      area: 'Environment',
      name,
      check: `${environment} · ${item.kind}`,
      value,
      state: state(value),
      detail: `Wrangler ${item.at} compared with the local deploy configuration`,
    });
  }
  for (const [name, value] of sources) {
    rows.push({
      area: 'Environment',
      name,
      check: `${environment} · secret`,
      value,
      state: state(value),
      detail: 'Secret source in deploy order. Values are never included.',
    });
  }
  if (rows.length === 0)
    rows.push({
      area: 'Environment',
      name: environment,
      check: 'Bindings',
      value: 'Unverified',
      state: 'unknown',
      detail: 'No bindings or secrets to compare',
    });
  return rows;
}
