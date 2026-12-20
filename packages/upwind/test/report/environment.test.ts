import { spawnSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ownVersion } from '../../src/manifest.ts';
import { environmentRows } from '../../src/report/environment.ts';
import { snapshotOf } from '../../src/report/model.ts';
import { projectWith } from '../deploy/project.ts';

const primary = 'a'.repeat(32);
const backup = 'b'.repeat(32);
const deploy = {
  bindings: {
    DB: { type: 'hyperdrive', id: primary },
    SERVICE: { type: 'service', service: 'service-a' },
    IMAGES: { type: 'images' },
  },
  storage: { STORE: 'kv' },
  secrets: ['SESSION', 'MISSING'],
};
async function fixture() {
  const dir = projectWith({ adapterVersion: await ownVersion(), config: { deploy } });
  writeFileSync(
    path.join(dir, 'wrangler.jsonc'),
    JSON.stringify({
      hyperdrive: [{ binding: 'DB', id: primary }],
      secrets: { required: ['TOP_LEVEL_ONLY'] },
      env: {
        staging: {
          hyperdrive: [
            { binding: 'DB', id: backup },
            { binding: 'OTHER', id: primary },
            { binding: 'IMAGES', id: backup },
          ],
          services: [{ binding: 'SERVICE', service: 'service-a' }],
          kv_namespaces: [{ binding: 'STORE', id: primary }],
          vars: { SESSION: 'private' },
          secrets: { required: ['TOKEN', 'STAGING_ONLY'] },
        },
      },
    }),
  );
  return dir;
}

function report(...args: string[]) {
  return spawnSync(
    process.execPath,
    ['--', path.join(import.meta.dirname, '../../src/cli.ts'), 'report', ...args],
    {
      encoding: 'utf8',
      env: { ...process.env, UPWIND_TELEMETRY_DISABLED: '1', SESSION: 'private-process' },
    },
  );
}

