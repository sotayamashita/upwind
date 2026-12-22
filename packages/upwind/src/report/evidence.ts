import * as z from '@stayingupwind/core/schema';

import { expectation } from '../deploy/path-checks.ts';
import { DECISIONS, hasMultipleEdgeAccounts } from '../inspect/answer.ts';
import type { Row } from './model.ts';

const answer = z.object({
  request: z.string(),
  status: z.number(),
  nextCache: z.string().optional(),
  edge: z.object({
    decision: z.string(),
    reason: z.string().optional(),
    source: z.string().optional(),
    raw: z.string().optional(),
    advice: z.string().optional(),
  }),
});
const observed = z.union([answer, z.object({ error: z.string() })]);
const inspection = z.object({
  command: z.literal('inspect'),
  ok: z.boolean(),
  path: z.string().optional(),
  deploymentId: z.string().optional(),
  answers: z.array(observed).optional(),
});
const editSchema = z.object({ file: z.string(), created: z.boolean().optional() });
const binding = z.object({
  at: z.string(),
  name: z.string().optional(),
  readiness: z.string(),
  note: z.string(),
});
const migration = z.object({
  command: z.enum(['migrate', 'init']),
  applied: z.literal(false).optional(),
  ok: z.boolean(),
  blocked: z.string().optional(),
  changes: z.array(editSchema).optional(),
  manual: z.array(z.string()).optional(),
  wrangler: z
    .object({ items: z.array(binding) })
    .nullable()
    .optional(),
});
const deployCheck = z.object({
  path: z.string(),
  expect: z.array(z.number().int()).min(1).nullable().optional(),
  status: z.number().optional(),
  ok: z.boolean(),
  expectedContentType: z.string().optional(),
  reason: z.string().optional(),
  contentType: z.string().nullable().optional(),
});
const preview = z.object({
  command: z.literal('preview'),
  ok: z.boolean(),
  deploymentId: z.string().optional(),
  build: z
    .object({ passed: z.number(), judged: z.number(), notJudged: z.number(), failed: z.number() })
    .optional(),
  deployChecks: z.array(deployCheck).optional(),
});
const HTTP_ERROR = 400;
const evidence = z.union([inspection, migration, preview]);

function delivery(name: string, observation: z.infer<typeof answer>): Row {
  const { request: check, status, edge, nextCache } = observation;
  const known =
    Object.hasOwn(DECISIONS, edge.decision) &&
    (edge.raw === undefined || !hasMultipleEdgeAccounts(edge.raw));
  const value = known ? edge.decision : 'unknown';
  const failed = value === 'error' || status >= HTTP_ERROR;
  const state = known ? 'ok' : 'unknown';
  const detail = [
    `HTTP ${status}`,
    `Next.js cache ${nextCache ?? 'unknown'}`,
    `Edge source ${edge.source ?? 'unknown'}`,
    edge.reason,
    edge.advice,
  ]
    .filter((part) => part !== undefined)
    .join(' · ');
  return {
    area: 'Delivery',
    name,
    check,
    value,
    nextCache,
    detail,
    state: failed ? 'failed' : state,
  };
}

function migrate(input: z.infer<typeof migration>): Row[] {
  const rows: Row[] = [];
  const area = 'Migration';
  if (input.changes !== undefined) {
    for (const change of input.changes) {
      rows.push({
        area,
        name: change.file,
        check: 'Suggested edit',
        value: change.created === true ? 'create' : 'update',
        state: 'review',
        detail: 'Review the proposed change with upwind migrate --dry-run.',
      });
    }
  }
  const manual = input.manual ?? [];
  for (const [index, step] of manual.entries()) {
    rows.push({
      area,
      name: `Step ${index + 1}`,
      check: 'Manual action',
      value: 'manual',
      state: 'review',
      detail: step,
    });
  }
  const items = input.wrangler?.items ?? [];
  for (const item of items) {
    rows.push({
      area,
      name: item.name ?? item.at,
      check: item.at,
      value: item.readiness,
      state: item.readiness === 'ready' || item.readiness === 'not-needed' ? 'ok' : 'review',
      detail: item.note,
    });
  }
  if (input.ok && input.changes !== undefined && rows.length === 0) {
    rows.push({
      area,
      name: 'Project',
      check: 'Migration plan',
      state: 'ok',
      value: 'No edits',
      detail: 'No remaining steps reported by upwind migrate --dry-run.',
    });
  }
  return rows;
}

