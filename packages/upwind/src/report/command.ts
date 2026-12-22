import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import type { CommandArgs } from '../command-args.ts';
import { BUNDLE_PATH } from '../deploy/preflight.ts';
import { DECISIONS, refusalOfPath } from '../inspect/answer.ts';
import { isRecord } from '../migrate/files.ts';
import { environmentRows } from './environment.ts';
import { collect } from './evidence.ts';
import { historyOf } from './history.ts';
import { compare, readJson, readSnapshot, snapshotOf, type Snapshot } from './model.ts';
import { html, markdown } from './render.ts';
import { sizeRows } from './sizes.ts';

const MAX_OUTPUT_BYTES = 16_777_216;
const FORMATTERS = new Map<string, (report: Snapshot) => string>([
  ['html', html],
  ['json', (report) => JSON.stringify(report, null, 2)],
  ['markdown', markdown],
]);

function measure(args: string[]): unknown {
  const cli = process.argv[1];
  if (cli === undefined) throw new Error('Missing upwind CLI');
  const run = spawnSync(process.execPath, [cli, ...args, '--json'], {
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

function built(projectDir: string): boolean {
  return existsSync(path.join(projectDir, BUNDLE_PATH));
}

/** An inspection that stops before it asks names no path, so two of them would be one entry. */
function inspected(route: string, projectDir: string, options: readonly string[]): unknown {
  const result = measure(['inspect', route, projectDir, ...options]);
  return isRecord(result) ? { path: route, ...result } : result;
}

function isInvalidPath(route: string): boolean {
  return refusalOfPath(route) !== undefined || route.includes('?') || route.includes('#');
}

function localInputs(
  projectDir: string,
  paths: readonly string[],
  envFiles: readonly string[],
): unknown[] {
  if (paths.some((route) => isInvalidPath(route)))
    throw new Error('Supply a local path without a query or fragment');
  const options = envFiles.map((file) => `--env-file=${file}`);
  const routes = built(projectDir) && paths.length === 0 ? ['/'] : paths;
  return [
    measure(['migrate', '--dry-run', projectDir]),
    ...routes.map((route) => inspected(route, projectDir, options)),
  ];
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

function requiredPaths(args: CommandArgs) {
  return [...new Set(args.values('require-static'))].map((selector) => {
    const anonymous = selector.startsWith('anonymous:');
    const name = anonymous ? selector.slice('anonymous:'.length) : selector;
    if (isInvalidPath(name))
      throw new Error(
        'Expected --require-static /path or anonymous:/path without a query or fragment',
      );
    return { name, check: anonymous ? 'anonymous GET' : 'browser navigation GET' };
  });
}

function checkStatic(report: Snapshot, requirements: ReturnType<typeof requiredPaths>): Snapshot {
  if (requirements.length === 0) return report;
  report.rows = report.rows.filter((row) => row.area !== 'Static delivery');
  for (const { name, check } of requirements) {
    const observed = report.rows.find(
      (row) => row.area === 'Delivery' && row.name === name && row.check === check,
    );
    const value = observed?.value ?? 'Not measured';
    // A saved comparison can mark a known observation unknown solely because of its baseline.
    const confirmed =
      observed?.state === 'ok' ||
      observed?.state === 'changed' ||
      (observed?.state === 'unknown' &&
        observed.before !== undefined &&
        !Object.hasOwn(DECISIONS, observed.before));
    const passed =
      confirmed &&
      (value === 'static-page' ||
        value === 'static' ||
        (value === 'shell' && observed.completeShell === true));
    report.rows.push({
      area: 'Static delivery',
      name,
      check,
      value,
      state: passed ? 'ok' : 'failed',
      detail: 'Requires a stored static page or file for this request.',
    });
  }
  const latest = report.history?.at(-1);
  if (latest !== undefined) {
    const failures = report.rows.filter((row) => row.state === 'failed');
    latest.failures = failures.length;
    // History omits the area, so a request and its requirement can have identical failures.
    latest.changes = latest.changes.filter(({ change, name, check }) => {
      if (change !== 'New failure') return true;
      const index = failures.findIndex((row) => row.name === name && row.check === check);
      if (index === -1) return false;
      failures.splice(index, 1);
      return true;
    });
  }
  return report;
}

async function current(args: CommandArgs): Promise<Snapshot> {
  const requirements = requiredPaths(args);
  const [directory = '.', ...rest] = args.positionals;
  if (rest.length > 0) throw new Error('Expected at most one project directory');
  const files = args.values('input');
  const paths = args.values('path');
  const { environment, envFiles } = environmentOptions(args);
  const local = files.length === 0;
  const commit = args.value('commit');
  if (commit !== undefined && !/^[a-f0-9]{7,64}$/u.test(commit))
    throw new Error('Expected a Git commit ID');
  if (files.length > 0 && (paths.length > 0 || args.positionals.length > 0 || args.flag('sizes')))
    throw new Error('Use --input without a directory, --path or --sizes');
  const projectDir = path.resolve(directory);
  const inputs = await Promise.all(files.map((file) => readJson(file)));
  if (inputs.length === 1 && saved(inputs[0])) {
    if (commit !== undefined) throw new Error('Cannot replace a saved commit');
    return checkStatic(snapshotOf(inputs[0]), requirements);
  }
  // First, so that an unknown environment is refused before the local measurements run.
  const environmentItems =
    environment === undefined ? [] : await environmentRows(projectDir, environment, envFiles);
  if (local) {
    const extra = new Set(
      requirements.map((item) => item.name).filter((name) => !paths.includes(name)),
    );
    inputs.push(...localInputs(projectDir, [...paths, ...extra], envFiles));
  }
  const { rows, deploymentId } = collect(inputs);
  rows.push(...environmentItems);
  if (local && paths.length === 0 && !built(projectDir)) {
    rows.push({
      area: 'Delivery',
      name: 'Local build',
      check: 'Inspection',
      value: 'Not built',
      state: 'unknown',
      detail: 'Run upwind build before inspecting routes.',
    });
  }
  const report = snapshotOf({
    command: 'report',
    version: 1,
    createdAt: new Date().toISOString(),
    commit: commit ?? (local ? revision(projectDir) : null),
    deploymentId,
    rows: args.flag('sizes') ? [...rows, ...(await sizeRows(projectDir))] : rows,
  });
  return checkStatic(report, requirements);
}

export async function runReport(args: CommandArgs): Promise<number> {
  const formatter = FORMATTERS.get(args.value('format') ?? 'html');
  if (formatter === undefined) throw new Error('Expected --format html, markdown or json');
  const file = args.value('compare');
  const baseline = file === undefined ? undefined : await readSnapshot(file);
  const measured = await current(args);
  const report = baseline === undefined ? measured : compare(measured, baseline);
  const history = await historyOf(args.values('history'), report);
  if (history.length > 0) report.history = history;
  process.stdout.write(`${formatter(report)}\n`);
  return report.rows.some((item) => item.state === 'failed') ? 1 : 0;
}
