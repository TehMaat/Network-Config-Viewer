// What is read over SSH from every brand (#110) is what the app reads from the files: the same
// device as its sample, with its shows. The device is the fake one of the server.

import { afterAll, describe, expect, it } from 'vitest';
import { CENTRAL_CLOUD } from '../../server/src/live/devices';
import { read } from '../../server/src/live/read';
import { readDevice } from '../../server/src/live/ssh';
import { BRANDS } from '../../server/test/brands';
import { fakeApi, selfSigned } from '../../server/test/fake-api';
import { central, SECRET } from '../../server/test/fake-central';
import { fakeDevice } from '../../server/test/fake-device';
import { analyzeText, buildModel, liveKindOf, modelHints, readShowFile, splitLines } from '../src';
import { readSampleText } from './helpers';

const open: { close(): Promise<unknown> }[] = [];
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

// Aruba Central (#120) gives the same text, without the terminal; an access point writes its command
// and the time above it.
describe('a device read with Aruba Central', () => {
  it('is the one of its files', async () => {
    const certificate = selfSigned('*.api.central.arubanetworks.com', CENTRAL_CLOUD.token);
    const fake = await fakeApi(central(), { certificate });
    open.push(fake);
    const logs = new Map<string, string>();
    await read(
      {
        id: 'd1',
        name: 'Central',
        host: CENTRAL_CLOUD.hosts[0]!,
        port: 443,
        kind: 'aruba-central',
      },
      SECRET,
      {
        allowLoopback: true,
        times: { settle: 2, pace: 0 },
        cloud: { address: '127.0.0.1', port: fake.port, ca: certificate.cert },
      },
      (file) => Promise.resolve(void logs.set(file.name, file.data.toString('utf8'))),
    );
    for (const [name, log] of [
      ['SW-ST-ACC1', 'SW-ST-ACC1'],
      ['SW-BR4-ACC', 'SW-BR4-ACC'],
      ['AP-BR5-01', 'IAP-BR5'],
    ] as const) {
      const text = logs.get(log)!;
      const got = modelOf(text);
      const file = modelOf(readSampleText(BRANDS.find((b) => b.name === name)!.config));
      expect(got.detection.os?.value, name).toBe(file.detection.os?.value);
      expect(got.detection.hostname?.value).toBe(file.detection.hostname?.value);
      expect(got.detection.version?.value).toBeTruthy();
      expect(plain(got.model!.interfaces)).toBe(plain(file.model!.interfaces));
      expect(plain(got.model!.contexts)).toBe(plain(file.model!.contexts));
      expect(plain(got.model!.wireless)).toBe(plain(file.model!.wireless));
      expect(got.unknown).toEqual(file.unknown);
      const { outputs } = readShowFile(splitLines(text));
      expect(outputs.filter((o) => !o.read).map((o) => o.command)).toEqual([]);
    }
  });
});