describe('report environment', () => {
  it('reports the selected targets and secret sources through the CLI', async () => {
    const dir = await fixture();
    const first = path.join(dir, '.env.first');
    const second = path.join(dir, '.env.second');
    writeFileSync(first, 'SESSION=private-first\nTOKEN=private-first\nFIRST=private-first');
    writeFileSync(second, 'TOKEN=private-second');
    const result = report(
      dir,
      '--format',
      'json',
      '--environment',
      'staging',
      '--env-file',
      first,
      '--env-file',
      second,
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toBe('');
    expect(snapshotOf(JSON.parse(result.stdout)).rows).toStrictEqual(
      expect.arrayContaining([
        expect.objectContaining({
          area: 'Environment',
          name: 'DB',
          value: 'Different target',
          state: 'failed',
        }),
        expect.objectContaining({ name: 'SESSION', value: 'Process' }),
        expect.objectContaining({ name: 'TOKEN', value: 'File 2' }),
        expect.objectContaining({ name: 'STAGING_ONLY', value: 'Missing', state: 'failed' }),
        expect.objectContaining({ name: 'FIRST', value: 'File 1' }),
      ]),
    );

    for (const hidden of [
      'TOP_LEVEL_ONLY',
      primary,
      backup,
      dir,
      'private-process',
      'private-first',
      'private-second',
      '.env.first',
      '.env.second',
    ])
      expect(result.stdout).not.toContain(hidden);
  });

  it('keeps the report readable when config logs and multiple inspections fail early', async () => {
    const dir = await fixture();
    appendFileSync(
      path.join(dir, 'node_modules/@stayingupwind/adapter/index.js'),
      '\nconsole.log("Loading project settings");\n',
    );
    const result = report(
      dir,
      '--format=json',
      '--environment=default',
      '--path=/',
      '--path=/pricing',
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Loading project settings');
    expect(snapshotOf(JSON.parse(result.stdout)).rows).toStrictEqual(
      expect.arrayContaining([
        expect.objectContaining({ area: 'Run', name: '/', state: 'failed' }),
        expect.objectContaining({ area: 'Run', name: '/pricing', state: 'failed' }),
        expect.objectContaining({ name: 'TOP_LEVEL_ONLY', value: 'Missing' }),
      ]),
    );
  });

  it.each([
    [['--env-file', 'missing.env'], '--env-file requires --environment'],
    [['--input', 'missing.json', '--environment', 'staging'], 'Use --environment without --input'],
    [['--environment='], 'Expected a Wrangler environment name'],
  ] as const)('rejects invalid options before reading files (%j)', (args, message) => {
    const result = report(...args);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(result.stdout).toBe('');
  });

  it('compares just the selected environment and reports secret sources without exposing values', async () => {
    const dir = await fixture();
    const files = ['first', 'last'].map((suffix) => {
      const file = path.join(dir, suffix);
      writeFileSync(file, `SESSION=private\nTOKEN=private${suffix}`);
      return file;
    });
    vi.stubEnv('SESSION', 'private-process');
    vi.stubEnv('MISSING', undefined);
    try {
      const rows = await environmentRows(dir, 'staging', files);

      expect(Object.fromEntries(rows.map(({ name, value }) => [name, value]))).toMatchObject({
        DB: 'Different target',
        SERVICE: 'Matches',
        IMAGES: 'Different kind',
        OTHER: 'Missing',
        STORE: 'Unverified',
        SESSION: 'Process',
        TOKEN: 'File 2',
        MISSING: 'Missing',
      });

      for (const privateText of [primary, backup, dir, 'private', 'service-a'])
        expect(JSON.stringify(rows)).not.toContain(privateText);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('compares top-level bindings explicitly and refuses unknown environments', async () => {
    const dir = await fixture();

    await expect(environmentRows(dir, 'default', [])).resolves.toContainEqual(
      expect.objectContaining({ name: 'DB', value: 'Matches' }),
    );
    await expect(environmentRows(dir, 'production', [])).rejects.toThrow(/environment/u);
  });

  it('distinguishes a secret and a resource with the same name from a missing binding', async () => {
    const dir = await fixture();
    writeFileSync(
      path.join(dir, 'wrangler.json'),
      JSON.stringify({ vars: { DB: 'private' }, images: { binding: 'SESSION' } }),
    );
    const rows = await environmentRows(dir, 'default', []);

    expect(rows).toStrictEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'DB', value: 'Different kind', state: 'failed' }),
        expect.objectContaining({ name: 'SESSION', value: 'Different kind', state: 'failed' }),
      ]),
    );
  });

  it('checks each identifier without reporting targets or presuming equality for unsupported settings', async () => {
    const bindings = {
      STORE: { type: 'secrets-store-secret', storeId: primary, secretName: 'top-secret' },
      PREVIEW: { type: 'service', service: 'service-a', entrypoint: 'Api' },
      IMAGE: { type: 'images' },
      VENDOR: { type: 'hyperdrive', id: primary },
    };
    const dir = projectWith({
      adapterVersion: await ownVersion(),
      config: { deploy: { bindings } },
    });
    writeFileSync(
      path.join(dir, 'wrangler.json'),
      JSON.stringify({
        secrets_store_secrets: [{ binding: 'STORE', store_id: backup, secret_name: 'top-secret' }],
        durable_objects: {
          bindings: [{ name: 'COUNTER', class_name: 'Counter' }],
        },
        services: [{ binding: 'PREVIEW', service: 'service-a' }],
        images: { binding: 'IMAGE' },
        hyperdrive: [{ binding: 'VENDOR' }],
      }),
    );
    const rows = await environmentRows(dir, 'default', []);

    expect(Object.fromEntries(rows.map(({ name, value }) => [name, value]))).toStrictEqual({
      STORE: 'Different target',
      COUNTER: 'Unverified',
      PREVIEW: 'Different target',
      IMAGE: 'Matches',
      VENDOR: 'Unverified',
    });
    expect(JSON.stringify(rows)).not.toContain('top-secret');
  });

  it('identifies the section that supplied the binding', async () => {
    const rows = await environmentRows(await fixture(), 'staging', []);

    expect(rows.find((item) => item.name === 'DB')?.detail).toContain('env.staging.hyperdrive[0]');
  });

  it('refuses to silently select the root for an environment also called default', async () => {
    const dir = await fixture();
    writeFileSync(path.join(dir, 'wrangler.jsonc'), JSON.stringify({ env: { default: {} } }));

    await expect(environmentRows(dir, 'default', [])).rejects.toThrow(/env\.default/u);
  });

  it('does not confirm a service when its remote environment is unspecified in Upwind', async () => {
    const dir = await fixture();
    writeFileSync(
      path.join(dir, 'wrangler.jsonc'),
      JSON.stringify({
        services: [{ binding: 'SERVICE', service: 'service-a', environment: 'staging' }],
      }),
    );
    const rows = await environmentRows(dir, 'default', []);

    expect(rows.find((item) => item.name === 'SERVICE')?.value).toBe('Unverified');
  });

  it('does not print invalid environment files or their paths', async () => {
    const dir = await fixture();
    const file = path.join(dir, 'private.env');
    writeFileSync(file, '__proto__=private-value');

    await expect(environmentRows(dir, 'default', [file])).rejects.toThrow(
      /^Cannot read deploy settings or secrets\. Check the project adapter, configuration and --env-file arguments\.$/u,
    );
  });
});
