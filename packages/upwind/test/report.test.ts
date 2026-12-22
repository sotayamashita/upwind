import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { snapshotOf } from '../src/report/model.ts';
import { sizeRows } from '../src/report/sizes.ts';
import { bundleOf, deployableFunction, projectDir, writeBundle } from './deploy/bundle.ts';

function run(...args: string[]) {
  return spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, '../src/cli.ts'), 'report', ...args],
    { encoding: 'utf8', env: { ...process.env, UPWIND_TELEMETRY_DISABLED: '1' } },
  );
}

function save(data: unknown) {
  const file = path.join(projectDir(), 'data.json');
  writeFileSync(file, JSON.stringify(data));
  return file;
}
function inspection(decision: string) {
  return save({
    command: 'inspect',
    ok: true,
    path: '/pricing',
    deploymentId: 'build-a',
    answers: [
      {
        request: 'anonymous GET',
        status: 200,
        nextCache: 'HIT',
        edge: { decision, reason: 'route-not-proved' },
        location: 'private-token',
      },
    ],
  });
}

function measuredReport(values: Record<string, number>) {
  const rows = Object.entries(values).map(([name, bytes]) => {
    return {
      area: 'Size',
      name,
      check: 'Function',
      value: String(bytes),
      state: 'ok',
      detail: 'bytes',
    };
  });
  return save({
    command: 'report',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    commit: null,
    rows,
  });
}

describe('cloudflare Worker headroom', () => {
  const mib = 1024 * 1024;

  it('warns per Function even when the total shrinks, excluding removed Functions', () => {
    const baseline = measuredReport({ app: 60 * mib, old: 10 * mib });
    const current = measuredReport({ app: 61 * mib, small: mib });
    const result = run(
      '--input',
      current,
      '--compare',
      baseline,
      '--cf-reserve',
      '4',
      '--format',
      'json',
    );

    expect(result.status).toBe(0);

    const report = snapshotOf(JSON.parse(result.stdout));

    expect(report.rows.filter((r) => r.area === 'Cloudflare')).toMatchObject([
      { name: 'app', value: '3 MiB left', state: 'review' },
      { name: 'small', value: '63 MiB left', state: 'ok' },
    ]);

    const saved = save(report);
    for (const format of ['html', 'markdown'])
      expect(run('--input', saved, '--format', format).stdout).toContain('3 MiB left');

    expect(run('--input', current).stdout).not.toContain('MiB left');
  });

  it('uses exact bytes at the reserve and Worker limits', () => {
    const file = measuredReport({
      exact: 60 * mib,
      near: 60 * mib + 1,
      full: 64 * mib,
      over: 64 * mib + 1,
    });
    const result = run('--input', file, '--cf-reserve', '4', '--format', 'json');

    expect(result.status).toBe(1);

    const rows = snapshotOf(JSON.parse(result.stdout)).rows.filter(
      (row) => row.area === 'Cloudflare',
    );

    expect(rows.map((r) => r.state)).toStrictEqual(['ok', 'review', 'review', 'failed']);
    expect(rows[3]?.value).toBe('1 byte over');
    expect(rows[1]?.value).toBe('3.99 MiB left');
  });

  it('compares headroom with the reading in a saved baseline', () => {
    const json = ['--cf-reserve', '4', '--format', 'json'];
    const before = run('--input', measuredReport({ app: 10 * mib }), ...json);
    const baseline = save(JSON.parse(before.stdout));
    const current = measuredReport({ app: 20 * mib });
    const after = run('--input', current, '--compare', baseline, ...json);

    expect(
      snapshotOf(JSON.parse(after.stdout)).rows.filter((row) => row.area === 'Cloudflare'),
    ).toMatchObject([{ before: '54 MiB left', value: '44 MiB left', state: 'changed' }]);

    const again = run('--input', save(JSON.parse(after.stdout)), ...json);

    expect(snapshotOf(JSON.parse(again.stdout)).rows).toStrictEqual(
      snapshotOf(JSON.parse(after.stdout)).rows,
    );
  });

  it('counts a new headroom failure in a saved history', () => {
    const rows = [
      {
        area: 'Size',
        name: 'app',
        check: 'Function',
        value: String(65 * mib),
        state: 'ok',
        detail: 'bytes',
      },
    ];
    const report = { command: 'report', version: 1, commit: null, rows };
    const first = save({ ...report, createdAt: '2026-01-01T00:00:00.000Z' });
    const second = save({ ...report, createdAt: '2026-01-02T00:00:00.000Z' });
    const saved = run('--input', second, '--history', first, '--format', 'json');
    const result = run(
      '--input',
      save(JSON.parse(saved.stdout)),
      '--cf-reserve',
      '4',
      '--format',
      'json',
    );

    expect(result.status).toBe(1);
    expect(
      snapshotOf(JSON.parse(result.stdout)).history?.map((point) => point.failures),
    ).toStrictEqual([0, 1]);
  });

  it('keeps container sizes without applying the Worker limit when replayed', async () => {
    const dir = projectDir();
    const worker = deployableFunction(dir);
    writeBundle(
      dir,
      bundleOf(worker, {
        v: 11,
        routerReferences: 'one-pass',
        functions: {
          app: {
            runtime: 'node-container',
            entrypoint: 'upwind/server.mjs',
            artifact: { sha256: 'a'.repeat(64), byteLength: 2048, contentType: 'application/gzip' },
            abi: {
              nodeVersion: '24.22.1',
              nodeAbi: '137',
              platform: 'linux',
              arch: 'x64',
              libc: 'glibc',
            },
          },
          middleware: worker,
        },
      }),
    );
    writeFileSync(
      path.join(dir, '.arkor/dependencies.json'),
      JSON.stringify({
        app: { size: { bytes: 100 * mib }, modules: [] },
        middleware: { size: { bytes: 61 * mib }, modules: [] },
      }),
    );
    const rows = await sizeRows(dir);
    const file = save({
      command: 'report',
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      commit: null,
      rows,
    });
    const result = run('--input', file, '--cf-reserve', '4', '--format', 'json');

    expect(result.status).toBe(0);

    const saved = snapshotOf(JSON.parse(result.stdout)).rows;

    expect(saved).toContainEqual(
      expect.objectContaining({ area: 'Size', name: 'app', value: String(100 * mib) }),
    );
    expect(saved.filter((row) => row.area === 'Cloudflare')).toMatchObject([
      { name: 'middleware', state: 'review' },
    ]);
  });

  it('accepts a local --sizes measurement and ignores modules', () => {
    const dir = projectDir();
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ dependencies: { next: '16.5.0' } }),
    );
    writeFileSync(
      path.join(dir, '.arkor/dependencies.json'),
      JSON.stringify({ app: { size: { bytes: mib }, modules: [{ name: 'a', bytes: mib }] } }),
    );
    const result = run(dir, '--sizes', '--cf-reserve', '0', '--format', 'json');

    expect(result.status).toBe(0);
    expect(
      snapshotOf(JSON.parse(result.stdout)).rows.filter((row) => row.area === 'Cloudflare'),
    ).toMatchObject([{ name: 'app', value: '63 MiB left' }]);
  });

  it('refuses invalid reserves and missing size evidence', () => {
    for (const value of ['-1', '65', '1.5', '1e1', '']) {
      expect(run('--input', measuredReport({ app: 1 }), '--cf-reserve', value).status).toBe(1);
    }

    expect(run('--input', inspection('static-page'), '--cf-reserve', '4').status).toBe(1);
    // An invalid reserve is refused before any input is read.
    expect(run('--input', 'missing.json', '--cf-reserve', '65').stderr).toContain('--cf-reserve');
    expect(run('--compare', 'missing.json', '--cf-reserve', '4').stderr).toContain('--sizes');
  });
});

