// The port that changes when a cable is unplugged (#127): the state of the ports as the server
// takes it from every device, with the names of the configuration, and how the right one is found.

import { afterAll, describe, expect, it } from 'vitest';
import { canWatch, DEVICE_KINDS, isApi, recipeOf } from '../../server/src/live/commands';
import type { Device } from '../../server/src/live/devices';
import { watch } from '../../server/src/live/read';
import type { Credentials, Watched } from '../../server/src/live/ssh';
import { BRANDS } from '../../server/test/brands';
import { fakeApi, type Answer, type Asked } from '../../server/test/fake-api';
import { fakeDevice, outputsOf, type FakeOptions } from '../../server/test/fake-device';
import { envelope, fortigate, STATE, TOKEN } from '../../server/test/fake-fortinet';
import { application, omadaController } from '../../server/test/fake-omada';
import { unifiConsole, withKey } from '../../server/test/fake-unifi';
import {
  analyzeText,
  buildModel,
  canWatchPorts,
  knownLinks,
  likelyPort,
  LIVE_KINDS,
  modelHints,
  NEW_WATCH,
  nextSocket,
  readPortLinks,
  seePorts,
  splitLines,
  type PortLink,
} from '../src';
import { readSampleText } from './helpers';

const open: { close(): Promise<unknown> }[] = [];
afterAll(() => Promise.all(open.map((d) => d.close())));

const modelOf = (path: string) => {
  const text = readSampleText(path);
  const { tree, detection } = analyzeText(text);
  const model = buildModel(splitLines(text), tree, modelHints(detection))!;
  return { hostname: model.hostname!, model };
};

/** What is seen the first time, and what the device was sent. */
async function firstLook(device: Omit<Device, 'id' | 'name' | 'host'>, credentials: Credentials) {
  const abort = new AbortController();
  let first: Watched | undefined;
  const why = await watch(
    { id: 'd1', name: 'Apparato', host: '127.0.0.1', ...device },
    credentials,
    { allowLoopback: true, times: { settle: 40, every: 5 }, signal: abort.signal },
    (now) => {
      first ??= now;
      abort.abort();
    },
  ).catch((e: unknown) => e);
  if (!first) throw why;
  return first;
}

describe('the ports of a device', () => {
  it('are followed on the same devices by the page and by the server', () => {
    expect(LIVE_KINDS.filter(canWatchPorts).sort()).toEqual(
      [...DEVICE_KINDS].filter(canWatch).sort(),
    );
  });

  // The devices of Cisco have a test of their own on the server, and no brand here.
  const cisco = (
    [
      ['cisco-ios', 'SW-BR1-ACC', 'cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt'],
      ['cisco-nxos', 'SW-DC-NX1', 'cisco-nxos/sw-dc-nx1-n93180-nxos-10.3.txt'],
      ['cisco-sb', 'SW-BR3-ACC', 'cisco-sb/sw-br3-acc-cbs350-48p-3.4-stack.txt'],
      ['cisco-asa', 'FW-BR4', 'cisco-asa/fw-br4-asa5508-9.16.txt'],
    ] as const
  ).map(([kind, prompt, config]) => {
    const outputs = outputsOf(readSampleText(`show/${prompt.toLowerCase()}_sessione.txt`), prompt);
    return { kind, name: prompt, config, options: { prompt, outputs } };
  });
  const brands = [...cisco, ...BRANDS].filter(
    (b) => canWatch(b.kind) && recipeOf(b.kind).ports! in b.options.outputs,
  );
  it('have a sample for every system', () => {
    const missing = DEVICE_KINDS.filter((k) => canWatch(k) && !isApi(k));
    expect(missing.filter((k) => !brands.some((b) => b.kind === k))).toEqual([]);
  });
  it.each(brands.map((b) => [b.kind, b.name, b] as const))(
    '%s: %s has them with the names of its configuration',
    async (kind, _name, brand) => {
      const fake = await fakeDevice(brand.options);
      open.push(fake);
      const { enable } = brand.options as FakeOptions;
      const links = readPortLinks(
        await firstLook(
          { port: fake.port, kind, hostKey: fake.fingerprint },
          { user: fake.user, password: fake.password, ...(enable ? { enable } : {}) },
        ),
      );
      const known = knownLinks(links, [modelOf(brand.config)]);
      expect(known.missing).toEqual([]);
      expect(known.links.length).toBeGreaterThan(1);
      expect(known.links.some((l) => l.up)).toBe(true);
    },
  );

  const api = async (answer: (asked: Asked) => Answer) => {
    const fake = await fakeApi(answer);
    open.push(fake);
    return { port: fake.port, hostKey: fake.fingerprint };
  };
  const portsOf = (links: PortLink[], device: string) =>
    links.filter((l) => l.device === device).map((l) => l.port);

  it('come from the API of a FortiGate, with those of its FortiSwitches', async () => {
    const path = '/api/v2/monitor/switch-controller/managed-switch/status';
    const ports = [
      { interface: 'port1', status: 'up', speed: 1000 },
      { interface: 'port2', status: 'down' },
    ];
    const switches = [{ serial: 'S124ESEMPIO00001', name: 'FSW-BR2', status: 'Connected', ports }];
    const where = await api(
      fortigate((asked) => (asked.path === path ? { body: envelope(path, switches) } : undefined)),
    );
    const links = readPortLinks(
      await firstLook({ ...where, kind: 'fortigate-api' }, { user: '', password: TOKEN }),
    );
    expect(portsOf(links, 'FGT-BR2').length).toBeGreaterThan(3);
    expect(links.filter((l) => l.device === 'FSW-BR2')).toEqual([
      { device: 'FSW-BR2', port: 'port1', up: true },
      { device: 'FSW-BR2', port: 'port2', up: false },
    ]);
    expect(STATE.size).toBeGreaterThan(0);
  });

  it('come from UniFi and from Omada for all their switches, without the rest', async () => {
    const unifi = await firstLook({ ...(await api(unifiConsole())), kind: 'unifi-api' }, withKey);
    const omada = await firstLook(
      { ...(await api(omadaController())), kind: 'omada-api' },
      application,
    );
    for (const [watched, prefix] of [
      [unifi, 'UCG-BR11'],
      [omada, 'SW-BR13'],
    ] as const) {
      const links = readPortLinks(watched);
      expect(links.length).toBeGreaterThan(4);
      expect(links.some((l) => l.up) && links.some((l) => !l.up)).toBe(true);
      expect(
        links.some((l) => l.device.startsWith(prefix)),
        prefix,
      ).toBe(true);
      expect(links.every((l) => /^Port \d/.test(l.port))).toBe(true);
      expect(JSON.stringify(watched)).not.toMatch(/passw|x_|psk|secret/i);
    }
  });
});

