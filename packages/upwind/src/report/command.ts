import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import type { CommandArgs } from '../command-args.ts';
import { isRecord } from '../migrate/files.ts';
import { environmentRows } from './environment.ts';
import { collect } from './evidence.ts';
import { compare, readJson, readSnapshot, snapshotOf, type Snapshot } from './model.ts';
import { html, markdown } from './render.ts';

const MAX_OUTPUT_BYTES = 16_777_216;

function measure(args: string[]): unknown {
  const cli = process.argv[1];
  if (cli === undefined) throw new Error('Missing upwind CLI');
  const run = spawnSync(process.execPath, ['--', cli, ...args, '--json'], {
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
    env: { ...process.env, UPWIND_TELEMETRY_DISABLED: '1' },
  });
  if (run.error !== undefined) throw run.error;
  try {
    return JSON.parse(run.stdout) as unknown;
  } catch {
    throw new Error(`Could not read the ${args[0]} result. Run that command directly for details.`);
  }
}

function revision(directory: string): string | null {
  const git = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {
    cwd: directory,
    encoding: 'utf8',
  });
  return git.status === 0 ? git.stdout.trim() : null;
}

function localInputs(
  projectDir: string,
  paths: readonly string[],
  envFiles: readonly string[],
): unknown[] {
  const inputs = [measure(['migrate', '--dry-run', projectDir])];
  const built = existsSync(path.join(projectDir, '.arkor/bundle.json'));
  const routes = built && paths.length === 0 ? ['/'] : paths;
  const options = envFiles.map((file) => `--env-file=${file}`);
  for (const route of routes) {
    if (
      !route.startsWith('/') ||
      route.startsWith('//') ||
      route.includes('?') ||
      route.includes('#')
    )
      throw new Error('Supply a local path without a query or fragment');
    const result = measure(['inspect', route, projectDir, ...options]);
    // inspect can fail while reading secrets, before it records the requested path.
    inputs.push(isRecord(result) ? { path: route, ...result } : result);
  }
  return inputs;
}

function saved(value: unknown): boolean {
  return (
    typeof value === 'object' && value !== null && 'command' in value && value.command === 'report'
  );
}

function environmentOptions(args: CommandArgs) {
  const environment = args.value('environment');
  if (environment?.trim() === '') throw new Error('Expected a Wrangler environment name');
  if (environment !== undefined && args.values('input').length > 0)
    throw new Error('Use --environment without --input');
  const envFiles = args.values('env-file');
  if (environment === undefined && envFiles.length > 0)
    throw new Error('--env-file requires --environment');
  return { environment, envFiles: envFiles.map((file) => path.resolve(file)) };
}

async function current(args: CommandArgs): Promise<Snapshot> {
  const [directory = '.', ...rest] = args.positionals;
  if (rest.length > 0) throw new Error('Expected at most one project directory');
  const files = args.values('input');
  const paths = args.values('path');
  const { environment, envFiles } = environmentOptions(args);
  const commit = args.value('commit');
  if (commit !== undefined && !/^[a-f0-9]{7,64}$/u.test(commit))
    throw new Error('Expected a Git commit ID');
  if (files.length > 0 && (paths.length > 0 || args.positionals.length > 0))
    throw new Error('Use --input without a directory or --path');
  const projectDir = path.resolve(directory);
  const inputs = await Promise.all(files.map((file) => readJson(file)));
  if (inputs.length === 1 && saved(inputs[0])) {
    if (commit !== undefined) throw new Error('Cannot replace a saved commit');
    return snapshotOf(inputs[0]);
  }
  // First, so that an unknown environment is refused before the local measurements run.
  const environmentItems =
    environment === undefined ? [] : await environmentRows(projectDir, environment, envFiles);
  if (files.length === 0) {
    inputs.push(...localInputs(projectDir, paths, envFiles));
  }
  const { rows, deploymentId } = collect(inputs);
  rows.push(...environmentItems);
  if (files.length === 0 && rows.every((item) => item.area !== 'Delivery') && paths.length === 0) {
    rows.push({
      area: 'Delivery',
      name: 'Local build',
      check: 'Inspection',
      value: 'Not built',
      state: 'unknown',
      detail: 'Run upwind build before inspecting routes.',
    });
  }
  return snapshotOf({
    command: 'report',
    version: 1,
    createdAt: new Date().toISOString(),
    commit: commit ?? (files.length === 0 ? revision(projectDir) : null),
    deploymentId,
    rows,
  });
}

export async function runReport(args: CommandArgs): Promise<number> {
  const format = args.value('format') ?? 'html';
  if (!['html', 'json', 'markdown'].includes(format))
    throw new Error('Expected --format html, markdown or json');
  const file = args.value('compare');
  const baseline = file === undefined ? undefined : await readSnapshot(file);
  const measured = await current(args);
  const report = baseline === undefined ? measured : compare(measured, baseline);
  const formatters: Readonly<Record<string, (value: Snapshot) => string>> = {
    html,
    markdown,
    json: (value) => JSON.stringify(value, null, 2),
  };
  const output = (formatters[format] ?? html)(report);
  process.stdout.write(`${output}\n`);
  return report.rows.some((item) => item.state === 'failed') ? 1 : 0;
}
