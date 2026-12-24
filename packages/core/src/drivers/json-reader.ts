// What the drivers of the JSON the app makes from the answers of a controller share (#61, #116): the
// documents of its "collections", the lines each field is on, and the addresses, services and rules
// that are written inside other things.

import { parsePrefix } from '../model/ip';
import type {
  AddressObject,
  FirewallPolicy,
  LogicalContext,
  ServiceObject,
  ServicePorts,
  Src,
  VlanSet,
} from '../model/types';
import type { DriverInput } from './cisco';
import { DriverContext } from './context';
import { JsonError, parseJson, type JsonDocument, type JsonValue } from './json';

export type Doc = { [key: string]: JsonValue };

const IP_PROTOCOLS: Record<string, number> = {
  icmp: 1,
  igmp: 2,
  tcp: 6,
  udp: 17,
  gre: 47,
  esp: 50,
  ah: 51,
  ospf: 89,
  vrrp: 112,
};

export class JsonReader {
  protected readonly ctx: DriverContext;
  protected json: JsonDocument | null = null;
  protected readonly sectionOfLine = new Map<number, string>();
  protected readonly collections = new Map<string, Doc[]>();

  constructor(protected readonly input: DriverInput) {
    this.ctx = new DriverContext(input.lines);
  }

  protected parse(): Doc | null {
    try {
      this.json = parseJson(this.input.lines.join('\n'));
    } catch (e) {
      if (!(e instanceof JsonError)) throw e;
    }
    return this.object(this.json?.value);
  }

  // ---- positions and coverage ----

  protected object(v: JsonValue | undefined): Doc | null {
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
  }

  protected linesOf(o: object): [number, number] {
    const at = this.json?.positions.get(o);
    if (!at || !this.json) return [0, 0];
    return [this.json.lineOf(at[0]), this.json.lineOf(Math.max(at[0], at[1] - 1))];
  }

  protected readonly fieldCache = new WeakMap<object, Map<string, [number, number]>>();

