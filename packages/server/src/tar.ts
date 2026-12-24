// The tar format, only what the backups of the archive need (#106): files with short names, one
// after the other, without holding them in memory. Any "tar" program can read them.

const BLOCK = 512;

export class TarError extends Error {}

export interface TarFile {
  name: string;
  size: number;
}

/** The header of a file: 512 bytes, names of at most 100 characters. */
export function tarHeader(name: string, size: number, mtime: Date): Buffer {
  const block = Buffer.alloc(BLOCK);
  if (Buffer.byteLength(name) > 100) throw new TarError('name too long');
  const octal = (value: number, at: number, length: number) =>
    block.write(
      `${Math.floor(value)
        .toString(8)
        .padStart(length - 1, '0')}\0`,
      at,
      'ascii',
    );
  block.write(name, 0, 'utf8');
  octal(0o600, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(Math.max(0, mtime.getTime() / 1000), 136, 12);
  block.write('        ', 148, 'ascii');
  block.write('0', 156, 'ascii');
  block.write('ustar\u000000', 257, 'ascii');
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return block;
}

export const tarPadding = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);
export const TAR_END = Buffer.alloc(BLOCK * 2);

function readHeader(block: Buffer): TarFile | null {
  if (block.every((byte) => byte === 0)) return null;
  const sum = Number.parseInt(block.toString('ascii', 148, 156), 8);
  const blank = Buffer.from(block);
  blank.write('        ', 148, 'ascii');
  if (blank.reduce((total, byte) => total + byte, 0) !== sum) throw new TarError('damaged');
  const text = (at: number, length: number) =>
    block.toString('utf8', at, at + length).split('\0')[0]!;
  const type = text(156, 1);
  const size = Number.parseInt(text(124, 12), 8);
  if (!Number.isSafeInteger(size) || size < 0) throw new TarError('damaged');
  // Only files, with the names written whole: this is what a backup has.
  if ((type !== '0' && type !== '') || text(345, 155) !== '') throw new TarError('not a backup');
  return { name: text(0, 100), size };
}

/**
 * Reads a tar as it arrives: for every file, "open" gives who receives its bytes, or null to
 * pass over it.
 */
export async function readTarStream(
  input: AsyncIterable<Buffer>,
  open: (file: TarFile) => Promise<{
    write(bytes: Buffer): Promise<void>;
    end(): Promise<void>;
  } | null>,
): Promise<void> {
  let rest: Buffer = Buffer.alloc(0);
  let sink: Awaited<ReturnType<typeof open>> = null;
  let missing = 0;
  let padding = 0;
  let ended = false;
  for await (const chunk of input) {
    // After the end only zeros: read to the last byte, so that the gzip is checked too.
    if (ended) continue;
    rest = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk;
    for (;;) {
      if (missing > 0) {
        if (rest.length === 0) break;
        const part = rest.subarray(0, missing);
        await sink?.write(part);
        missing -= part.length;
        rest = rest.subarray(part.length);
        if (missing > 0) break;
        await sink?.end();
        sink = null;
      }
      if (padding > 0) {
        if (rest.length < padding) break;
        rest = rest.subarray(padding);
        padding = 0;
      }
      if (rest.length < BLOCK) break;
      const file = readHeader(rest.subarray(0, BLOCK));
      rest = rest.subarray(BLOCK);
      if (!file) {
        ended = true;
        break;
      }
      sink = await open(file);
      missing = file.size;
      padding = tarPadding(file.size).length;
      if (missing === 0) {
        await sink?.end();
        sink = null;
      }
    }
  }
  if (!ended) throw new TarError('cut');
}
