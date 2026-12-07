// Check Point policy (#49): the JSON files of the Management API (ShowPolicyPackage export,
// mgmt_cli replies) read into rules, objects, NAT and VPNs of the neutral model, and joined to
// the model of the gateway read from its Gaia configuration. Only what is installed on that
// gateway is kept. Every element points to the exact characters of the JSON it comes from.

import { ipToInt, isIpv4, prefixContains } from '../model/ip';
import type {
  AddressObject,
  DeviceModel,
  FeatureCode,
  FirewallPolicy,
  IpsecPhase2,
  IpsecTunnel,
  LogicalContext,
  NatRule,
  NatSide,
  PolicyLayer,
  PortRange,
  Src,
} from '../model/types';
import { resolveAddress } from '../query/policies';
import { parseJson, type JsonDocument, type JsonValue } from './json';

type Obj = { [key: string]: JsonValue };

/** A file of the policy as the caller has it: an identifier, its name, its text. */
export interface PolicyPartInput {
  /** Whatever the caller uses to find the file again: it ends up in Src "at". */
  file: string;
  name: string;
  text: string;
}

interface RawRule {
  obj: Obj;
  section?: string;
}

interface RawRulebase {
  kind: 'access' | 'nat' | 'other';
  /** The layer the rules belong to (their "layer" field, or the uid of the reply). */
  uid?: string;
  name?: string;
  rules: RawRule[];
}

/** A file of the policy read once, ready to be grouped and joined to gateways. */
export interface CheckpointPart {
  file: string;
  name: string;
  /** The text is not valid JSON: the message of the parser. */
  error?: string;
  doc?: JsonDocument;
  objects: Map<string, Obj>;
  rulebases: RawRulebase[];
  /** The names of the access layers in their order, from index.json. */
  layerOrder: string[];
  /** Every uid written in the file: parts that share uids go together. */
  uids: Set<string>;
}

const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RULE_KIND: Record<string, RawRulebase['kind']> = {
  'access-rule': 'access',
  'nat-rule': 'nat',
  'threat-rule': 'other',
  'threat-exception': 'other',
  'https-rule': 'other',
};

/** The objects that are a gateway or a member of a cluster: rules install on them. */
const GATEWAY_TYPES = new Set([
  'simple-gateway',
  'simple-cluster',
  'CpmiGatewayCluster',
  'CpmiClusterMember',
  'CpmiGatewayPlain',
  'CpmiVsxClusterNetobj',
  'CpmiVsClusterNetobj',
  'CpmiVsNetobj',
  'checkpoint-host',
  'CpmiHostCkp',
  'cluster-member',
]);

/** Gateways and the devices of other vendors at the end of a VPN: objects only when used. */
const PEER_TYPES = new Set([...GATEWAY_TYPES, 'interoperable-device']);

const isObj = (v: JsonValue | undefined): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: JsonValue | undefined): string | undefined =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined;
const list = (v: JsonValue | undefined): JsonValue[] =>
  Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];

/** Reads a JSON file of the policy; a file that is not valid JSON keeps the error. */
export function readCheckpointPart(input: PolicyPartInput): CheckpointPart {
  const part: CheckpointPart = {
    file: input.file,
    name: input.name,
    objects: new Map(),
    rulebases: [],
    layerOrder: [],
    uids: new Set(),
  };
  try {
    part.doc = parseJson(input.text);
  } catch (e) {
    part.error = e instanceof Error ? e.message : String(e);
    return part;
  }
  const root = part.doc.value;
  const rulebases = new Map<string, RawRulebase>();
  const rulebaseOf = (kind: RawRulebase['kind'], uid: string | undefined, name?: string) => {
    const key = `${kind}|${kind === 'access' ? (uid ?? '') : ''}`;
    let rb = rulebases.get(key);
    if (!rb) {
      rb = { kind, rules: [], ...(uid ? { uid } : {}), ...(name ? { name } : {}) };
      rulebases.set(key, rb);
    }
    return rb;
  };
  const addObject = (o: Obj) => {
    const uid = str(o.uid);
    if (!uid) return;
    const old = part.objects.get(uid);
    if (!old || Object.keys(o).length > Object.keys(old).length) part.objects.set(uid, o);
  };
  // Objects written inside others (members of groups, "details-level full").
  const nested = (v: JsonValue, depth: number) => {
    if (depth > 6) return;
    if (Array.isArray(v)) for (const x of v) nested(x, depth + 1);
    else if (isObj(v)) {
      if (str(v.uid) && str(v.type) && !RULE_KIND[str(v.type)!]) addObject(v);
      for (const x of Object.values(v)) if (typeof x === 'object' && x) nested(x, depth + 1);
    }
  };
  const walk = (items: JsonValue[], owner?: { uid?: string; name?: string }) => {
    let section: { name: string; to?: number } | undefined;
    for (const item of items) {
      if (!isObj(item)) continue;
      const type = str(item.type) ?? '';
      if (type.endsWith('-section')) {
        const name = str(item.name) ?? '';
        if (Array.isArray(item.rulebase)) {
          walkNested(item.rulebase, name, owner);
          section = undefined;
        } else {
          const to = typeof item.to === 'number' ? item.to : undefined;
          section = { name, ...(to !== undefined ? { to } : {}) };
        }
        continue;
      }
      const kind = RULE_KIND[type];
      if (kind) {
        const number = typeof item['rule-number'] === 'number' ? item['rule-number'] : undefined;
        if (section?.to !== undefined && number !== undefined && number > section.to)
          section = undefined;
        const rb = rulebaseOf(kind, str(item.layer) ?? owner?.uid, owner?.name);
        rb.rules.push({ obj: item, ...(section ? { section: section.name } : {}) });
        nested(item, 0);
        continue;
      }
      if (type === 'place-holder') continue;
      addObject(item);
      nested(item, 0);
    }
  };
  const walkNested = (
    items: JsonValue[],
    section: string,
    owner?: { uid?: string; name?: string },
  ) => {
    for (const item of items) {
      if (!isObj(item)) continue;
      const kind = RULE_KIND[str(item.type) ?? ''];
      if (!kind) continue;
      const rb = rulebaseOf(kind, str(item.layer) ?? owner?.uid, owner?.name);
      rb.rules.push({ obj: item, section });
      nested(item, 0);
    }
  };

  if (Array.isArray(root)) walk(root);
  else if (isObj(root)) {
    const packages = list(root.policyPackages ?? root['policy-packages']);
    for (const p of packages) {
      if (!isObj(p)) continue;
      for (const l of list(p.accessLayers ?? p['access-layers'])) {
        const name = isObj(l) ? str(l.name) : str(l);
        if (name) part.layerOrder.push(name);
      }
    }
    if (Array.isArray(root['objects-dictionary'])) walk(root['objects-dictionary']);
    if (Array.isArray(root.objects)) walk(root.objects);
    if (Array.isArray(root.rulebase)) {
      const uid = str(root.uid);
      const name = str(root.name);
      walk(root.rulebase, { ...(uid ? { uid } : {}), ...(name ? { name } : {}) });
    }
    if (!Array.isArray(root.rulebase) && !root.objects && str(root.uid) && str(root.type))
      walk([root]);
  }
  part.rulebases = [...rulebases.values()];
  collectUids(root, part.uids);
  return part;
}

