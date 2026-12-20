import { cronsSchema } from '@stayingupwind/core/cron';
import * as z from '@stayingupwind/core/schema';

import { readProjectFile } from './files.ts';

const route = z.array(z.object({ source: z.string(), destination: z.string() }));
const header = z.object({ key: z.string(), value: z.string() });
const lists = {
  crons: cronsSchema,
  redirects: route,
  rewrites: route,
  headers: z.array(
    z.object({
      source: z.string(),
      headers: z.array(header),
    }),
  ),
};

export type VercelCounts = Readonly<Record<keyof typeof lists, number>> & {
  readonly config: boolean;
  readonly invalid: readonly string[];
};

/** Count each list separately so a malformed one cannot hide another or disclose header values. */
export async function vercelCounts(file: string): Promise<VercelCounts> {
  const counts = { crons: 0, redirects: 0, rewrites: 0, headers: 0 };
  const invalid: string[] = [];
  let value: unknown;
  try {
    value = JSON.parse(await readProjectFile(file));
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
    return { ...counts, config: !missing, invalid: missing ? [] : ['vercel.json'] };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ...counts, config: true, invalid: ['vercel.json'] };
  }
  for (const key of ['crons', 'redirects', 'rewrites', 'headers'] as const) {
    if (!Object.hasOwn(value, key)) {
      continue;
    }
    const result = lists[key].safeParse(Reflect.get(value, key));
    if (result.success) {
      counts[key] = result.data.length;
    } else {
      invalid.push(key);
    }
  }
  return { ...counts, config: true, invalid };
}
