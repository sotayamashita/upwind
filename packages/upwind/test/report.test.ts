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