function collectUids(v: JsonValue, out: Set<string>) {
  const stack: JsonValue[] = [v];
  while (stack.length > 0) {
    const x = stack.pop()!;
    if (typeof x === 'string') {
      if (x.length === 36 && UID.test(x)) out.add(x);
    } else if (Array.isArray(x)) stack.push(...x);
    else if (isObj(x)) stack.push(...Object.values(x));
  }
}

/** The parts that belong together (they share uids) and the gateways named in them. */
export interface CheckpointGroup {
  files: string[];
  gateways: string[];
}

/** Well-known uids that every Check Point policy has: they do not tie parts together. */
const SHARED_UIDS = new Set([
  '97aeb369-9aea-11d5-bd16-0090272ccb30', // Any
  '97aeb368-9aea-11d5-bd16-0090272ccb30', // None
  '6c488338-8eec-4103-ad21-cd461ac2c472', // Accept
  '6c488338-8eec-4103-ad21-cd461ac2c473', // Drop
  '6c488338-8eec-4103-ad21-cd461ac2c474', // Reject
  '85c0f50f-6d8a-4528-88ab-5fb11d8fe16c', // Original
  '6c488338-8eec-4103-ad21-cd461ac2c476', // Policy Targets
  '598ead32-aa42-4615-90ed-f51a5928d41d', // Log
  '29e53e3d-23bf-48fe-b6b1-d59bd88036f9', // None (track)
  '41e821a0-3720-11e3-aa6e-0800200c9fde', // SMC User (domain)
]);

export function groupCheckpointParts(parts: CheckpointPart[]): CheckpointGroup[] {
  const parent = parts.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const owner = new Map<string, number>();
  parts.forEach((p, i) => {
    for (const uid of p.uids) {
      if (SHARED_UIDS.has(uid)) continue;
      const j = owner.get(uid);
      if (j === undefined) owner.set(uid, i);
      else parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, CheckpointPart[]>();
  parts.forEach((p, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), p]);
  });
  return [...groups.values()].map((members) => {
    const gateways = new Set<string>();
    for (const p of members) {
      for (const o of p.objects.values()) {
        if (!GATEWAY_TYPES.has(str(o.type) ?? '')) continue;
        const name = str(o.name);
        if (name) gateways.add(name);
        for (const m of list(o['cluster-member-names'])) if (str(m)) gateways.add(str(m)!);
      }
    }
    return { files: members.map((p) => p.file), gateways: [...gateways].sort() };
  });
}

/**
 * Which device gets which parts of a policy: a group of parts goes to the devices whose host
 * name is one of its gateways, and to the device the user gave one of its parts to by hand
 * (file → host name). Returns the files of every device that gets some.
 */
