import { DECISIONS } from '../inspect/answer.ts';
import { compareDelivery } from '../inspect/compare.ts';
import { escapeHtml, escapeMarkdown } from './escape.ts';
import { indexed, readSnapshot, type Row, type Snapshot } from './model.ts';
import type { Trend } from './trend.ts';

const CACHE_STATUSES = new Set(['HIT', 'MISS', 'REVALIDATED', 'STALE']);
const STORED = new Set(['segment', 'shell', 'static', 'static-page']);

function cache(row: Row): string | undefined {
  const status = row.nextCache?.toUpperCase();
  return status !== undefined && CACHE_STATUSES.has(status) ? status : undefined;
}

function delivery(point: Trend, row: Row, old: Row | undefined): void {
  const { name, check, value } = row;
  const { before, after, status } = compareDelivery(check, old?.value, value);
  if (after !== 'unknown') {
    point.deliveries += 1;
    if (after === 'passthrough') point.passthrough += 1;
  }
  if (status === 'changed') {
    point.changes.push({
      name,
      check,
      change: `${before} → ${after}`,
      review: STORED.has(before) && after === 'passthrough',
    });
  }
  const now = cache(row);
  if (now === undefined) return;
  point.cacheAnswers += 1;
  if (now === 'HIT') point.hits += 1;
  const prior = old === undefined ? undefined : cache(old);
  if (prior !== undefined && prior !== now)
    point.changes.push({
      name,
      check: `${check} · Next.js cache`,
      change: `${prior} → ${now}`,
      review: prior === 'HIT',
    });
}

function bytes(value: string): number {
  const n = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(n))
    throw new Error('Expected an integer byte count in report history');
  return n;
}

function weigh(point: Trend, row: Row, old: Row | undefined): void {
  const size = bytes(row.value);
  point.bytes = (point.bytes ?? 0) + size;
  if (!Number.isSafeInteger(point.bytes)) throw new TypeError('Invalid total byte count');
  if (old === undefined || old.state === 'unknown' || old.state === 'failed') return;
  const delta = size - bytes(old.value);
  if (delta !== 0)
    point.changes.push({
      name: row.name,
      check: row.check,
      change: `${delta > 0 ? '+' : ''}${delta} bytes`,
      review: delta > 0,
    });
}

function wasPassing(row: Row | undefined): boolean {
  if (row === undefined || row.state === 'failed') return false;
  // --compare can mark a known delivery unknown when its baseline was unknown.
  return (
    row.state !== 'unknown' || (row.area === 'Delivery' && Object.hasOwn(DECISIONS, row.value))
  );
}

function lostResponse(row: Row, previous: Map<string, Row>, rows: readonly Row[]): boolean {
  if (row.area !== 'Run' || !row.name.startsWith('/')) return false;
  if (
    rows.some((item) => {
      return (
        item.area === 'Delivery' &&
        item.name === row.name &&
        item.state === 'failed' &&
        Object.hasOwn(DECISIONS, item.value)
      );
    })
  )
    return false;
  for (const prior of previous.values()) {
    if (prior.area === 'Delivery' && prior.name === row.name && wasPassing(prior)) return true;
  }
  return false;
}

function sample(snapshot: Snapshot, previous: Map<string, Row>): Trend {
  const { createdAt, commit } = snapshot;
  const point: Trend = {
    createdAt,
    commit,
    deliveries: 0,
    passthrough: 0,
    hits: 0,
    cacheAnswers: 0,
    failures: 0,
    bytes: null,
    changes: [],
  };
  for (const [key, row] of indexed(snapshot.rows)) {
    const old = previous.get(key);
    const { name, check, state, area } = row;
    // HTTP errors can still carry both delivery and cache headers.
    if (area === 'Delivery') delivery(point, row, old);
    if (state === 'failed') {
      point.failures += 1;
      if (wasPassing(old) || (old === undefined && lostResponse(row, previous, snapshot.rows)))
        point.changes.push({ name, check, change: 'New failure', review: true });
      continue;
    }
    if (area === 'Size' && check === 'Function' && state !== 'unknown') weigh(point, row, old);
  }
  return point;
}

