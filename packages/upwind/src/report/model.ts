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
  before: z.string().optional(),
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

export function snapshotOf(value: unknown): Snapshot {
  const parsed = snapshotSchema.safeParse(value);
  if (!parsed.success) throw new Error('Expected an Upwind report snapshot (version 1)');
  indexed(parsed.data.rows);
  return parsed.data;
}

export async function readSnapshot(file: string): Promise<Snapshot> {
  return snapshotOf(await readJson(file));
}

export function compare(current: Snapshot, baseline: Snapshot): Snapshot {
  const previous = indexed(baseline.rows);
  const rows: Row[] = current.rows.map((row) => {
    const item = { ...row, before: undefined };
    // An unknown baseline can leave a known delivery marked unknown.
    const wasInconclusive =
      row.before !== undefined &&
      row.area === 'Delivery' &&
      row.state === 'unknown' &&
      Object.hasOwn(DECISIONS, row.value);
    if (wasInconclusive || item.state === 'changed') item.state = 'ok';
    const prior = previous.get(identity(item));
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
  return { ...current, baseCommit: baseline.commit, rows };
}