// Fetch errors can contain private URLs. Share only fixed messages from the path checks.
const CHECK_FAILURES = [
  'did not include the required text',
  'did not include the required text in the first 64 KiB',
  'could not read the response body',
  'did not redirect to the required path',
];

function checks(input: z.infer<typeof preview>): Row[] {
  const rows: Row[] = [];
  const { build } = input;
  if (build !== undefined) {
    rows.push({
      area: 'Preview',
      name: 'Build',
      check: 'Requests passed',
      value: `${build.passed} / ${build.judged}`,
      detail: `${build.notJudged} not judged`,
      state: build.failed > 0 ? 'failed' : 'ok',
    });
  }
  if (input.deployChecks === undefined) return rows;
  const seen = new Map<string, number>();
  for (const item of input.deployChecks) {
    const type = item.expectedContentType;
    const failure = item.ok
      ? undefined
      : CHECK_FAILURES.find((message) => item.reason === `${item.path} ${message}`);
    const expect = item.expect?.toSorted((a, b) => a - b);
    const check =
      expect === undefined ? 'Deploy check' : `Deploy check (expected ${expectation({ expect })})`;
    const key = JSON.stringify([item.path, check]);
    const attempt = (seen.get(key) ?? 0) + 1;
    seen.set(key, attempt);
    rows.push({
      area: 'Preview',
      name: item.path,
      check: attempt === 1 ? check : `${check} #${attempt}`,
      value: `HTTP ${item.status ?? 'unknown'}`,
      detail:
        failure ??
        (type === undefined
          ? 'Status check'
          : `Expected ${type} · Received ${item.contentType ?? 'unknown'}`),
      state: item.ok ? 'ok' : 'failed',
    });
  }
  return rows;
}

function inspections(input: z.infer<typeof inspection>): Row[] {
  const rows: Row[] = [];
  const answers = input.answers ?? [];
  for (const [index, item] of answers.entries()) {
    const name = input.path ?? 'unknown';
    rows.push(
      'error' in item
        ? {
            area: 'Delivery',
            name,
            check: `Request ${index + 1}`,
            state: 'failed',
            value: 'No answer',
            detail: 'The inspection did not receive a response.',
          }
        : delivery(name, item),
    );
  }
  return rows;
}

function append(rows: Row[], input: z.infer<typeof evidence>): void {
  if (!input.ok) {
    rows.push({
      area: 'Run',
      name: input.command === 'inspect' ? (input.path ?? 'inspect') : input.command,
      check: 'Command',
      value: 'Failed',
      detail: 'Run the source command again for diagnostics.',
      state: 'failed',
    });
  }
  if (input.command === 'inspect') {
    rows.push(...inspections(input));
  } else if (input.command === 'preview') rows.push(...checks(input));
  else rows.push(...migrate(input));
}

export function collect(inputs: readonly unknown[]): {
  rows: Row[];
  deploymentId?: string | undefined;
} {
  const rows: Row[] = [];
  const ids = new Set<string>();
  for (const data of inputs) {
    const result = evidence.safeParse(data);
    if (!result.success)
      throw new Error('Expected inspect, migrate --dry-run or preview --check JSON');
    const input = result.data;
    if ('deploymentId' in input && input.deploymentId !== undefined) ids.add(input.deploymentId);
    const start = rows.length;
    append(rows, input);
    if (rows.length === start) throw new Error('The input contains no measured results');
  }
  if (ids.size > 1) throw new Error('Cannot combine different deployments in one report');
  return { rows, deploymentId: [...ids][0] };
}
