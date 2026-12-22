import { readFile } from 'node:fs/promises';

import * as z from '@stayingupwind/core/schema';

import { DECISIONS } from '../inspect/answer.ts';
import { compareDelivery } from '../inspect/compare.ts';
import { trendSchema } from './trend.ts';

const rowSchema = z.object({
  area: z.string(),
  name: z.string(),
  check: z.string(),
  value: z.string(),
  detail: z.string(),
  state: z.enum(['ok', 'review', 'failed', 'unknown', 'changed']),
  nextCache: z.string().optional(),
  runtime: z.literal('node-container').optional(),
  before: z.string().optional(),
  deltaBytes: z.number().int().optional(),
});
export type Row = z.infer<typeof rowSchema>;

const snapshotSchema = z.object({
  command: z.literal('report'),
  version: z.literal(1),
  createdAt: z.iso.datetime(),
  commit: z.string().nullable(),
  deploymentId: z.string().optional(),
  baseCommit: z.string().nullable().optional(),
  history: z.array(trendSchema).optional(),
  rows: z.array(rowSchema).min(1),
  removedSizes: z.array(rowSchema).optional(),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

function identity(item: Row): string {
  return JSON.stringify([item.area, item.name, item.check]);
}

export function indexed(rows: readonly Row[]): Map<string, Row> {
  const result = new Map<string, Row>();
  for (const item of rows) {
    const key = identity(item);
    if (result.has(key))
      throw new Error('Duplicate report entry. Supply each path or input only once.');
    result.set(key, item);
  }
  return result;
}

export async function readJson(file: string): Promise<unknown> {
  const text = await readFile(file, 'utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error('Expected a JSON report file');
  }
}

const measured = (row: Row) => row.check === 'Function' || row.check.startsWith('Module ');
const bytes = (text: string) => /^\d+$/u.test(text) && Number.isSafeInteger(Number(text));

export function snapshotOf(value: unknown): Snapshot {
  const parsed = snapshotSchema.safeParse(value);
  if (!parsed.success) throw new Error('Expected an Upwind report snapshot (version 1)');
  const removed = parsed.data.removedSizes ?? [];
  const all = removed.length === 0 ? parsed.data.rows : [...parsed.data.rows, ...removed];
  indexed(all);
  const sizes = parsed.data.rows.filter((item) => item.area === 'Size');
  const compared = sizes.some((row) => row.deltaBytes !== undefined);
  const functions = new Set(
    sizes.filter((item) => item.check === 'Function').map((item) => item.name),
  );
  const previousFunctions = new Set(
    all
      .filter((row) => row.area === 'Size' && row.check === 'Function' && row.before !== undefined)
      .map((row) => row.name),
  );
  // Removed entries feed the same totals as current ones, so a saved file is held to both.
  if (
    sizes.some((row) => {
      return (
        !functions.has(row.name) ||
        !measured(row) ||
        !bytes(row.value) ||
        (row.before !== undefined &&
          (!compared || !bytes(row.before) || !previousFunctions.has(row.name))) ||
        (compared && row.deltaBytes !== Number(row.value) - Number(row.before ?? 0))
      );
    }) ||
    removed.some((row) => {
      return (
        !compared ||
        row.area !== 'Size' ||
        !previousFunctions.has(row.name) ||
        !measured(row) ||
        row.value !== 'Removed' ||
        !bytes(row.before ?? '') ||
        row.deltaBytes !== -Number(row.before)
      );
    })
  ) {
    throw new Error('Expected Function and module byte counts in size report');
  }
  return parsed.data;
}

export async function readSnapshot(file: string): Promise<Snapshot> {
  return snapshotOf(await readJson(file));
}

export function compare(current: Snapshot, baseline: Snapshot): Snapshot {
  const previous = indexed(baseline.rows);
  const compareSizes = [baseline, current].every((snapshot) =>
    snapshot.rows.some((row) => row.area === 'Size' && row.check === 'Function'),
  );
  const rows: Row[] = current.rows.map((row) => {
    const item = { ...row, before: undefined, deltaBytes: undefined };
    // An unknown baseline can leave a known delivery marked unknown.
    const wasInconclusive =
      row.before !== undefined &&
      row.area === 'Delivery' &&
      row.state === 'unknown' &&
      Object.hasOwn(DECISIONS, row.value);
    if (wasInconclusive || item.state === 'changed') item.state = 'ok';
    const key = identity(item);
    const prior = previous.get(key);
    if (compareSizes && item.area === 'Size') {
      previous.delete(key);
      return {
        ...item,
        before: prior?.value,
        deltaBytes: Number(item.value) - Number(prior?.value ?? 0),
        state: prior?.value === item.value ? item.state : 'changed',
      };
    }
    if (prior === undefined) return item;
    let state: Row['state'] = item.state;
    if (state === 'ok' && prior.value !== item.value) state = 'changed';
    if (
      state !== 'failed' &&
      item.area === 'Delivery' &&
      compareDelivery(item.check, prior.value, item.value).status === 'unknown'
    )
      state = 'unknown';
    return { ...item, before: prior.value, state };
  });
  const removedSizes: Row[] = [];
  if (compareSizes) {
    for (const prior of previous.values()) {
      if (prior.area === 'Size')
        removedSizes.push({
          ...prior,
          before: prior.value,
          value: 'Removed',
          deltaBytes: -Number(prior.value),
          state: 'changed',
        });
    }
  }
  return {
    ...current,
    baseCommit: baseline.commit,
    rows,
    removedSizes: removedSizes.length > 0 ? removedSizes : undefined,
  };
}
