import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { collect } from '../src/report/evidence.ts';
import { historyHtml, historyMarkdown, historyOf } from '../src/report/history.ts';
import { compare, type Row, type Snapshot } from '../src/report/model.ts';
import { trendSchema } from '../src/report/trend.ts';
import { projectDir } from './deploy/bundle.ts';

function release(day: number, ...rows: Row[]): Snapshot {
  return {
    command: 'report',
    version: 1,
    createdAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
    commit: String(day).repeat(40),
    rows,
  };
}

function save(snapshot: Snapshot): string {
  const file = path.join(projectDir(), 'release.json');
  writeFileSync(file, JSON.stringify(snapshot));
  return file;
}

const page: Row = {
  area: 'Delivery',
  name: '/pricing',
  check: 'anonymous GET',
  state: 'ok',
  value: 'static-page',
  detail: '',
  nextCache: 'HIT',
};
const dynamic = { ...page, value: 'passthrough', nextCache: 'MISS' };

describe('history of saved reports', () => {
  it('orders the samples, compares matching requests and keeps the two cache layers separate', async () => {
    const first = release(1, page);
    const second = release(2, dynamic, { ...page, name: '/blog', nextCache: 'unknown' });
    const last = release(
      3,
      { ...page, check: 'browser navigation GET' },
      { ...page, name: '/other' },
    );
    const series = await historyOf([save(second), save(first)], last);

    expect(series.map((point) => point.commit)).toStrictEqual([
      first.commit,
      second.commit,
      last.commit,
    ]);
    expect(series[1]).toMatchObject({ deliveries: 2, passthrough: 1, hits: 0, cacheAnswers: 1 });
    expect(series[1]?.changes).toMatchObject([
      { name: '/pricing', check: page.check, review: true, change: 'static-page → passthrough' },
      { name: '/pricing', review: true, change: 'HIT → MISS' },
    ]);
    expect(series[2]?.changes).toStrictEqual([]);
    expect(series.map((point) => trendSchema.parse(point))).toStrictEqual(series);
    expect(historyHtml(series)).toContain('1 / 2');
    expect(historyMarkdown(series)).toContain('0 / 1');
  });

  it('leaves absent and unknown measurements out of the ratios', async () => {
    const empty = release(2, { ...page, state: 'unknown', value: 'unknown', nextCache: 'unknown' });
    const series = await historyOf([save(release(1, page)), save(empty)], release(3, dynamic));

    expect(series[1]).toMatchObject({ deliveries: 0, cacheAnswers: 0, changes: [] });
    expect(series[2]?.changes).toStrictEqual([]);
    expect(historyHtml(series)).not.toContain('0 / 0');
    expect(historyMarkdown(series)).toMatch(/—|&#8212;/u);
    await expect(historyOf([], empty)).resolves.toStrictEqual([]);
    expect(historyHtml([])).toBe('');
    expect(historyMarkdown([])).toBe('');
  });

  it('flags an inspection that stops responding without pairing unrelated requests', async () => {
    const { rows } = collect([
      { command: 'inspect', path: page.name, ok: false, answers: [{ error: 'timeout' }] },
    ]);
    const series = await historyOf(
      [save(release(1, page)), save(release(2, ...rows))],
      release(3, ...rows),
    );

    expect(series[1]?.changes).toContainEqual(
      expect.objectContaining({ name: page.name, change: 'New failure', review: true }),
    );
    expect(series[2]?.changes).toStrictEqual([]);
  });

  it('keeps HTTP error headers and flags a failure after an unknown baseline', async () => {
    const baseline = release(1, { ...page, state: 'unknown', value: 'unknown' });
    const before = compare(release(2, page), baseline);
    const { rows } = collect([
      {
        command: 'inspect',
        ok: false,
        path: page.name,
        answers: [
          {
            request: page.check,
            status: 500,
            edge: { decision: 'passthrough' },
            nextCache: 'MISS',
          },
          { error: 'No answer' },
        ],
      },
    ]);
    const series = await historyOf([save(before)], release(3, ...rows));

    expect(series[1]).toMatchObject({
      deliveries: 1,
      passthrough: 1,
      cacheAnswers: 1,
      hits: 0,
      failures: 3,
      changes: [
        { change: 'static-page → passthrough', review: true },
        { change: 'HIT → MISS', review: true },
        { change: 'New failure', review: true },
      ],
    });
  });

  it('rejects ambiguous time order, future snapshots and duplicate rows', async () => {
    const current = release(4, page);

    const first = save(release(1, page));
    const same = save(release(1, dynamic));
    const future = save(release(5, page));
    const duplicate = save(release(1, page, page));

    await expect(historyOf([first, same], current)).rejects.toThrow(/time/u);
    await expect(historyOf([future], current)).rejects.toThrow(/time/u);
    await expect(historyOf([duplicate], current)).rejects.toThrow(/Duplicate/u);
  });

  it('escapes hostile route and commit text in both views', async () => {
    const name = '/<img src=x>|[click](https://example.org)\n## header';
    const before = { ...release(1, { ...page, name }), commit: '<script>' };
    const series = await historyOf([save(before)], release(2, { ...dynamic, name }));
    for (const output of [historyHtml(series), historyMarkdown(series)]) {
      expect(output).not.toMatch(/<img|<script>/u);
    }

    expect(historyMarkdown(series)).not.toMatch(/\[click\]\(|\n## header/u);
  });

  it('compares whole Functions only and flags a new failed check separately', async () => {
    const bundle = { ...page, area: 'Size', name: 'app', check: 'Function', value: '100' };
    const moduleRow = { ...bundle, check: 'Module chunk.js', value: '80' };
    const before = release(1, page, bundle, moduleRow);
    const now = release(2, { ...page, state: 'failed' }, { ...bundle, value: '130' }, moduleRow);
    const series = await historyOf([save(before)], now);

    expect(series[1]).toMatchObject({
      bytes: 130,
      failures: 1,
      changes: [
        { change: 'New failure', review: true },
        { change: '+30 bytes', review: true },
      ],
    });
    expect(historyHtml(series)).toContain('max="130" value="100"');
    expect(historyHtml(series)).toContain('<dt>Function bytes</dt>');
  });

  it('rejects invalid byte counts before rendering', async () => {
    const bad = { ...page, area: 'Size', name: 'app', check: 'Function', value: '-1' };
    const first = save(release(1, page));

    await expect(historyOf([first], release(2, bad))).rejects.toThrow(/byte/u);
  });
});
