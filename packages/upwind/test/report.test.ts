import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { snapshotOf } from '../src/report/model.ts';
import { projectDir } from './deploy/bundle.ts';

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

  it('escapes project text in both views and excludes migration diffs', () => {
    const file = save({
      command: 'migrate',
      ok: true,
      changes: [{ file: 'next.config.ts', diff: 'secret-token' }],
      manual: ['</script><img src=x>|bad'],
    });
    for (const format of ['html', 'markdown']) {
      const result = run('--format', format, '--input', file);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain('next.config.ts');
      expect(result.stdout).not.toContain('secret-token');
      expect(result.stdout).not.toContain('<img');
    }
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
  });
});