export function assignPolicyParts(
  devices: readonly { id: string; hostname: string }[],
  parts: CheckpointPart[],
  manual: ReadonlyMap<string, string> = new Map(),
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const give = (id: string, files: string[]) => {
    const old = out.get(id) ?? [];
    out.set(id, [...old, ...files.filter((f) => !old.includes(f))]);
  };
  for (const group of groupCheckpointParts(parts)) {
    const names = new Set(group.gateways.map((g) => g.toLowerCase()));
    const byHand = group.files
      .map((f) => manual.get(f)?.toLowerCase())
      .filter((h): h is string => !!h);
    for (const d of devices) {
      const host = d.hostname.toLowerCase();
      if (byHand.includes(host) || (byHand.length === 0 && names.has(host)))
        give(d.id, group.files);
    }
  }
  return out;
}

// ---- Joining the policy to a gateway -------------------------------------------------

interface Located {
  obj: Obj;
  part: CheckpointPart;
}

function srcOf(located: Located | undefined): Src {
  if (!located?.part.doc) return [];
  const pos = located.part.doc.positions.get(located.obj);
  if (!pos) return [];
  const doc = located.part.doc;
  return [
    [
      doc.lineOf(pos[0]),
      doc.lineOf(Math.max(pos[0], pos[1] - 1)),
      { file: located.part.file, from: pos[0], to: pos[1] },
    ],
  ];
}

/** "443", "1024-65535", ">1023", "<=1023": a range of ports. */
export function checkpointPorts(text: string | undefined): PortRange | null {
  if (!text) return null;
  const t = text.trim();
  let m: RegExpExecArray | null;
  if ((m = /^(\d+)$/.exec(t))) return { low: Number(m[1]), high: Number(m[1]) };
  if ((m = /^(\d+)\s*-\s*(\d+)$/.exec(t))) return { low: Number(m[1]), high: Number(m[2]) };
  if ((m = /^>\s*(\d+)$/.exec(t))) return { low: Number(m[1]) + 1, high: 65535 };
  if ((m = /^>=\s*(\d+)$/.exec(t))) return { low: Number(m[1]), high: 65535 };
  if ((m = /^<\s*(\d+)$/.exec(t))) return { low: 1, high: Number(m[1]) - 1 };
  if ((m = /^<=\s*(\d+)$/.exec(t))) return { low: 1, high: Number(m[1]) };
  return null;
}

// ---- IKE names, as FortiOS writes them (the map compares the two ends) ----------------

function cipherName(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const t = text.toLowerCase().replace(/\s+/g, '');
  let m: RegExpExecArray | null;
  if ((m = /^aes-?gcm-?(\d+)$/.exec(t))) return `aes${m[1]}gcm`;
  if ((m = /^aes-?(\d+)$/.exec(t))) return `aes${m[1]}`;
  if (t === '3des' || t === 'des') return t;
  return t;
}

function integrityName(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const t = text.toLowerCase().replace(/[-\s]/g, '');
  if (t === 'aesxcbc') return 'aesxcbc';
  return t.replace(/^sha$/, 'sha1');
}

function proposal(cipher: string | undefined, integrity: string | undefined): string[] {
  const c = cipherName(cipher);
  if (!c) return [];
  const h = integrityName(integrity) ?? 'sha1';
  return [/gcm/.test(c) ? `${c}-prf${h}` : `${c}-${h}`];
}

function dhGroup(text: JsonValue | undefined): number[] {
  const m = /(\d+)/.exec(str(text) ?? '');
  return m ? [Number(m[1])] : [];
}

/**
 * The model of the gateway with the policy installed on it: rules of every layer, objects,
 * NAT rules (manual and automatic, in the order of Check Point) and the VPN communities it
 * is in. The parts are those that go with the gateway (see groupCheckpointParts).
 */