function sizeComparison() {
  const dir = projectDir();
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ dependencies: { next: '16.5.0' } }),
  );
  const dependencies = path.join(dir, '.arkor/dependencies.json');
  writeFileSync(
    dependencies,
    JSON.stringify({
      app: {
        size: { bytes: 70 },
        modules: [
          { name: 'removed.js', bytes: 50 },
          { name: 'shared.js', bytes: 20 },
        ],
      },
      retired: { size: { bytes: 10 }, modules: [] },
    }),
  );
  const before = run(dir, '--sizes', '--format', 'json');

  const tiny = Array.from({ length: 100 }, (_, i) => ({ name: `tiny-${i}.js`, bytes: 1 }));
  writeFileSync(
    dependencies,
    JSON.stringify({
      app: {
        size: { bytes: 180 },
        modules: [...tiny, { name: 'shared.js', bytes: 65 }, { name: 'added.js', bytes: 15 }],
      },
      worker: { size: { bytes: 12 }, modules: [{ name: 'shared.js', bytes: 12 }] },
    }),
  );
  const after = run(
    dir,
    '--sizes',
    '--format',
    'json',
    '--compare',
    save(JSON.parse(before.stdout)),
  );

  expect(after.status).toBe(0);

  const report = snapshotOf(JSON.parse(after.stdout));

  return { report, tiny };
}

