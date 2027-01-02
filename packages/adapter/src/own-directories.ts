import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The directories Upwind keeps in a project, `.arkor/` for the bundle a build writes and `.upwind/`
 * for this machine's local storage, each with a `.gitignore` of its own that leaves out all it holds.
 *
 * Git is the least of it. Tailwind CSS looks for class names in every file of a project that Git
 * would not leave out. In a project that listed neither directory, each build read the bundle of the
 * one before it, which is megabytes, and put words of it into the stylesheet: classes that no page
 * uses, and that the first build did not have. Under `upwind dev`, a value written to the local KV
 * or R2 was a source that had changed: its words became classes too, and each open page was sent
 * the stylesheet again. ripgrep, which editors and coding agents search with, goes by these files
 * as well.
 */
const OWN_DIRECTORIES = ['.arkor', '.upwind'];

const LEAVE_ALL_OUT = `# Written by Upwind. Nothing in this directory is part of the project's source.
*
`;

async function ignoreContents(directory: string): Promise<void> {
  try {
    // Rewriting an existing file would wake watchers and replace local exceptions.
    await writeFile(path.join(directory, '.gitignore'), LEAVE_ALL_OUT, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

export async function prepareOutputDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await ignoreContents(directory);
}

/** Cover output from earlier versions before the app is compiled. */
export async function leaveOwnDirectoriesOut(projectDir: string): Promise<void> {
  await Promise.all(
    OWN_DIRECTORIES.map(async (name) => {
      try {
        await ignoreContents(path.join(projectDir, name));
      } catch {
        // A missing or read-only directory need not prevent compilation.
      }
    }),
  );
}

/** The build's own directory, emptied: what this build writes is all that is ever in it. */
export async function emptied(directory: string): Promise<string> {
  await rm(directory, { recursive: true, force: true });
  await prepareOutputDirectory(directory);
  return directory;
}
