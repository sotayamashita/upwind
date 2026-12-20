import path from 'node:path';

import * as z from '@stayingupwind/core/schema';

import { readText } from '../migrate/files.ts';
import type { Row, Snapshot } from './model.ts';

const label = z
  .string()
  .min(1)
  .refine((name) => {
    return (
      !path.win32.isAbsolute(name) &&
      !/^[A-Za-z][\w+.-]*:/u.test(name) &&
      !name.includes('?') &&
      !name.includes('\\') &&
      !name.split('/').includes('..') &&
      !/\p{Cc}/u.test(name)
    );
  });
const bytes = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const record = z.object({
  size: z.object({ bytes }),
  modules: z.array(z.object({ name: label, bytes })),
});
const dependencies = z.record(label, z.unknown());

export async function sizeRows(projectDir: string): Promise<Row[]> {
  const rows: Row[] = [];
  const contents = await readText(path.join(projectDir, '.arkor', 'dependencies.json'));
  if (contents === undefined)
    throw new Error('Cannot read .arkor/dependencies.json. Run upwind build before --sizes.');
  try {
    const data = dependencies.parse(JSON.parse(contents));
    for (const [name, entry] of Object.entries(data)) {
      if (name === 'plan') continue;
      const { size, modules } = record.parse(entry);
      if (new Set(modules.map((m) => m.name)).size !== modules.length)
        throw new Error('Duplicate module');
      rows.push({
        area: 'Size',
        name,
        check: 'Function',
        value: String(size.bytes),
        state: 'ok',
        detail: 'Uncompressed bytes in .arkor/dependencies.json',
      });
      for (const module of modules) {
        rows.push({
          area: 'Size',
          name,
          check: `Module ${module.name}`,
          value: String(module.bytes),
          state: 'ok',
          detail: 'Module bytes included in this Function',
        });
      }
    }
    if (rows.length === 0) throw new Error('No Functions');
  } catch {
    throw new Error('Invalid .arkor/dependencies.json');
  }
  return rows;
}

const MODULE_LIMIT = 10;

function signed(delta: number): string {
  return `${delta > 0 ? '+' : ''}${delta} bytes`;
}

function displaySize(row: Row): Row {
  const { value, deltaBytes, before } = row;
  if (deltaBytes === undefined) return { ...row, value: `${value} bytes` };
  const current = value === 'Removed' ? value : `${value} bytes`;
  return {
    ...row,
    before: before === undefined ? 'Added' : `${before} bytes`,
    value: `${current} (${signed(deltaBytes)})`,
  };
}

function byGrowth(a: Row, b: Row): number {
  const left = a.deltaBytes ?? Number(a.value);
  const right = b.deltaBytes ?? Number(b.value);
  return left < 0 && right < 0 ? left - right : right - left;
}

export function displayRows(report: Snapshot): Row[] {
  const sizes = report.rows.filter((row) => row.area === 'Size');
  if (sizes.length === 0) return report.rows;
  const all = [...sizes, ...(report.removedSizes ?? [])];
  const functions = all.filter((row) => row.check === 'Function');
  const modules = all.filter((row) => row.check.startsWith('Module '));
  let current = 0;
  let previous = 0;
  for (const row of functions) {
    if (row.value !== 'Removed') current += Number(row.value);
    previous += Number(row.before ?? 0);
  }
  if (!Number.isSafeInteger(current) || !Number.isSafeInteger(previous)) {
    throw new TypeError('Invalid total Function size');
  }
  const compared = functions.every((row) => row.deltaBytes !== undefined);
  const total: Row = {
    area: 'Size',
    name: 'All Functions',
    check: 'Uncompressed',
    value: String(current),
    before: compared ? String(previous) : undefined,
    deltaBytes: compared ? current - previous : undefined,
    state: compared && current !== previous ? 'changed' : 'ok',
    detail: 'Sum of Function bytes. Modules are included.',
  };
  const ranked = modules
    .filter((row) => row.state === 'changed' || row.deltaBytes === undefined)
    .toSorted(byGrowth);
  if (ranked.length > MODULE_LIMIT)
    total.check += ` · Showing ${MODULE_LIMIT} of ${ranked.length} ${compared ? 'changed ' : ''}modules. See JSON for the full list.`;
  return [
    ...[total, ...functions.toSorted(byGrowth), ...ranked.slice(0, MODULE_LIMIT)].map((row) =>
      displaySize(row),
    ),
    ...report.rows.filter((row) => row.area !== 'Size'),
  ];
}