describe('the devices of the client', () => {
  const device = modelOf('cisco-ios/sw-br1-acc-c2960x-ios-15.2-stack.txt');
  const link = (name: string, port: string): PortLink => ({ device: name, port, up: true });

  it('are found by their names, also when the prompt cuts a long one', () => {
    const long = { ...device, hostname: 'SW-STABILIMENTO-PIANO-TERRA' };
    const cut = 'SW-STABILIMENTO-PIAN';
    expect(knownLinks([link(cut, 'Gi1/0/1')], [device, long])).toEqual({
      links: [{ device: long.hostname, port: 'GigabitEthernet1/0/1', up: true }],
      missing: [],
    });
    const twin = { ...device, hostname: 'SW-STABILIMENTO-PIANO-PRIMO' };
    expect(knownLinks([link(cut, 'Gi1/0/1')], [long, twin])).toEqual({ links: [], missing: [cut] });
    expect(knownLinks([link('SW-BR1', 'Gi1/0/1')], [device]).missing).toEqual(['SW-BR1']);
  });

  it('have only ports with a cable', () => {
    const links = [link('sw-br1-acc', 'Vlan1'), link('sw-br1-acc', 'Po1'), link('sw-br1-acc', 'x')];
    expect(knownLinks(links, [device])).toEqual({ links: [], missing: [] });
  });
});

describe('the port of a cable', () => {
  const at = (up: Record<string, boolean>) =>
    Object.entries(up).map(([port, on]) => ({ device: 'SW-1', port, up: on }));
  const ALL = { a: true, b: true, c: true };

  it('is the one that changes; what was already so is no news', () => {
    let watched = seePorts(NEW_WATCH, at({ ...ALL, d: false }), 1);
    expect(watched.changes).toEqual([]);
    watched = seePorts(watched, at({ ...ALL, b: false, d: false }), 2);
    expect(watched.changes).toEqual([{ device: 'SW-1', port: 'b', up: false, times: 1, at: 2 }]);
    expect(likelyPort(watched.changes)?.port).toBe('b');
    expect(seePorts(watched, at({ ...ALL, b: false, d: false }), 3)).toEqual(watched);
  });

  it('among more that changed, is the one that changes again', () => {
    let watched = seePorts(NEW_WATCH, at(ALL), 1);
    watched = seePorts(watched, at({ ...ALL, a: false, c: false }), 2);
    expect(likelyPort(watched.changes)).toBeNull();
    watched = seePorts(watched, at({ ...ALL, a: false }), 3);
    expect(likelyPort(watched.changes)).toMatchObject({ port: 'c', times: 2, up: true });
    expect(watched.changes.map((c) => c.port)).toEqual(['c', 'a']);
  });

  it('plugged back in is not the one of the next socket', () => {
    let watched = seePorts(NEW_WATCH, at(ALL), 1);
    watched = seePorts(watched, at({ ...ALL, a: false }), 2);
    watched = nextSocket(watched, { device: 'SW-1', port: 'a' });
    expect(watched.changes).toEqual([]);
    watched = seePorts(watched, at({ ...ALL, b: false }), 3);
    expect(watched.changes.map((c) => c.port)).toEqual(['b']);
    // Unplugged once more, it is news again.
    watched = seePorts(nextSocket(watched), at({ ...ALL, a: false, b: false }), 4);
    expect(watched.changes.map((c) => c.port)).toEqual(['a']);
  });

  it('found while its cable was in, has no return to wait for', () => {
    const watched = nextSocket(seePorts(NEW_WATCH, at(ALL), 1), { device: 'SW-1', port: 'a' });
    expect(watched.returning.size).toBe(0);
  });
});
