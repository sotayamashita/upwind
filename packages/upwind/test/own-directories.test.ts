import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { projectAuthSecret } from '../src/auth/secret.ts';

const execute = promisify(execFile);

describe('local storage', () => {
  it('keeps the development key out of Git even before Next.js starts and after a storage reset', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'upwind-key-'));
    const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' };
    try {
      await execute('git', ['init', '--quiet'], { cwd, env });
      const check = async (): Promise<void> => {
        await expect(projectAuthSecret(cwd)).resolves.toBeTypeOf('string');
        const { stdout } = await execute('git', ['ls-files', '--others', '--exclude-standard'], {
          cwd,
          env,
        });
        expect(stdout).toBe('');
      };
      await check();
      await rm(path.join(cwd, '.upwind'), { recursive: true });
      await check();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