export async function historyOf(files: readonly string[], current: Snapshot): Promise<Trend[]> {
  if (files.length === 0) return [];
  const snapshots = await Promise.all(files.map((file) => readSnapshot(file)));
  snapshots.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  snapshots.push(current);
  return snapshots.map((snapshot, i) => {
    const prior = snapshots[i - 1];
    if (prior !== undefined && Date.parse(prior.createdAt) >= Date.parse(snapshot.createdAt))
      throw new Error('Use distinct report timestamps earlier than the current report');
    return sample(snapshot, indexed(prior?.rows ?? []));
  });
}

export const SHORT_COMMIT = 10;
const COLUMNS = [
  'Captured (UTC)',
  'Commit',
  'To Function',
  'Next.js hits',
  'Function bytes',
  'Failed checks',
];
const FOOTNOTE =
  'Counts cover measured requests only. A dash means no measurement. Changes compare matching checks in adjacent reports.';

function ratio(count: number, total: number): string {
  return total === 0 ? '—' : `${count} / ${total}`;
}
function fields(point: Trend): string[] {
  return [
    point.createdAt,
    point.commit?.slice(0, SHORT_COMMIT) ?? '—',
    ratio(point.passthrough, point.deliveries),
    ratio(point.hits, point.cacheAnswers),
    point.bytes?.toLocaleString('en-US') ?? '—',
    String(point.failures),
  ];
}
function description(item: Trend['changes'][number]): string {
  return `${item.name} · ${item.check} · ${item.change}`;
}

export function historyMarkdown(history: readonly Trend[]): string {
  if (history.length === 0) return '';
  const rows = history.map((point) => {
    return `| ${fields(point)
      .map((value) => escapeMarkdown(value))
      .join(' | ')} |`;
  });
  const changes = history.flatMap((point) => {
    return point.changes.map(
      (item) =>
        `- ${item.review ? '**Review** ' : ''}${escapeMarkdown(point.createdAt)} · ${escapeMarkdown(description(item))}`,
    );
  });
  return [
    '## History',
    '',
    FOOTNOTE,
    '',
    `| ${COLUMNS.join(' | ')} |`,
    `|${' --- |'.repeat(COLUMNS.length)}`,
    ...rows,
    '',
    ...changes,
  ].join('\n');
}

function meter(value: number, total: number): string {
  return total === 0
    ? ''
    : `<meter aria-hidden="true" min="0" max="${total}" value="${value}"></meter>`;
}

function historyRow(point: Trend, peak: number): string {
  const cells = fields(point).map((value) => escapeHtml(value));
  const meters = [
    '',
    '',
    meter(point.passthrough, point.deliveries),
    meter(point.hits, point.cacheAnswers),
    point.bytes === null ? '' : meter(point.bytes, peak),
    '',
  ];
  const data = cells
    .map((value, i) => `<div><dt>${COLUMNS[i]}</dt><dd>${value}${meters[i]}</dd></div>`)
    .join('');
  const changes = point.changes
    .map(
      (item) =>
        `<li>${item.review ? '<strong>Review</strong> ' : ''}${escapeHtml(description(item))}</li>`,
    )
    .join('');
  const notes = changes === '' ? '' : `<ul>${changes}</ul>`;
  return `<li><dl>${data}</dl>${notes}</li>`;
}

export function historyHtml(history: readonly Trend[]): string {
  if (history.length === 0) return '';
  let peak = 0;
  for (const point of history) peak = Math.max(peak, point.bytes ?? 0);
  const entries = history.map((point) => historyRow(point, peak)).join('');
  return `<section class="report-history"><style>
.report-history{margin-block:2rem}
.report-history ol{margin:0;padding:0;list-style:none;background:white;border:1px solid #dedede;border-radius:10px}
.report-history ol>li{padding:16px;border-top:1px solid #e8e8e8}
.report-history ol>li:first-child{border:0}
.report-history dl{display:grid;gap:12px;grid-template-columns:1.8fr repeat(5,1fr);margin:0;font-variant-numeric:tabular-nums}
.report-history dt{font-size:13px;color:#606060}
.report-history dd{margin:0;overflow-wrap:anywhere}
.report-history meter{display:block;width:100%;accent-color:#444}
.report-history meter::-webkit-meter-optimum-value{background:#444}
.report-history ul{padding-left:1.25rem;margin:.6rem 0 0;overflow-wrap:anywhere}
.report-history strong{color:#9a3422;display:inline}
@media(max-width:900px){.report-history dl{grid-template-columns:repeat(2,1fr)}}
</style><h2>History</h2><p>${FOOTNOTE}</p><ol>${entries}</ol></section>`;
}
