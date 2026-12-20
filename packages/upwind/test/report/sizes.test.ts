import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { sizeRows } from '../../src/report/sizes.ts';
import { projectDir } from '../deploy/bundle.ts';

function build(data: unknown) {
  const dir = projectDir();
  writeFileSync(path.join(dir, '.arkor/dependencies.json'), JSON.stringify(data));
  return dir;
}
const app = {
  size: { bytes: 15, gzipBytes: 5 },
  modules: [
    { name: 'lib/a.js', bytes: 10 },
    { name: 'b.js', bytes: 5 },
  ],
  packages: ['/private/secret'],
};

describe('report sizes', () => {
  it('allows timestamps in relative module names', async () => {
    const name = 'data/2024-01-01T10:00:00.json';
    const rows = await sizeRows(build({ app: { ...app, modules: [{ name, bytes: 15 }] } }));

    expect(rows).toContainEqual(expect.objectContaining({ check: `Module ${name}` }));
  });

  it('reports every Function and module by its stable key, excluding the split plan and source paths', async () => {
    const rows = await sizeRows(
      build({ app, plan: {}, middleware: { size: { bytes: 3 }, modules: [] } }),
    );

    expect(rows.map(({ area, name, check, value }) => [area, name, check, value])).toStrictEqual([
      ['Size', 'app', 'Function', '15'],
      ['Size', 'app', 'Module lib/a.js', '10'],
      ['Size', 'app', 'Module b.js', '5'],
      ['Size', 'middleware', 'Function', '3'],
    ]);
    expect(JSON.stringify(rows)).not.toContain('secret');
  });

  it('rejects malformed, duplicate or unsafe evidence without echoing the data', async () => {
    for (const data of [
      {},
      { app: { ...app, size: { bytes: -1 } } },
      { app: { ...app, modules: [{ name: '../secret', bytes: 5 }] } },
      { app: { ...app, modules: [{ name: 'https://example.org/?token=private', bytes: 5 }] } },
      { app: { ...app, modules: [{ name: '/private/secret', bytes: 5 }] } },
      { app: { ...app, modules: [...app.modules, ...app.modules] } },
    ]) {
      await expect(sizeRows(build(data))).rejects.toThrow(/^Invalid \.arkor\/dependencies\.json$/u);
    }
  });
});