function snapshot(decision: string, ...args: string[]): unknown {
  return JSON.parse(run('--format', 'json', '--input', inspection(decision), ...args).stdout);
}

describe('upwind report', () => {
  it('compares matching requests and keeps cache evidence apart from the delivery verdict', () => {
    const before = run('--format', 'json', '--input', inspection('static-page'));

    expect(before.status).toBe(0);

    const result = run(
      '--input',
      inspection('passthrough'),
      '--format',
      'json',
      '--compare',
      save(JSON.parse(before.stdout)),
    );

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      rows: [
        {
          name: '/pricing',
          before: 'static-page',
          value: 'passthrough',
          state: 'changed',
        },
      ],
    });
    expect(result.stdout).toContain('HIT');
    expect(result.stdout).not.toContain('private-token');
  });

  it('recomputes delivery when a saved comparison had an unknown baseline', () => {
    const first = snapshot('shell', '--compare', save(snapshot('unknown')));

    expect(first).toMatchObject({ rows: [{ state: 'unknown' }] });

    const result = run(
      '--format',
      'json',
      '--input',
      save(first),
      '--compare',
      save(snapshot('static-page')),
    );

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      rows: [{ before: 'static-page', value: 'shell', state: 'changed' }],
    });
  });

  it('escapes project text in both views and excludes migration diffs', () => {
    const file = save({
      command: 'migrate',
      ok: true,
      changes: [{ file: 'next.config.ts', diff: 'secret-token' }],
      manual: ['</script><img src=x>|bad\u{1B}[2J'],
    });
    for (const format of ['html', 'markdown']) {
      const result = run('--format', format, '--input', file);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain('next.config.ts');
      expect(result.stdout).not.toContain('secret-token');
      expect(result.stdout).not.toContain('<img');
      expect(result.stdout).not.toContain('\u{1B}');
    }
  });

  it('distinguishes preview checks with different status expectations on the same path', () => {
    const file = save({
      command: 'preview',
      ok: true,
      deployChecks: [
        { path: '/login', status: 302, expect: null, ok: true },
        { path: '/login', status: 302, expect: [307, 302], ok: true },
      ],
    });
    const result = run('--input', file, '--format', 'json');

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      rows: [{ check: 'Deploy check' }, { check: 'Deploy check (expected 302 or 307)' }],
    });
  });

  it('keeps failing preview checks visible with a nonzero exit', () => {
    const result = run(
      '--input',
      save({
        command: 'preview',
        ok: false,
        deployChecks: [{ path: '/feed', status: 200, ok: false }],
      }),
      '--format',
      'json',
    );

    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      rows: [{ state: 'failed' }, { name: '/feed', state: 'failed' }],
    });
  });

  it('compares measured sizes, counts each Function once and shows the largest module growth', () => {
    const { report, tiny } = sizeComparison();

    expect(report.rows.filter((row) => row.area === 'Size')).toMatchObject([
      { name: 'app', check: 'Function', before: '70', value: '180', deltaBytes: 110 },
      ...tiny.map((module) => ({ check: `Module ${module.name}`, deltaBytes: 1 })),
      { name: 'app', check: 'Module shared.js', before: '20', deltaBytes: 45 },
      { name: 'app', check: 'Module added.js', deltaBytes: 15 },
      { name: 'worker', check: 'Function', deltaBytes: 12 },
      { name: 'worker', check: 'Module shared.js', deltaBytes: 12 },
    ]);
    expect(report.removedSizes).toMatchObject([
      { name: 'app', check: 'Module removed.js', before: '50', deltaBytes: -50 },
      { name: 'retired', check: 'Function', before: '10', deltaBytes: -10 },
    ]);
  });

  it('rejects altered totals and duplicate removals in a saved report', () => {
    const { report } = sizeComparison();

    expect(() =>
      snapshotOf({ ...report, removedSizes: [{ ...report.removedSizes?.[0], value: '999' }] }),
    ).toThrow('byte counts');

    const removed = report.removedSizes ?? [];

    expect(() => snapshotOf({ ...report, removedSizes: [...removed, ...removed] })).toThrow(
      'Duplicate',
    );

    for (const change of [{ deltaBytes: 50 }, { name: 'missing' }]) {
      expect(() => snapshotOf({ ...report, removedSizes: [{ ...removed[0], ...change }] })).toThrow(
        'byte counts',
      );
    }
    const rows = report.rows.map((row) =>
      row.check === 'Module shared.js' ? { ...row, deltaBytes: 0 } : row,
    );

    expect(() => snapshotOf({ ...report, rows })).toThrow('byte counts');
  });

  it('renders the largest increases and compares saved measurements again', () => {
    const { report } = sizeComparison();
    const file = save(report);
    for (const format of ['html', 'markdown']) {
      const result = run('--input', file, '--format', format);

      expect(result.status).toBe(0);

      for (const text of ['All Functions', '192 bytes', '112 bytes', 'shared.js', '45 bytes'])
        expect(result.stdout).toContain(text);

      expect(result.stdout).not.toContain('tiny-99.js');
      expect(result.stdout).toContain(format === 'markdown' ? '107 changed' : 'Changed<b>107</b>');
    }
    const again = run('--input', file, '--compare', file, '--format', 'json');

    expect(
      snapshotOf(JSON.parse(again.stdout)).rows.filter((row) => row.state === 'changed'),
    ).toStrictEqual([]);
  });

  it('keeps missing measurements distinct from added or removed Functions', () => {
    const dir = projectDir();
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ dependencies: { next: '16.5.0' } }),
    );
    const plain = run(dir, '--format', 'json');

    expect(plain.status).toBe(0);

    const baseline = save(JSON.parse(plain.stdout));

    expect(run('--input', baseline, '--sizes').stderr).toContain('--sizes');
    expect(run(dir, '--sizes').status).toBe(1);

    writeFileSync(
      path.join(dir, '.arkor/dependencies.json'),
      JSON.stringify({ app: { size: { bytes: 50 }, modules: [] } }),
    );
    const measured = run(dir, '--sizes', '--compare', baseline, '--format', 'json');

    expect(measured.status).toBe(0);
    expect(measured.stdout).toContain('Function');
    expect(measured.stdout).not.toContain('deltaBytes');

    const unmeasured = run(
      '--input',
      baseline,
      '--compare',
      save(JSON.parse(measured.stdout)),
      '--format',
      'json',
    );

    expect(unmeasured.status).toBe(0);
    expect(unmeasured.stdout).not.toContain('removedSizes');
  });

  it('keeps separate checks for the same preview path', () => {
    const file = save({
      command: 'preview',
      ok: true,
      deployChecks: [
        { path: '/', status: 200, ok: true },
        { path: '/', status: 200, ok: true },
      ],
    });
    const result = run('--input', file, '--format', 'json');

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      rows: [{ check: 'Deploy check' }, { check: 'Deploy check #2' }],
    });
  });

  it('does not present an applied migration as a plan', () => {
    const file = save({
      command: 'migrate',
      ok: true,
      applied: true,
      changes: [{ file: 'package.json' }],
    });
    const result = run('--input', file);

    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('Suggested edit');
  });

  it('leaves unrecognized delivery unknown and refuses duplicate results', () => {
    const file = inspection('unexpected');
    const result = run('--input', file, '--format', 'json');

    expect(JSON.parse(result.stdout)).toMatchObject({ rows: [{ state: 'unknown' }] });
    expect(run('--input', file, '--input', file).status).toBe(1);
    expect(run('--input', save({ command: 'inspect' })).status).toBe(1);
  });

  it('collects a migration plan without inventing delivery measurements before a build', () => {
    const directory = projectDir();
    writeFileSync(
      path.join(directory, 'package.json'),
      JSON.stringify({ dependencies: { next: '16.5.0' } }),
    );
    const result = run(directory, '--format', 'json');

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Migration');
    expect(result.stdout).toContain('Not built');
  });

  it('names each failed inspection by its path, and calls no unreadable build missing', () => {
    const directory = projectDir();
    writeFileSync(
      path.join(directory, 'package.json'),
      JSON.stringify({ dependencies: { next: '16.5.0' } }),
    );
    const unbuilt = run(directory, '--path', '/', '--path', '/pricing', '--format', 'json');

    expect(unbuilt.status).toBe(1);
    expect(unbuilt.stdout).toContain('"name": "/"');
    expect(unbuilt.stdout).toContain('"name": "/pricing"');

    writeFileSync(path.join(directory, '.arkor/bundle.json'), '{}');
    const unread = run(directory, '--format', 'json');

    expect(unread.status).toBe(1);
    expect(unread.stdout).toContain('"name": "/"');
    expect(unread.stdout).not.toContain('Not built');
  });

  it('rejects combined results from different deployments and rejects non-local probes', () => {
    const other = save({
      command: 'preview',
      ok: true,
      deploymentId: 'other',
      deployChecks: [{ path: '/', ok: true, status: 200 }],
    });

    expect(run('--input', inspection('shell'), '--input', other).stderr).toContain(
      'different deployments',
    );
    expect(run('--path', '//somewhere.example').status).toBe(1);
    expect(run('--path', '/\\somewhere.example').stderr).toContain('Supply a local path');
  });
});