export function combineCheckpoint(gateway: DeviceModel, parts: CheckpointPart[]): DeviceModel {
  const readable = parts.filter((p) => !p.error);
  const objects = new Map<string, Located>();
  for (const part of readable) {
    for (const [uid, obj] of part.objects) {
      const old = objects.get(uid);
      if (!old || Object.keys(obj).length > Object.keys(old.obj).length)
        objects.set(uid, { obj, part });
    }
  }
  const located = (ref: JsonValue | undefined): Located | undefined => {
    if (isObj(ref)) {
      const uid = str(ref.uid);
      return (uid ? objects.get(uid) : undefined) ?? undefined;
    }
    const s = str(ref);
    return s ? objects.get(s) : undefined;
  };
  const nameOf = (ref: JsonValue | undefined): string => {
    if (isObj(ref))
      return str(ref.name) ?? located(ref)?.obj.name?.toString() ?? str(ref.uid) ?? '';
    const l = located(ref);
    return (l && str(l.obj.name)) ?? str(ref) ?? '';
  };
  const typeOf = (ref: JsonValue | undefined): string =>
    (isObj(ref) ? str(ref.type) : undefined) ?? str(located(ref)?.obj.type) ?? '';

  // The gateway itself: its object by name or by one of its addresses, and its clusters.
  const hostname = gateway.hostname?.toLowerCase();
  const ownIps = new Set(gateway.interfaces.flatMap((i) => i.ipv4.map((a) => a.ip)));
  const self = new Set<string>();
  const selfNames = new Set<string>(hostname ? [hostname] : []);
  let selfObj: Obj | undefined;
  for (const [uid, { obj }] of objects) {
    if (!GATEWAY_TYPES.has(str(obj.type) ?? '')) continue;
    const name = str(obj.name)?.toLowerCase();
    const ip = str(obj['ipv4-address']);
    if ((name && name === hostname) || (ip && ownIps.has(ip))) {
      self.add(uid);
      if (name) selfNames.add(name);
      selfObj ??= obj;
    }
  }
  for (const [uid, { obj }] of objects) {
    const members = [...list(obj['cluster-members']), ...list(obj['cluster-member-names'])];
    if (
      members.some(
        (m) => self.has(str(isObj(m) ? m.uid : m) ?? '') || selfNames.has(nameOf(m).toLowerCase()),
      )
    ) {
      self.add(uid);
      const name = str(obj.name)?.toLowerCase();
      if (name) selfNames.add(name);
    }
  }
  const isSelf = (ref: JsonValue | undefined) => {
    const uid = isObj(ref) ? str(ref.uid) : str(ref);
    return (uid !== undefined && self.has(uid)) || selfNames.has(nameOf(ref).toLowerCase());
  };
  /** Installed on this gateway: no target, "Policy Targets", the gateway or its cluster. */
  const installedHere = (targets: JsonValue | undefined): boolean => {
    const refs = list(targets);
    if (refs.length === 0) return true;
    return refs.some((r) => {
      const name = nameOf(r);
      if (name === 'Policy Targets' || name === 'All' || isSelf(r)) return true;
      // A target that cannot be resolved: the objects are missing, the rule is kept.
      return !located(r) && !isObj(r) && UID.test(str(r) ?? '');
    });
  };

  const ctx: LogicalContext = {
    ...gateway.contexts[0]!,
    addresses: [],
    addressGroups: [],
    services: [],
    serviceGroups: [],
    policies: [],
    natRules: [],
    ipsec: [...(gateway.contexts[0]?.ipsec ?? [])],
  };
  const features = new Set<FeatureCode>(gateway.features);

  // ---- objects ----
  const inlineNames = new Set<string>();
  const inlineAddress = (name: string, fields: Partial<AddressObject>) => {
    if (inlineNames.has(`a|${name}`)) return name;
    inlineNames.add(`a|${name}`);
    ctx.addresses.push({ name, type: 'subnet', inline: true, src: [], ...fields });
    return name;
  };
  inlineAddress('Any', { subnet: { ip: '0.0.0.0', prefix: 0 } });
  ctx.services.push({
    name: 'Any',
    protocol: 'ALL',
    tcp: [],
    udp: [],
    sctp: [],
    inline: true,
    src: [],
  });
  const gatewaysUsed = new Set<string>();
  const memberNames = (refs: JsonValue | undefined) =>
    list(refs)
      .map((r) => {
        if (PEER_TYPES.has(typeOf(r))) gatewaysUsed.add(nameOf(r));
        return nameOf(r);
      })
      .filter((n) => n !== '');
  const addressNames = new Set<string>();
  for (const l of objects.values()) {
    const o = l.obj;
    const name = str(o.name);
    const type = str(o.type) ?? '';
    if (!name || name === 'Any') continue;
    const src = srcOf(l);
    const comment = str(o.comments);
    const base = { name, src, ...(comment ? { comment } : {}) };
    switch (type) {
      case 'host': {
        const ip = str(o['ipv4-address']);
        if (ip && isIpv4(ip))
          ctx.addresses.push({ ...base, type: 'subnet', subnet: { ip, prefix: 32 } });
        else ctx.addresses.push({ ...base, type: 'other' });
        addressNames.add(name);
        break;
      }
      case 'network': {
        const ip = str(o.subnet4) ?? str(o.subnet);
        const prefix = Number(o['mask-length4'] ?? o['mask-length']);
        if (ip && isIpv4(ip) && Number.isInteger(prefix))
          ctx.addresses.push({ ...base, type: 'subnet', subnet: { ip, prefix } });
        else ctx.addresses.push({ ...base, type: 'other' });
        addressNames.add(name);
        break;
      }
      case 'address-range': {
        const start = str(o['ipv4-address-first']);
        const end = str(o['ipv4-address-last']);
        if (start && end) ctx.addresses.push({ ...base, type: 'iprange', range: { start, end } });
        else ctx.addresses.push({ ...base, type: 'other' });
        addressNames.add(name);
        break;
      }
      case 'dns-domain':
        ctx.addresses.push({ ...base, type: 'fqdn', fqdn: name.replace(/^\./, '') });
        addressNames.add(name);
        break;
      case 'dynamic-object':
      case 'updatable-object':
      case 'access-role':
      case 'security-zone':
        ctx.addresses.push({ ...base, type: 'dynamic' });
        addressNames.add(name);
        break;
      case 'group':
        ctx.addressGroups.push({ ...base, members: memberNames(o.members), exclude: [] });
        break;
      case 'group-with-exclusion':
        ctx.addressGroups.push({
          ...base,
          members: memberNames(o.include),
          exclude: memberNames(o.except),
        });
        break;
      case 'service-tcp':
      case 'service-udp':
      case 'service-sctp': {
        const ports = checkpointPorts(str(o.port));
        const sport = checkpointPorts(str(o['source-port']));
        const entry = ports ? [{ dst: ports, ...(sport ? { src: sport } : {}) }] : [];
        ctx.services.push({
          ...base,
          protocol: ports ? 'TCP/UDP/SCTP' : 'OTHER',
          tcp: type === 'service-tcp' ? entry : [],
          udp: type === 'service-udp' ? entry : [],
          sctp: type === 'service-sctp' ? entry : [],
        });
        break;
      }
      case 'service-icmp':
      case 'service-icmp6': {
        const icmpType = typeof o['icmp-type'] === 'number' ? o['icmp-type'] : undefined;
        const icmpCode = typeof o['icmp-code'] === 'number' ? o['icmp-code'] : undefined;
        ctx.services.push({
          ...base,
          protocol: type === 'service-icmp' ? 'ICMP' : 'ICMP6',
          tcp: [],
          udp: [],
          sctp: [],
          ...(icmpType !== undefined ? { icmpType } : {}),
          ...(icmpCode !== undefined ? { icmpCode } : {}),
        });
        break;
      }
      case 'service-other': {
        const proto = Number(o['ip-protocol']);
        ctx.services.push({
          ...base,
          protocol: Number.isInteger(proto) ? 'IP' : 'OTHER',
          tcp: [],
          udp: [],
          sctp: [],
          ...(Number.isInteger(proto) ? { protocolNumber: proto } : {}),
        });
        break;
      }
      case 'service-group':
      case 'application-site-group':
        ctx.serviceGroups.push({ ...base, members: memberNames(o.members) });
        break;
      default:
        // Applications, categories, RPC and the other services that cannot be judged offline.
        if (/^(?:service-|application-site)/.test(type))
          ctx.services.push({
            ...base,
            protocol: 'OTHER',
            tcp: [],
            udp: [],
            sctp: [],
            category: type,
          });
    }
  }
  const addGateway = (name: string) => {
    if (addressNames.has(name)) return;
    const l = [...objects.values()].find(
      (x) => str(x.obj.name) === name && PEER_TYPES.has(str(x.obj.type) ?? ''),
    );
    if (!l) return;
    const ip = str(l.obj['ipv4-address']);
    ctx.addresses.push({
      name,
      type: ip ? 'subnet' : 'other',
      ...(ip && isIpv4(ip) ? { subnet: { ip, prefix: 32 } } : {}),
      src: srcOf(l),
    });
    addressNames.add(name);
  };

  // ---- rules ----
  const actionOf = (rule: Obj): string => {
    const name = nameOf(rule.action).toLowerCase();
    if (name === 'apply layer' || name === 'inner layer' || rule['inline-layer']) return 'layer';
    if (name === 'drop' || name === 'reject') return 'deny';
    return 'accept';
  };
  const columnNames = (refs: JsonValue | undefined): string[] => {
    const names = memberNames(refs);
    return names.length === 0 ? ['Any'] : names;
  };
  const layers = new Map<
    string,
    { uid: string; name: string; rules: RawRule[]; part: CheckpointPart; inline: boolean }
  >();
  for (const part of readable) {
    for (const rb of part.rulebases) {
      if (rb.kind !== 'access') continue;
      const uid = rb.uid ?? `${part.file}|${rb.name ?? ''}`;
      const layerObj = objects.get(uid)?.obj;
      const name =
        str(layerObj?.name) ??
        rb.name ??
        part.name.replace(/\.json$/i, '').replace(/-(?:Management_server|SMC_User)$/i, '');
      const old = layers.get(uid);
      if (old) old.rules.push(...rb.rules);
      else layers.set(uid, { uid, name, rules: [...rb.rules], part, inline: false });
    }
  }
  const inlineUids = new Set<string>();
  for (const l of layers.values()) {
    for (const r of l.rules) {
      const inline = r.obj['inline-layer'];
      const uid = isObj(inline) ? str(inline.uid) : str(inline);
      if (uid) inlineUids.add(uid);
    }
  }
  for (const uid of inlineUids) {
    const l = layers.get(uid);
    if (l) l.inline = true;
  }
  const order = readable.flatMap((p) => p.layerOrder);
  const ordered = [...layers.values()]
    .filter((l) => !l.inline)
    .sort((a, b) => {
      const ia = order.indexOf(a.name);
      const ib = order.indexOf(b.name);
      return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib);
    });
  const policyLayers: PolicyLayer[] = [];
  const layerOf = (uid: string, name: string, inline: boolean): PolicyLayer => {
    const l = objects.get(uid);
    const cleanup =
      str(l?.obj['implicit-cleanup-action'])?.toLowerCase() === 'accept' ? 'accept' : 'deny';
    return { name, cleanup, inline, src: srcOf(l) };
  };
  let counter = 0;
  /** Names used by rules installed on other gateways only. */
  const elsewhere = new Set<string>();
  const readLayer = (
    layer: { uid: string; name: string; rules: RawRule[]; part: CheckpointPart },
    prefix: string,
    depth: number,
  ) => {
    const rules = [...layer.rules].sort(
      (a, b) => Number(a.obj['rule-number'] ?? 0) - Number(b.obj['rule-number'] ?? 0),
    );
    for (const raw of rules) {
      const r = raw.obj;
      if (!installedHere(r['install-on'])) {
        for (const column of [r.source, r.destination, r.service])
          for (const ref of list(column)) elsewhere.add(nameOf(ref));
        continue;
      }
      const id = ++counter;
      const number = str(r['rule-number']);
      const action = actionOf(r);
      const inlineRef = r['inline-layer'];
      const inlineUid = isObj(inlineRef) ? str(inlineRef.uid) : str(inlineRef);
      const inlineLayer = inlineUid ? layers.get(inlineUid) : undefined;
      const inlineName = inlineLayer?.name ?? (inlineUid ? nameOf(inlineRef) : undefined);
      const srcaddr = columnNames(r.source);
      const dstaddr = columnNames(r.destination);
      const service = columnNames(r.service);
      const time = memberNames(r.time).filter((n) => n !== 'Any');
      const vpn = memberNames(r.vpn).filter((n) => n !== 'Any');
      const track = nameOf(isObj(r.track) ? r.track.type : r.track);
      const comments = str(r.comments);
      const name = str(r.name);
      const uid = str(r.uid);
      const neg = (v: JsonValue | undefined) => v === true;
      const side = (names: string[], negated: boolean) =>
        `${negated ? '¬' : ''}${names.join(', ')}`;
      const policy: FirewallPolicy = {
        id,
        order: id,
        ...(name ? { name } : {}),
        ...(uid ? { uuid: uid } : {}),
        enabled: r.enabled !== false,
        srcintf: [],
        dstintf: [],
        ruleset: layer.name,
        ...(number ? { label: `${prefix}${number}` } : {}),
        ...(raw.section ? { section: raw.section } : {}),
        ...(action === 'layer' && inlineName ? { inlineLayer: inlineName } : {}),
        text: `${side(srcaddr, neg(r['source-negate']))} → ${side(dstaddr, neg(r['destination-negate']))}: ${side(service, neg(r['service-negate']))} · ${nameOf(r.action) || action}`,
        srcaddr,
        dstaddr,
        srcaddrNegate: neg(r['source-negate']),
        dstaddrNegate: neg(r['destination-negate']),
        service,
        serviceNegate: neg(r['service-negate']),
        action,
        ...(time[0] ? { schedule: time[0] } : {}),
        ...(vpn.length > 0 ? { vpn } : {}),
        nat: false,
        ippool: false,
        poolname: [],
        logtraffic: track === '' || track === 'None' ? 'disable' : 'all',
        profiles: {},
        users: [],
        groups: [],
        internetService: [],
        ...(comments ? { comments } : {}),
        src: srcOf({ obj: r, part: layer.part }),
      };
      ctx.policies.push(policy);
      if (action === 'layer' && inlineLayer && inlineUid && depth < 8) {
        if (!policyLayers.some((p) => p.name === inlineLayer.name))
          policyLayers.push(layerOf(inlineUid, inlineLayer.name, true));
        readLayer(inlineLayer, `${prefix}${number ?? id}.`, depth + 1);
      } else if (
        action === 'layer' &&
        inlineUid &&
        inlineName &&
        !policyLayers.some((p) => p.name === inlineName)
      ) {
        // The rules of the inline layer were not exported: its cleanup is all that is known.
        policyLayers.push(layerOf(inlineUid, inlineName, true));
      }
    }
  };
  for (const layer of ordered) {
    policyLayers.push(layerOf(layer.uid, layer.name, false));
    readLayer(layer, '', 0);
  }
  // Ordered layers first, in their order; then the inline ones.
  ctx.layers = [...policyLayers.filter((l) => !l.inline), ...policyLayers.filter((l) => l.inline)];

  // ---- NAT ----
  const natRules: Omit<NatRule, 'order'>[] = [];
  const isOriginal = (ref: JsonValue | undefined) => {
    const n = nameOf(ref);
    return n === '' || n === 'Original';
  };
  const natNames = (ref: JsonValue | undefined): string[] => {
    const n = nameOf(ref);
    if (n === '' || n === 'Any') return [];
    if (PEER_TYPES.has(typeOf(ref))) gatewaysUsed.add(n);
    return [n];
  };
  const manual: { rule: Omit<NatRule, 'order'>; after: boolean }[] = [];
  let sawAuto = false;
  const autoInRulebase: Located[] = [];
  for (const part of readable) {
    for (const rb of part.rulebases) {
      if (rb.kind !== 'nat') continue;
      const rules = [...rb.rules].sort(
        (a, b) => Number(a.obj['rule-number'] ?? 0) - Number(b.obj['rule-number'] ?? 0),
      );
      for (const raw of rules) {
        const r = raw.obj;
        if (r['auto-generated'] === true) {
          sawAuto = true;
          autoInRulebase.push({ obj: r, part });
          continue;
        }
        if (!installedHere(r['install-on'])) continue;
        const tSrc = isOriginal(r['translated-source']);
        const tDst = isOriginal(r['translated-destination']);
        const tSvc = isOriginal(r['translated-service']);
        const originalDestination = natNames(r['original-destination']);
        const method = str(r.method) === 'static' ? 'static' : 'dynamic';
        const name = (ref: JsonValue | undefined) => nameOf(ref) || 'Any';
        const comments = str(r.comments);
        manual.push({
          after: sawAuto,
          rule: {
            section: 'manual',
            type: method,
            oneWay: true,
            originalSource: { names: natNames(r['original-source']) },
            ...(tSrc ? {} : { translatedSource: { names: natNames(r['translated-source']) } }),
            ...(originalDestination.length > 0 || !tDst
              ? { originalDestination: { names: originalDestination } }
              : {}),
            ...(tDst
              ? {}
              : { translatedDestination: { names: natNames(r['translated-destination']) } }),
            ...(nameOf(r['original-service']) && nameOf(r['original-service']) !== 'Any'
              ? { originalService: nameOf(r['original-service']) }
              : {}),
            ...(tSvc ? {} : { translatedService: nameOf(r['translated-service']) }),
            ...(tSrc && tDst && tSvc ? { identity: true } : {}),
            enabled: r.enabled !== false,
            ...(comments ? { description: comments } : {}),
            text: `${name(r['original-source'])} → ${name(r['original-destination'])}: ${name(r['original-service'])} ⇒ ${name(r['translated-source'])} → ${name(r['translated-destination'])}: ${name(r['translated-service'])} · ${str(r.method) ?? ''}`.trim(),
            src: srcOf({ obj: r, part }),
          },
        });
      }
    }
  }
  // The automatic rules come from the NAT of the objects: static first, then hide.
  const auto: { rule: Omit<NatRule, 'order'>; rank: number }[] = [];
  const kindRank: Record<string, number> = { host: 0, 'address-range': 1, network: 2 };
  for (const l of objects.values()) {
    const o = l.obj;
    const nat = o['nat-settings'];
    if (!isObj(nat) || nat['auto-rule'] !== true) continue;
    const name = str(o.name);
    if (!name || !addressNames.has(name)) continue;
    const target = nat['install-on'];
    if (target !== undefined && str(target) !== 'All' && !installedHere(target)) continue;
    const method = str(nat.method);
    const ip = str(nat['ipv4-address']);
    const hideGateway = str(nat['hide-behind']) === 'gateway';
    let translated: NatSide;
    if (method === 'hide' && hideGateway) translated = { names: [], interface: true };
    else if (ip && isIpv4(ip))
      translated = { names: [inlineAddress(ip, { subnet: { ip, prefix: 32 } })] };
    else continue;
    const isStatic = method === 'static';
    auto.push({
      rank: (isStatic ? 0 : 10) + (kindRank[str(o.type) ?? ''] ?? 3),
      rule: {
        section: 'auto',
        type: isStatic ? 'static' : 'dynamic',
        object: name,
        originalSource: { names: [name] },
        translatedSource: translated,
        enabled: true,
        text: `${name} ⇒ ${hideGateway && !isStatic ? 'hide behind gateway' : `${method} ${ip ?? ''}`}`.trim(),
        src: srcOf(l),
      },
    });
  }
  auto.sort((a, b) => a.rank - b.rank);
  natRules.push(
    ...manual.filter((m) => !m.after).map((m) => m.rule),
    ...auto.map((a) => a.rule),
    ...manual.filter((m) => m.after).map((m) => ({ ...m.rule, section: 'after-auto' as const })),
  );
  ctx.natRules = natRules.map((r, i) => ({ ...r, order: i + 1 }));
  if (ctx.natRules.length > 0) features.add('nat');

  // ---- VPN communities ----
  const domainSubnets = (owner: Obj | undefined): string[] => {
    const settings = owner?.['vpn-settings'];
    const ref = isObj(settings) ? settings['vpn-domain'] : owner?.['vpn-domain'];
    const name = ref === undefined ? '' : nameOf(ref);
    if (!name) return [];
    const r = resolveAddress(name, ctx);
    return r.addresses
      .map((a) => (a.subnet ? `${a.subnet.ip}/${a.subnet.prefix}` : undefined))
      .filter((x): x is string => !!x);
  };
  const localDomain = domainSubnets(selfObj);
  for (const l of objects.values()) {
    const o = l.obj;
    const type = str(o.type);
    if (type !== 'vpn-community-star' && type !== 'vpn-community-meshed') continue;
    const centers = list(o['center-gateways']);
    const satellites = list(o['satellite-gateways']);
    const meshed = list(o.gateways);
    let peers: JsonValue[];
    if (type === 'vpn-community-meshed') {
      if (!meshed.some(isSelf)) continue;
      peers = meshed.filter((g) => !isSelf(g));
    } else if (centers.some(isSelf)) {
      peers = [
        ...satellites,
        ...(o['mesh-center-gateways'] === true ? centers.filter((g) => !isSelf(g)) : []),
      ];
    } else if (satellites.some(isSelf)) {
      peers = centers;
    } else continue;
    const p1 = isObj(o['ike-phase-1']) ? o['ike-phase-1'] : {};
    const p2 = isObj(o['ike-phase-2']) ? o['ike-phase-2'] : {};
    const method = (str(o['encryption-method']) ?? '').toLowerCase();
    const ikeVersion = /ikev2/.test(method) && !/^ikev1/.test(method) ? 2 : 1;
    const pfs = p2['ike-p2-use-pfs'] === true;
    for (const peerRef of peers) {
      const peer = located(peerRef)?.obj ?? (isObj(peerRef) ? peerRef : undefined);
      const peerName = nameOf(peerRef);
      const ip = str(peer?.['ipv4-address']);
      const remote = domainSubnets(peer);
      const pairs: { src?: string; dst?: string }[] = [];
      for (const s of localDomain.length > 0 ? localDomain : [undefined])
        for (const d of remote.length > 0 ? remote : [undefined])
          pairs.push({ ...(s ? { src: s } : {}), ...(d ? { dst: d } : {}) });
      const name = `${str(o.name) ?? ''} ${peerName}`.trim();
      const phase2: IpsecPhase2[] = pairs.map((p, i) => ({
        name: `${name}${i > 0 ? ` #${i + 1}` : ''}`,
        proposals: proposal(str(p2['encryption-algorithm']), str(p2['data-integrity'])),
        dhgrp: pfs ? dhGroup(p2['ike-p2-pfs-dh-grp']) : [],
        pfs,
        ...(p.src ? { srcSubnet: p.src } : {}),
        ...(p.dst ? { dstSubnet: p.dst } : {}),
        autoNegotiate: false,
        src: srcOf(l),
      }));
      const out = ip && isIpv4(ip) ? egressInterface(gateway, ip) : undefined;
      const interop = str(peer?.type) === 'interoperable-device';
      const tunnel: IpsecTunnel = {
        name,
        ...(out ? { interface: out } : {}),
        type: 'static',
        ...(ip && isIpv4(ip) ? { remoteGw: ip } : {}),
        ikeVersion,
        proposals: proposal(str(p1['encryption-algorithm']), str(p1['data-integrity'])),
        dhgrp: dhGroup(p1['diffie-hellman-group']),
        netDevice: false,
        addRoute: false,
        authMethod: interop || o['use-shared-secret'] === true ? 'psk' : 'signature',
        ...(str(o.name) ? { community: str(o.name)! } : {}),
        phase2,
        src: srcOf(l),
      };
      ctx.ipsec.push(tunnel);
      features.add('ipsec');
    }
  }
  for (const name of gatewaysUsed) addGateway(name);
  dropObjectsOfOthers(ctx, elsewhere);

  const version = str(selfObj?.version);
  return {
    ...gateway,
    ...(gateway.version ? {} : version ? { version } : {}),
    contexts: [ctx, ...gateway.contexts.slice(1)],
    features: [...features].sort(),
  };
}