  /** The lines of each field of an object: its key line, to the line before the next key. */
  protected fields(o: Doc): Map<string, [number, number]> {
    const known = this.fieldCache.get(o);
    if (known) return known;
    const out = new Map<string, [number, number]>();
    const [first, last] = this.linesOf(o);
    const lines = this.input.lines;
    const indent = (lines[first - 1] ?? '').search(/\S/);
    let current: string | null = null;
    let start = 0;
    for (let l = first + 1; l < last; l++) {
      const raw = lines[l - 1] ?? '';
      const m = /^(\s*)"((?:[^"\\]|\\.)*)":/.exec(raw);
      if (m && m[1]!.length === indent + 2) {
        if (current !== null) out.set(current, [start, l - 1]);
        current = JSON.parse(`"${m[2]}"`) as string;
        start = l;
      }
    }
    if (current !== null) out.set(current, [start, last - 1]);
    // An object on one line: every field on that line.
    if (first === last) for (const key of Object.keys(o)) out.set(key, [first, first]);
    this.fieldCache.set(o, out);
    return out;
  }

  protected fieldSrc(o: Doc, ...keys: string[]): Src {
    const f = this.fields(o);
    const out: Src = [];
    for (const k of keys) {
      const r = f.get(k);
      if (r) out.push(r);
    }
    return out;
  }

  protected docSrc(o: Doc): Src {
    const [first, last] = this.linesOf(o);
    return first > 0 ? [[first, last]] : [];
  }

  /** The fields read: their lines are understood. */
  protected used(o: Doc | undefined | null, ...keys: string[]) {
    if (!o) return;
    const f = this.fields(o);
    for (const k of keys) {
      const r = f.get(k);
      if (!r) continue;
      for (let l = r[0]; l <= r[1]; l++) this.ctx.understood(l);
    }
  }

  /** A field holding an object: its first and last line; the fields inside are read apart. */
  protected frame(o: Doc | null, key: string) {
    const v = o?.[key];
    if (v === null || v === undefined || typeof v !== 'object') return;
    const [first, last] = this.linesOf(v);
    if (first > 0) {
      this.ctx.understood(first);
      this.ctx.understood(last);
    }
  }

  protected ignoredField(o: Doc, key: string) {
    const r = this.fields(o).get(key);
    if (r) for (let l = r[0]; l <= r[1]; l++) this.ctx.ignored(l);
  }

  protected understoodAll(o: object) {
    const [first, last] = this.linesOf(o);
    for (let l = first; l <= last; l++) if (l > 0) this.ctx.understood(l);
  }

  protected str(o: Doc | undefined | null, key: string): string | undefined {
    const v = o?.[key];
    return typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined;
  }

  protected num(o: Doc | undefined | null, key: string): number | undefined {
    const v = o?.[key];
    if (typeof v === 'number') return v;
    if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
    return undefined;
  }

  protected bool(o: Doc | undefined | null, key: string): boolean | undefined {
    const v = o?.[key];
    return typeof v === 'boolean' ? v : undefined;
  }

  protected strings(o: Doc | undefined | null, key: string): string[] {
    const v = o?.[key];
    return Array.isArray(v) ? v.flatMap((x) => (typeof x === 'string' ? [x] : [])) : [];
  }

  protected array(o: Doc | undefined, key: string): Doc[] {
    const v = o?.[key];
    return Array.isArray(v) ? v.flatMap((x) => (this.object(x) ? [x as Doc] : [])) : [];
  }

  protected ignoredAll(o: object) {
    const [first, last] = this.linesOf(o);
    for (let l = first; l <= last; l++) if (l > 0) this.ctx.ignored(l);
  }

  // ---- collections ----

  /** The documents of "collections", with the lines of each. */
  protected readCollections(root: Doc, ignored: ReadonlySet<string>, meta: RegExp) {
    const collections = this.object(root['collections']);
    if (collections) {
      const [cf, cl] = this.linesOf(collections);
      this.ctx.understood(cf);
      this.ctx.understood(cl);
      for (const [name, value] of Object.entries(collections)) {
        if (!Array.isArray(value)) continue;
        const docs = value.flatMap((v) => {
          const o = this.object(v);
          return o ? [o] : [];
        });
        this.collections.set(name, docs);
        const [first, last] = this.linesOf(value);
        for (let l = first; l <= last; l++) this.sectionOfLine.set(l, name);
        this.ctx.understood(first);
        this.ctx.understood(last);
        if (ignored.has(name)) for (let l = first; l <= last; l++) this.ctx.ignored(l);
        // The fields of the application in every document.
        for (const d of docs) {
          const [df, dl] = this.linesOf(d);
          this.ctx.understood(df);
          this.ctx.understood(dl);
          for (const key of Object.keys(d)) if (meta.test(key)) this.ignoredField(d, key);
        }
      }
    }
  }

  // ---- addresses, services and rules ----

  /** An address written in a rule or a group: "10.0.0.1", "10.0.0.0/24", "10.0.0.1-10.0.0.9". */
  protected inlineAddress(c: LogicalContext, text: string): string {
    const name = text.trim();
    if (c.addresses.some((a) => a.name === name)) return name;
    const range = /^(\d+\.\d+\.\d+\.\d+)\s*-\s*(\d+\.\d+\.\d+\.\d+)$/.exec(name);
    const p = parsePrefix(name.includes('/') ? name : `${name}/32`);
    const object: AddressObject = range
      ? {
          name,
          type: 'iprange',
          range: { start: range[1]!, end: range[2]! },
          inline: true,
          src: [],
        }
      : p
        ? { name, type: 'subnet', subnet: p, inline: true, src: [] }
        : { name, type: 'fqdn', fqdn: name, inline: true, src: [] };
    c.addresses.push(object);
    return name;
  }

  /** A service: a protocol with the ports of a rule, "tcp/80,443", "udp", "icmp". */
  protected inlineService(c: LogicalContext, protocol: string, ports?: string): string {
    const proto = protocol.toLowerCase();
    if (proto === 'all' || proto === '' || proto === 'any')
      return this.service(c, 'any', { protocol: 'ALL' });
    const tcp = proto === 'tcp' || proto === 'tcp_udp';
    const udp = proto === 'udp' || proto === 'tcp_udp';
    if (!tcp && !udp) {
      if (proto === 'icmp') return this.service(c, 'icmp', { protocol: 'ICMP' });
      const number = IP_PROTOCOLS[proto] ?? (/^\d+$/.test(proto) ? Number(proto) : undefined);
      return this.service(c, proto, {
        protocol: 'IP',
        ...(number !== undefined ? { protocolNumber: number } : {}),
      });
    }
    const name = ports ? `${proto}/${ports}` : proto;
    const ranges = ports ? portRanges(ports) : [{ low: 1, high: 65535 }];
    const list: ServicePorts[] = (ranges ?? []).map((r) => ({ dst: r }));
    return this.service(c, name, {
      protocol: 'TCP/UDP/SCTP',
      tcp: tcp ? list : [],
      udp: udp ? list : [],
    });
  }

  protected service(c: LogicalContext, name: string, values: Partial<ServiceObject>): string {
    if (!c.services.some((s) => s.name === name))
      c.services.push({
        name,
        protocol: 'ALL',
        tcp: [],
        udp: [],
        sctp: [],
        ...values,
        inline: true,
        src: [],
      });
    return name;
  }

  protected builtinPolicy(
    c: LogicalContext,
    o: {
      id: number;
      name: string;
      srcintf: string[];
      dstintf: string[];
      action: 'accept' | 'deny';
      local: boolean;
      ruleset: string;
      stage?: 'in' | 'out' | 'local';
    },
  ): FirewallPolicy {
    const stage = o.stage ?? (o.local ? 'local' : undefined);
    return {
      id: o.id,
      order: 0,
      name: o.name,
      enabled: true,
      srcintf: o.srcintf,
      dstintf: o.dstintf,
      ...(stage && stage !== 'in' ? { stage } : {}),
      ruleset: o.ruleset,
      section: 'predefined',
      text: `${o.name} (${o.ruleset})`,
      srcaddr: ['any'],
      dstaddr: ['any'],
      srcaddrNegate: false,
      dstaddrNegate: false,
      service: [this.inlineService(c, 'all')],
      serviceNegate: false,
      action: o.action,
      nat: false,
      ippool: false,
      poolname: [],
      logtraffic: 'disable',
      profiles: {},
      users: [],
      groups: [],
      internetService: [],
      defaults: ['action'],
      unverified: ['action'],
      src: [],
    };
  }
}

export function vlanSet(vlans: number[]): VlanSet {
  const sorted = [...new Set(vlans)].sort((a, b) => a - b);
  const ranges: VlanSet['ranges'] = [];
  for (const v of sorted) {
    const last = ranges.at(-1);
    if (last && last.to === v - 1) last.to = v;
    else ranges.push({ from: v, to: v });
  }
  return { all: false, ranges };
}

export function networkIp(ip: string, prefix: number): string {
  const parts = ip.split('.').map(Number);
  let n = ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
  n = prefix === 0 ? 0 : (n & (0xffffffff << (32 - prefix))) >>> 0;
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** "80,443,8000-8010": port ranges; null when a part is not a port. */
export function portRanges(text: string): { low: number; high: number }[] | null {
  const out: { low: number; high: number }[] = [];
  for (const part of text
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)) {
    const m = /^(\d+)(?:[-:](\d+))?$/.exec(part);
    if (!m) return null;
    out.push({ low: Number(m[1]), high: Number(m[2] ?? m[1]) });
  }
  return out;
}
