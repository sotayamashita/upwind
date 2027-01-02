import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function prepareLocalStorage(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  try {
    // The CLI can write a development key before the adapter ever runs.
    await writeFile(path.join(directory, '.gitignore'), '*\n', { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}
