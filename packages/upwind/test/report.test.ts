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

describe('required static delivery', () => {
  const route = '/pricing';
  const browser = 'browser navigation GET';
  const anonymous = 'anonymous GET';
  function inspect(navigation: string) {
    return save({
      command: 'inspect',
      ok: true,
      path: route,
      answers: [
        { request: browser, status: 200, edge: { decision: navigation } },
        { request: anonymous, status: 200, edge: { decision: 'passthrough' } },
      ],
    });
  }

  it('checks only the selected requests and keeps the original observations', () => {
    const file = inspect('static-page');

    expect(run('--input', file, '--require-static', route).status).toBe(0);

    const both = run(
      '--input',
      file,
      '--require-static',
      route,
      '--require-static',
      'anonymous:/pricing',
      '--format',
      'json',
    );

    expect(both.status).toBe(1);

    const rows = snapshotOf(JSON.parse(both.stdout)).rows;

    expect(rows).toStrictEqual(
      expect.arrayContaining([
        expect.objectContaining({
          area: 'Delivery',
          check: anonymous,
          value: 'passthrough',
          state: 'ok',
        }),
        expect.objectContaining({ area: 'Static delivery', check: anonymous, state: 'failed' }),
        expect.objectContaining({ area: 'Static delivery', check: browser, state: 'ok' }),
      ]),
    );
  });

  it.each(['passthrough', 'shell', 'unknown'])(
    'fails for %s even when comparison is optional',
    (decision) => {
      const file = inspect(decision);
      const before = run('--input', inspect('static-page'), '--format', 'json');
      const result = run(
        '--input',
        file,
        '--compare',
        save(JSON.parse(before.stdout)),
        '--require-static',
        route,
        '--format',
        'json',
      );

      expect(result.status).toBe(1);
      expect(snapshotOf(JSON.parse(result.stdout)).rows).toContainEqual(
        expect.objectContaining({ area: 'Static delivery', state: 'failed', value: decision }),
      );
    },
  );

  it('accepts an unknown baseline but not an unconfirmed static observation', () => {
    const base = save(snapshot('unknown'));
    const compared = snapshotOf(snapshot('static', '--compare', base));
    const selector = 'anonymous:/pricing';

    expect(compared.rows).toMatchObject([{ state: 'unknown', before: 'unknown' }]);
    expect(run('--input', save(compared), '--require-static', selector).status).toBe(0);

    const rows = compared.rows.map((row) => ({ ...row, before: undefined }));
    const result = run(
      '--input',
      save({ ...compared, rows }),
      '--require-static',
      selector,
      '--format',
      'json',
    );

    expect(result.status).toBe(1);
    expect(snapshotOf(JSON.parse(result.stdout)).rows).toContainEqual(
      expect.objectContaining({ area: 'Static delivery', state: 'failed' }),
    );
  });

  it('updates the latest failure count when rechecking a saved history', () => {
    const baseline = run('--input', inspect('static-page'), '--format', 'json');
    const before = save({
      ...snapshotOf(JSON.parse(baseline.stdout)),
      createdAt: '2025-01-01T00:00:00.000Z',
    });
    const saved = run('--input', inspect('passthrough'), '--history', before, '--format', 'json');
    const result = run(
      '--input',
      save(JSON.parse(saved.stdout)),
      '--require-static',
      route,
      '--format',
      'json',
    );

    expect(result.status).toBe(1);
    expect(
      snapshotOf(JSON.parse(result.stdout)).history?.map((point) => point.failures),
    ).toStrictEqual([0, 1]);
  });

  it('drops obsolete failure notices and keeps delivery changes on recheck', () => {
    const selector = 'anonymous:/pricing';
    const before = save({
      ...snapshotOf(snapshot('static', '--require-static', selector)),
      createdAt: '2025-01-01T00:00:00.000Z',
    });
    const saved = run(
      '--input',
      inspect('static-page'),
      '--require-static',
      selector,
      '--history',
      before,
      '--format',
      'json',
    );
    const report = snapshotOf(JSON.parse(saved.stdout));

    expect(report.history?.at(-1)?.changes).toContainEqual(
      expect.objectContaining({ change: 'New failure' }),
    );

    const result = run('--input', save(report), '--require-static', route, '--format', 'json');

    expect(result.status).toBe(0);
    expect(snapshotOf(JSON.parse(result.stdout)).history?.at(-1)).toMatchObject({
      failures: 0,
      changes: [{ check: anonymous, change: 'static → passthrough' }],
    });
  });

  it.each([
    ['shell;cont=none;mw=miss;route=/', 0],
    ['shell;cont=none;mw=hit;route=/', 0],
    ['shell;cont=resume;mw=miss;route=/', 1],
    ['shell;route=/docs;cont=none', 1],
    ['shell;cont=resume;cont=none;route=/', 1],
  ] as const)('requires evidence of a complete stored document in %s', (raw, status) => {
    const file = save({
      command: 'inspect',
      ok: true,
      path: route,
      answers: [{ request: browser, status: 200, edge: { decision: 'shell', raw } }],
    });
    const measured = run('--input', file, '--format', 'json');

    expect(measured.stdout).not.toContain('route=');

    const result = run('--input', save(JSON.parse(measured.stdout)), '--require-static', route);

    expect(result.status).toBe(status);
  });

  it('fails closed on missing evidence and accepts a static file', () => {
    const file = inspect('static');
    const missing = run('--input', file, '--require-static', '/missing', '--format', 'markdown');

    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain('Not measured');
    expect(run('--input', file, '--require-static', route).status).toBe(0);
  });

  it('rejects unsafe or ambiguous selectors without printing their value', () => {
    for (const invalid of ['//host', '/foo?private', '/foo#hash', 'other:/foo']) {
      const bad = run('--input', inspection('static'), '--require-static', invalid);

      expect(bad.status).toBe(1);
      expect(bad.stderr).not.toContain('private');
    }
  });
});
