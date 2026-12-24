// What is read over SSH from every brand (#110) is what the app reads from the files: the same
// device as its sample, with its shows. The device is the fake one of the server.

import { afterAll, describe, expect, it } from 'vitest';
import { readDevice } from '../../server/src/live/ssh';
import { BRANDS } from '../../server/test/brands';
import { fakeDevice } from '../../server/test/fake-device';
import { analyzeText, buildModel, liveKindOf, modelHints, readShowFile, splitLines } from '../src';
import { readSampleText } from './helpers';

const open: { close(): Promise<void> }[] = [];
afterAll(() => Promise.all(open.map((d) => d.close())));

const modelOf = (text: string) => {
  const { tree, detection } = analyzeText(text);
  const lines = splitLines(text);
  const model = buildModel(lines, tree, modelHints(detection));
  return { detection, model, unknown: model?.coverage.unknownLines.map((l) => lines[l - 1]) };
};
/** The device without the lines it comes from. */
const plain = (value: unknown) =>
  JSON.stringify(value, (key, v: unknown) =>
    ['lines', 'line', 'coverage', 'evidence', 'source', 'src', 'refs'].includes(key)
      ? undefined
      : v,
  );

describe('a device read over SSH', () => {
  it.each(BRANDS.map((b) => [b.kind, b.name, b] as const))('%s: %s', async (kind, name, brand) => {
    const fake = await fakeDevice(brand.options);
    open.push(fake);
    const { enable } = brand.options;
    const { log } = await readDevice(
      { host: '127.0.0.1', port: fake.port, kind, hostKey: fake.fingerprint },
      { user: fake.user, password: fake.password, ...(enable ? { enable } : {}) },
      { allowLoopback: true, times: { settle: 40 } },
    );
    const text = log.toString('utf8');
    const read = modelOf(text);
    const { outputs } = readShowFile(splitLines(text));
    expect(outputs.filter((o) => !o.read).map((o) => o.command)).toEqual([]);
    if (kind === 'unifi') {
      expect(read.detection.kind.value).toBe('show');
      expect(read.detection.hostname?.value).toBe(name);
      return;
    }
    expect(read.detection.kind.value).toBe('config');
    expect(liveKindOf(read.detection.os?.value)).toBe(kind);
    const file = modelOf(readSampleText(brand.config));
    expect(read.detection.hostname?.value).toBe(file.detection.hostname?.value);
    expect(read.detection.os?.value).toBe(file.detection.os?.value);
    expect(read.model!.interfaces.length).toBe(file.model!.interfaces.length);
    expect(plain(read.model!.contexts)).toBe(plain(file.model!.contexts));
    expect(plain(read.model!.interfaces)).toBe(plain(file.model!.interfaces));
    expect(read.unknown).toEqual(file.unknown);
  });
});
