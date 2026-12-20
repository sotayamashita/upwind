import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseInspectRequest } from '../src/inspect/args.ts';
import { compareDelivery, readBaseline } from '../src/inspect/compare.ts';
import { projectDir } from './deploy/bundle.ts';

function saved(answers: unknown[]): string {
  const file = path.join(projectDir(), 'base.json');
  writeFileSync(file, JSON.stringify({ command: 'inspect', path: '/pricing', answers }));
  return file;
}

describe('comparing an inspection with a saved report', () => {
  const anonymous = { request: 'anonymous GET', edge: { decision: 'static-page' } };
  const browser = { request: 'browser navigation GET', edge: { decision: 'shell' } };

  it('matches by request and ignores deployment, timing and cache source', async () => {
    const baseline = await readBaseline(
      saved([browser, { ...anonymous, totalMs: 123 }]),
      '/pricing',
    );
    const before = baseline.get(anonymous.request);

    expect(compareDelivery(anonymous.request, before, 'passthrough')).toStrictEqual({
      request: anonymous.request,
      before: 'static-page',
      after: 'passthrough',
      status: 'changed',
    });
    expect(compareDelivery(anonymous.request, before, 'static-page').status).toBe('unchanged');
  });

  it('does not treat a failed or unfamiliar answer as unchanged', async () => {
    const baseline = await readBaseline(saved([{ error: 'timeout' }, browser]), '/pricing');

    expect(
      compareDelivery(anonymous.request, baseline.get(anonymous.request), 'shell').status,
    ).toBe('unknown');
    expect(compareDelivery(browser.request, 'shell', undefined).status).toBe('unknown');
    expect(compareDelivery(browser.request, 'future', 'future').status).toBe('unknown');
  });

  it.each([
    'static-page;src=kv, passthrough;reason=dynamic',
    'static-page;src=kv;m=6291575e,passthrough;reason=route-not-proved',
  ])('discards only an ambiguous decision from an older report: %s', async (raw) => {
    const edge = { decision: 'static-page', raw };
    const baseline = await readBaseline(saved([{ ...anonymous, edge }, browser]), '/pricing');

    expect(
      compareDelivery(anonymous.request, baseline.get(anonymous.request), 'static-page').status,
    ).toBe('unknown');
    expect(compareDelivery(browser.request, baseline.get(browser.request), 'shell').status).toBe(
      'unchanged',
    );
  });

  it('refuses unrelated or ambiguous reports', async () => {
    await expect(readBaseline(saved([browser]), '/other')).rejects.toThrow(/same path/u);
    await expect(readBaseline(saved([browser, browser]), '/pricing')).rejects.toThrow(/duplicate/u);
  });

  it('takes the report independently of the project directory', () => {
    expect(
      parseInspectRequest(['/pricing', 'app', '--compare', 'base.json', '--json']),
    ).toMatchObject({
      options: { compare: 'base.json', projectDir: path.resolve('app'), json: true },
    });
  });
});
