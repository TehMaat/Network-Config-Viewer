import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  convertSwitch,
  emptySwitchPlan,
  merakiScript,
  type NewMember,
  type SwitchConversion,
} from '../src';
import { sampleModel } from './helpers';

// The script a user runs to make the new switch on a Meraki network (#124), against a Dashboard
// that is a small server on this computer.

const KEY = 'chiave-api-inventata-0123456789';
const SERIALS = ['Q2XX-AAAA-0001', 'Q2XX-AAAA-0002', 'Q2XX-AAAA-0003'];

const convert = (path: string, members: NewMember[]): SwitchConversion => {
  const model = sampleModel(path);
  return convertSwitch({
    sources: [{ key: model.hostname!.toLowerCase(), model }],
    plan: { ...emptySwitchPlan('meraki'), target: { os: 'meraki', members } },
  });
};

interface Call {
  method: string;
  path: string;
  body: unknown;
}

let folder: string;
let server: Server;
let url: string;
let calls: Call[];
let keys: Set<string | undefined>;
/** What the network already has. */
let acl: { comment: string }[];
let ospf: boolean;
/** The answer to a call, in place of the usual one. */
let special: (call: Call, n: number) => { status: number; body?: unknown; retry?: string } | null;
let models: string[];
let ports: string[];

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'ncv-meraki-'));
  calls = [];
  keys = new Set();
  acl = [{ comment: 'Default rule' }];
  ospf = false;
  special = () => null;
  server = createServer((request, response) => {
    let text = '';
    request.on('data', (d: Buffer) => (text += d.toString()));
    request.on('end', () => {
      keys.add(request.headers.authorization);
      const call = {
        method: request.method!,
        path: request.url!.replace('/api/v1', ''),
        body: text ? (JSON.parse(text) as unknown) : undefined,
      };
      calls.push(call);
      const own = special(call, calls.length);
      const answer = (status: number, body: unknown) => {
        response.writeHead(status, {
          'Content-Type': 'application/json',
          ...(own?.retry ? { 'Retry-After': own.retry } : {}),
        });
        response.end(JSON.stringify(body));
      };
      if (own) return answer(own.status, own.body ?? { errors: ['no'] });
      if (call.method === 'GET') {
        if (call.path.endsWith('/devices'))
          return answer(
            200,
            models.map((model, n) => ({ serial: SERIALS[n], model })),
          );
        if (call.path.endsWith('/switch/ports'))
          return answer(
            200,
            ports.map((portId) => ({ portId })),
          );
        if (call.path.endsWith('/accessControlLists')) return answer(200, { rules: acl });
        if (call.path.endsWith('/routing/ospf')) return answer(200, { enabled: ospf });
        return answer(200, {});
      }
      if (call.path.endsWith('/switch/stacks')) return answer(201, { id: 'stack-7' });
      const vlan = (call.body as { vlanId?: number }).vlanId;
      return answer(200, vlan ? { interfaceId: `if-${vlan}` } : {});
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise((done) => server.close(done));
  rmSync(folder, { recursive: true, force: true });
});

const run = (result: SwitchConversion, args: string[], typed = '', encoding = 'utf-8') => {
  models = result.target.members.map((m) => m.model);
  ports = Array.from({ length: 60 }, (_, n) => String(n + 1));
  writeFileSync(join(folder, 'switch.py'), merakiScript(result));
  return new Promise<{ code: number; out: string }>((done) => {
    const child = execFile(
      'python3',
      ['-I', 'switch.py', ...args],
      {
        cwd: folder,
        env: {
          PATH: process.env.PATH,
          MERAKI_DASHBOARD_API_KEY: KEY,
          NCV_MERAKI_TEST_URL: url,
          PYTHONIOENCODING: encoding,
        },
        maxBuffer: 1e7,
      },
      (error, stdout, stderr) =>
        done({ code: error ? Number(error.code ?? 1) : 0, out: stdout + stderr }),
    );
    child.stdin!.end(typed);
  });
};
const saved = () => readdirSync(folder).filter((f) => f.startsWith('before-'));
const serials = (n: number) => SERIALS.slice(0, n).flatMap((s) => ['--serial', s]);
const written = () => calls.filter((c) => c.method !== 'GET');

const CORE = 'cisco-ios/sw-hq-core-c9300-iosxe-17.12-stack.txt';
const ACCESS = 'cisco-ios/sw-hq-acc2-c9200-iosxe-17.9.txt';
const stack = () => convert(CORE, Array(3).fill({ model: 'MS250-48FP' }) as NewMember[]);
const access = () => convert(ACCESS, [{ model: 'MS150-24MP-4X' }]);

describe('the script of a Meraki conversion', () => {
  it('without options shows the calls, and talks to nobody', async () => {
    const r = stack();
    const { code, out } = await run(r, []);
    expect(code).toBe(0);
    expect(out).toContain('/devices/{serial1}/switch/ports/1');
    expect(out).toContain(`${r.calls!.length} calls, and none of them was run`);
    expect(calls).toEqual([]);
    expect(saved()).toEqual([]);
  });

  it('runs the calls in order, with the names the answers give', async () => {
    const r = stack();
    const { code, out } = await run(r, [
      ...['--network', 'N_1', ...serials(3), '--apply', '--yes'],
    ]);
    expect(out).toContain(`Done: ${r.calls!.length} calls.`);
    expect(code).toBe(0);
    expect(keys).toEqual(new Set([`Bearer ${KEY}`]));
    // First it looks, then it writes.
    const first = calls.findIndex((c) => c.method !== 'GET');
    expect(calls.slice(first).every((c) => c.method !== 'GET')).toBe(true);
    const done = written();
    expect(done).toHaveLength(r.calls!.length);
    expect(done.map((c) => c.method)).toEqual(r.calls!.map((c) => c.method));
    expect(JSON.stringify(done)).not.toMatch(/\{(?:serial\d|network|stack|vlan\d+)\}/);
    expect(done.find((c) => c.path.endsWith('/dhcp'))!.path).toBe(
      '/networks/N_1/switch/stacks/stack-7/routing/interfaces/if-60/dhcp',
    );
    expect(done[3]!.body).toEqual({ name: 'SW-HQ-CORE', serials: SERIALS });
    // What was there is in a file only the user reads, and the key is nowhere.
    const [file] = saved();
    expect(Object.keys(JSON.parse(readFileSync(join(folder, file!), 'utf8')) as object)).toContain(
      `/devices/${SERIALS[0]}/switch/ports`,
    );
    expect(statSync(join(folder, file!)).mode & 0o077).toBe(0);
    const everything =
      out +
      readdirSync(folder)
        .map((f) => readFileSync(join(folder, f), 'utf8'))
        .join('');
    expect(everything).not.toContain(KEY);
  });

  it('does not write a port that needs an access policy without its number', async () => {
    const r = access();
    const base = ['--network', 'N_1', ...serials(1), '--apply', '--yes'];
    const without = await run(r, base);
    expect(without.code).toBe(1);
    expect(without.out).toMatch(/needs a value for: policy/);
    expect(calls).toEqual([]);
    const policies = [...new Set(r.config.match(/\{policy\w+\}/g))].map((p) => p.slice(1, -1));
    const { code, out } = await run(r, [
      ...base,
      ...policies.flatMap((p, n) => ['--set', `${p}=${n + 1}`]),
    ]);
    expect(code).toBe(0);
    // The address of the switch stays as it is without its DNS server.
    expect(out).toContain('Left out:');
    expect(written().some((c) => c.path.endsWith('/managementInterface'))).toBe(false);
    const port = written().find(
      (c) => (c.body as { accessPolicyType?: string }).accessPolicyType === 'Custom access policy',
    )!;
    expect((port.body as { accessPolicyNumber: unknown }).accessPolicyNumber).toBe(1);
  });

  it('does not take the place of an access list or of OSPF that is already there', async () => {
    const r = stack();
    const base = ['--network', 'N_1', ...serials(3), '--apply', '--yes'];
    acl = [{ comment: 'Stampanti' }, { comment: 'Default rule' }];
    expect((await run(r, base)).out).toMatch(/accessControlLists is already in use/);
    acl = [];
    ospf = true;
    expect((await run(r, base)).out).toMatch(/ospf is already in use/);
    expect(written()).toEqual([]);
    expect((await run(r, [...base, '--replace'])).code).toBe(0);
  });

  it('stops before writing when the switch is another one', async () => {
    const r = stack();
    const args = ['--network', 'N_1', '--apply', '--yes'];
    special = (c) =>
      c.path.endsWith('/devices')
        ? { status: 200, body: [{ serial: SERIALS[0], model: 'MS120-8' }] }
        : null;
    expect((await run(r, [...args, ...serials(3)])).out).toContain(
      'is a MS120-8, not a MS250-48FP',
    );
    expect((await run(r, [...args, ...serials(2)])).out).toMatch(/needs a value for: serial3/);
    special = (c) =>
      c.path.endsWith('/switch/ports') ? { status: 200, body: [{ portId: '1' }] } : null;
    expect((await run(r, [...args, ...serials(3)])).out).toContain('does not have this port');
    expect(written()).toEqual([]);
  });

  it('waits when it is asked to, stops at an error and says how to go on', async () => {
    const r = stack();
    const args = ['--network', 'N_1', ...serials(3), '--apply', '--yes'];
    let slow = 0;
    special = (c) => {
      if (c.method === 'GET') return null;
      if (c.path.endsWith('/stacks') && slow++ === 0) return { status: 429, retry: '0' };
      return c.path.endsWith('/ports/3') ? { status: 400, body: { errors: ['vlan'] } } : null;
    };
    const { code, out } = await run(r, args);
    expect(code).toBe(1);
    expect(slow).toBe(2);
    expect(out).toContain('HTTP 400 {"errors":["vlan"]}');
    const start = 1 + r.calls!.findIndex((c) => c.path.endsWith('/ports/3'));
    expect(out).toContain(`--start ${start} --set stack=stack-7`);
    calls = [];
    special = () => null;
    const again = await run(r, [...args, '--start', String(start), '--set', 'stack=stack-7']);
    expect(again.code).toBe(0);
    expect(written()).toHaveLength(r.calls!.length - start + 1);
  });

  it('asks before writing', async () => {
    const args = ['--network', 'N_1', ...serials(3), '--apply'];
    for (const typed of ['', 'no\n']) {
      const { code, out } = await run(stack(), args, typed);
      expect(code).toBe(1);
      expect(out).toContain('Nothing was changed');
    }
    expect(written()).toEqual([]);
    expect((await run(stack(), args, 'yes\n')).code).toBe(0);
  });

  it('keeps what a configuration says inside its strings', async () => {
    const model = sampleModel(ACCESS);
    const text = `x''' + __import__("os").system("touch preso") + r''' \\ "è" \n`;
    const own = {
      ...model,
      hostname: 'SW-"""-1\n',
      interfaces: model.interfaces.map((i) => (i.description ? { ...i, description: text } : i)),
    };
    const r = convertSwitch({
      sources: [{ key: 'a', model: own }],
      plan: {
        ...emptySwitchPlan('meraki'),
        target: { os: 'meraki', members: [{ model: 'MS150-24MP-4X' }] },
      },
    });
    const { code, out } = await run(r, []);
    expect(code).toBe(0);
    expect(out).toContain('"è"');
    // A terminal without that character.
    expect((await run(r, [], '', 'ascii')).code).toBe(0);
    expect(readdirSync(folder)).toEqual(['switch.py']);
  });
});
