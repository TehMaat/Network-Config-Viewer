// The backup of the archive from the command line of the container (#106), also for the
// automatic ones:
//   node server/archive-cli.js backup  > backup.tar.gz
//   node server/archive-cli.js restore < backup.tar.gz
// With the users: whoever has this command line can already read them.
//
// An encrypted archive (#139) is saved as it is, without its password. A restore of an encrypted
// backup, or in an encrypted archive, needs it: with --password it is the first line of the
// input, before the backup, so that it is in no list of the processes.

import { resolve } from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Archive, ArchiveError } from './archive.js';
import { backup, restore } from './backup.js';
import { openKeyring } from './cipher.js';
import { archivePassword, SettingsError } from './settings.js';

const USAGE = `Usage:
  archive-cli.js backup  > backup.tar.gz    every client, and the users
  archive-cli.js restore < backup.tar.gz    the clients that are missing; the users if there are none
  archive-cli.js restore --password         the same, encrypted: the password (or the recovery
                                            key) on the first line of the input, then the backup`;

const MESSAGES: Record<string, string> = {
  'archive-closed': 'The archive is encrypted: use restore --password.',
  'archive-busy': 'The archive is being encrypted or decrypted: open the app and wait for the end.',
  'key-needed': 'The backup is encrypted: use restore --password.',
  'wrong-password': 'The password does not open the backup or the archive: nothing was restored.',
};
const MAX_PASSWORD_LINE = 1000;

/** The first line of the input, and what comes after it. */
async function firstLine(input: Readable): Promise<{ line: string; rest: Readable }> {
  const chunks = input[Symbol.asyncIterator]() as AsyncIterableIterator<Buffer | string>;
  let read = Buffer.alloc(0);
  while (!read.includes(10) && read.length <= MAX_PASSWORD_LINE) {
    const next = await chunks.next();
    if (next.done) break;
    read = Buffer.concat([read, Buffer.from(next.value)]);
  }
  const end = read.indexOf(10);
  const rest = async function* () {
    if (end >= 0) yield read.subarray(end + 1);
    yield* chunks;
  };
  const line = read.subarray(0, Math.max(end, 0)).toString('utf8').replace(/\r$/, '');
  return { line, rest: Readable.from(rest()) };
}

export async function run(
  args: string[],
  archive: Archive,
  input: Readable,
  output: Writable,
  print: (line: string) => void,
  /** The one in the file of the settings, when there is one. */
  fromFile: string | null = null,
): Promise<number> {
  const [command, option, ...rest] = args;
  const withPassword = command === 'restore' && option === '--password';
  if (
    rest.length > 0 ||
    (option !== undefined && !withPassword) ||
    (command !== 'backup' && command !== 'restore')
  ) {
    print(USAGE);
    return 2;
  }
  await archive.init();
  try {
    if (command === 'backup') {
      await pipeline(backup(archive, { users: true }), output);
      return 0;
    }
    const { line, rest: content } = withPassword
      ? await firstLine(input)
      : { line: '', rest: input };
    const { disk } = archive;
    const secrets = [line, fromFile].filter((s): s is string => Boolean(s));
    if (disk.ring) {
      for (const secret of secrets) {
        const key = disk.closed && (await openKeyring(disk.ring, secret));
        if (key) disk.useKey(key);
      }
      if (disk.closed && secrets.length > 0) throw new ArchiveError(400, 'wrong-password');
    }
    const result = await restore(archive, content, {
      users: true,
      ...(secrets.length > 0 ? { secret: async () => secrets[0]! } : {}),
    });
    for (const name of result.restored) print(`Restored: ${name}`);
    for (const name of result.kept) print(`Already in the archive, left as it is: ${name}`);
    for (const name of result.damaged) print(`Damaged in the backup, not restored: ${name}`);
    if (result.users) print('Restored: the users');
    return result.damaged.length > 0 ? 1 : 0;
  } catch (error) {
    if (!(error instanceof ArchiveError)) throw error;
    const message = MESSAGES[error.code];
    if (message) {
      print(message);
      return 1;
    }
    print(`Not a backup of this app, or not whole (${error.code}): nothing was restored.`);
    return 1;
  }
}

if (process.argv[1]?.endsWith('archive-cli.js')) {
  const archive = new Archive(resolve(process.env.NCV_DATA_DIR ?? 'data'));
  // The messages apart from the backup, which goes to the standard output.
  const print = (line: string) => console.error(line);
  const args = process.argv.slice(2);
  try {
    // A copy is made without the password, also when its file is not there.
    const password = args[0] === 'restore' ? archivePassword(process.env) : null;
    process.exitCode = await run(args, archive, process.stdin, process.stdout, print, password);
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error;
    print(error.message);
    process.exitCode = 1;
  }
}