/**
 * Objects that only the rules of other gateways use are not part of this gateway: without
 * them, they would look unused here. What this gateway uses, also through groups, stays.
 */
function dropObjectsOfOthers(ctx: LogicalContext, elsewhere: Set<string>) {
  if (elsewhere.size === 0) return;
  const used = new Set<string>();
  const add = (name: string) => {
    if (used.has(name)) return;
    used.add(name);
    const group = ctx.addressGroups.find((g) => g.name === name);
    for (const m of [...(group?.members ?? []), ...(group?.exclude ?? [])]) add(m);
    for (const m of ctx.serviceGroups.find((g) => g.name === name)?.members ?? []) add(m);
  };
  for (const p of ctx.policies) for (const n of [...p.srcaddr, ...p.dstaddr, ...p.service]) add(n);
  for (const r of ctx.natRules ?? [])
    for (const side of [
      r.originalSource,
      r.translatedSource,
      r.originalDestination,
      r.translatedDestination,
    ])
      for (const n of side?.names ?? []) add(n);
  const drop = new Set<string>();
  const mark = (name: string) => {
    if (used.has(name) || drop.has(name)) return;
    drop.add(name);
    const group = ctx.addressGroups.find((g) => g.name === name);
    for (const m of [...(group?.members ?? []), ...(group?.exclude ?? [])]) mark(m);
    for (const m of ctx.serviceGroups.find((g) => g.name === name)?.members ?? []) mark(m);
  };
  for (const name of elsewhere) mark(name);
  ctx.addresses = ctx.addresses.filter((a) => !drop.has(a.name));
  ctx.addressGroups = ctx.addressGroups.filter((g) => !drop.has(g.name));
  ctx.services = ctx.services.filter((s) => !drop.has(s.name));
  ctx.serviceGroups = ctx.serviceGroups.filter((g) => !drop.has(g.name));
}

/** The interface of the gateway towards an address: connected networks, then static routes. */
function egressInterface(model: DeviceModel, ip: string): string | undefined {
  const target = ipToInt(ip);
  if (target === null) return undefined;
  const connected = (addr: number) =>
    model.interfaces.find((i) =>
      i.ipv4.some((a) => prefixContains({ ip: a.ip, prefix: a.prefix }, addr)),
    );
  const direct = connected(target);
  if (direct) return direct.name;
  const routes = (model.contexts[0]?.routing.statics ?? [])
    .filter((r) => r.enabled && !r.blackhole && prefixContains(r.dst, target))
    .sort((a, b) => b.dst.prefix - a.dst.prefix);
  for (const r of routes) {
    if (r.device) return r.device;
    const gw = r.gateway ? ipToInt(r.gateway) : null;
    const via = gw !== null ? connected(gw) : undefined;
    if (via) return via.name;
  }
  return undefined;
}
