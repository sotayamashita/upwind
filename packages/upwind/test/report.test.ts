import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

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
