// The backup of the archive from the command line of the container (#106), also for the
// automatic ones:
//   node server/archive-cli.js backup  > backup.tar.gz
//   node server/archive-cli.js restore < backup.tar.gz
// With the users: whoever has this command line can already read everything.

import { resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Archive, ArchiveError } from './archive.js';
import { backup, restore } from './backup.js';

const USAGE = `Usage:
  archive-cli.js backup  > backup.tar.gz    every client, and the users
  archive-cli.js restore < backup.tar.gz    the clients that are missing; the users if there are none`;

export async function run(
  args: string[],
  archive: Archive,
  input: Readable,
  output: Writable,
  print: (line: string) => void,
): Promise<number> {
  const [command, ...rest] = args;
  if (rest.length > 0 || (command !== 'backup' && command !== 'restore')) {
    print(USAGE);
    return 2;
  }
  await archive.init();
  if (command === 'backup') {
    await pipeline(backup(archive, { users: true }), output);
    return 0;
  }
  try {
    const result = await restore(archive, input, { users: true });
    for (const name of result.restored) print(`Restored: ${name}`);
    for (const name of result.kept) print(`Already in the archive, left as it is: ${name}`);
    for (const name of result.damaged) print(`Damaged in the backup, not restored: ${name}`);
    if (result.users) print('Restored: the users');
    return result.damaged.length > 0 ? 1 : 0;
  } catch (error) {
    if (!(error instanceof ArchiveError)) throw error;
    print(`Not a backup of this app, or not whole (${error.code}): nothing was restored.`);
    return 1;
  }
}

if (process.argv[1]?.endsWith('archive-cli.js')) {
  const archive = new Archive(resolve(process.env.NCV_DATA_DIR ?? 'data'));
  // The messages apart from the backup, which goes to the standard output.
  process.exitCode = await run(process.argv.slice(2), archive, process.stdin, process.stdout, (l) =>
    console.error(l),
  );
}
