import { readFile } from 'node:fs/promises';

import * as z from '@stayingupwind/core/schema';

import { DECISIONS, hasMultipleEdgeAccounts } from './answer.ts';

const edgeSchema = z.object({ decision: z.string(), raw: z.string().optional() });
const answer = z.object({ request: z.string().optional(), edge: edgeSchema.optional() });
const report = z.object({
  command: z.literal('inspect'),
  path: z.string(),
  answers: z.array(answer),
});

/** A failed request can leave just an error. Never pair the remaining answers by position. */
export async function readBaseline(
  file: string,
  path: string,
): Promise<ReadonlyMap<string, string | undefined>> {
  const text = await readFile(file, 'utf8');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('--compare expects a JSON file from upwind inspect --json');
  }
  const parsed = report.safeParse(value);
  if (!parsed.success || parsed.data.path !== path) {
    throw new Error('--compare needs an upwind inspect --json report for the same path');
  }
  const decisions = new Map<string, string | undefined>();
  for (const { request, edge } of parsed.data.answers) {
    if (request === undefined) {
      continue;
    }
    if (decisions.has(request)) {
      throw new Error('--compare found duplicate answers for one request');
    }
    // Older reports could keep the first decision from conflicting edge headers.
    const ambiguous = edge?.raw !== undefined && hasMultipleEdgeAccounts(edge.raw);
    decisions.set(request, ambiguous ? undefined : edge?.decision);
  }
  return decisions;
}

function known(decision: string | undefined): string {
  return decision !== undefined && Object.hasOwn(DECISIONS, decision) ? decision : 'unknown';
}

export function compareDelivery(
  request: string,
  previous: string | undefined,
  current: string | undefined,
): {
  request: string;
  before: string;
  after: string;
  status: 'unknown' | 'unchanged' | 'changed';
} {
  const before = known(previous);
  const after = known(current);
  if (before === 'unknown' || after === 'unknown') {
    return { request, before, after, status: 'unknown' };
  }
  return { request, before, after, status: before === after ? 'unchanged' : 'changed' };
}
