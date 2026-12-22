import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { backupSources, bson, buildBackup } from './unifi-backup.mjs';

// The UniFi backups of the samples must always be their sources as they are: after a change to
// a source in samples/unifi-sorgenti, they are made again with "node scripts/unifi-backup.mjs".

describe('the UniFi backups of the samples', () => {
  it('are the files made from their sources, byte for byte', () => {
    const sources = backupSources();
    expect(sources.length).toBeGreaterThan(0);
    for (const { source, target } of sources) {
      expect(new Uint8Array(readFileSync(target)), target).toEqual(buildBackup(source));
    }
  });

  it('writes BSON as the specification says', () => {
    expect([...bson({ a: 1 })]).toEqual([12, 0, 0, 0, 0x10, 97, 0, 1, 0, 0, 0, 0]);
    expect([...bson({ s: 'x' })]).toEqual([14, 0, 0, 0, 0x02, 115, 0, 2, 0, 0, 0, 120, 0, 0]);
  });
});
