// The new switch for the Meraki Dashboard (#124): a Meraki has no configuration file, so what is
// written is the list of the calls of the Dashboard API (v1) that make it, from the specification
// of its official library. The user runs them, with the script of meraki-script.ts: the app never
// does. The verification applies them to an empty network, and reads that network as any other.

import { analyzeText } from '../analyze';
import { buildModel, modelHints } from '../drivers';
import { managedSwitchModel } from '../model/managed';
import { formatPrefix, networkOf, prefixToMask } from '../model/ip';
import type { Acl, DeviceModel, ObjectGroup } from '../model/types';
import { formatVlanSet, vlanSetAdd } from '../model/vlans';
import { splitLines } from '../text';
import { aclRules, groupEntries } from './acl';
import { merakiPort } from './targets';
import type {
  AclAddress,
  AclPort,
  MerakiCall,
  NewAclRule,
  NewNetworkRule,
  NewPort,
  NewSwitchConfig,
  NewVlanInterface,
  SwitchTargetInfo,
} from './types';

// ---- access lists -----------------------------------------------------------------------

/** The largest group of ports written one by one: a rule takes one, or all of them. */
const MAX_PORTS = 16;

function portsOf(port: AclPort | undefined): string[] | null {
  if (!port) return ['any'];
  const [a = 0, b = a] = port.ports;
  if (port.op === 'eq') return port.ports.map(String);
  if (port.op === 'neq') return null;
  const [from, to] = port.op === 'range' ? [a, b] : port.op === 'lt' ? [1, a - 1] : [a + 1, 65535];
  if (from <= 1 && to >= 65535) return ['any'];
  if (to < from || to - from >= MAX_PORTS) return null;
  return Array.from({ length: to - from + 1 }, (_, n) => String(from + n));
}

const PROTOCOLS: Record<number, NewNetworkRule['protocol']> = { 0: 'any', 6: 'tcp', 17: 'udp' };

/** The rows a rule becomes, without their VLAN; null: a Meraki cannot say it. */
function rows(
  rule: NewAclRule,
  groups: readonly ObjectGroup[],
): Omit<NewNetworkRule, 'vlan' | 'comment'>[] | null {
  const protocol = PROTOCOLS[rule.protocol];
  if (!protocol || rule.established) return null;
  const at = (a: AclAddress): string[] | null => {
    if (a.kind === 'any') return ['any'];
    if (a.kind === 'host') return [`${a.ip}/32`];
    if (a.kind === 'subnet') return [`${a.ip}/${a.prefix}`];
    if (a.kind === 'wildcard') return null;
    const group = groups.find((g) => g.name === a.name);
    const entries = group && groupEntries(group, groups);
    return entries?.map((e) => (e.kind === 'host' ? `${e.ip}/32` : `${e.ip}/${e.prefix}`)) ?? null;
  };
  const [from, to] = [at(rule.source), at(rule.destination)];
  const [fromPorts, toPorts] = [portsOf(rule.sourcePort), portsOf(rule.destinationPort)];
  if (!from || !fromPorts || !to || !toPorts) return null;
  return from.flatMap((srcCidr) =>
    fromPorts.flatMap((srcPort) =>
      to.flatMap((dstCidr) =>
        toPorts.map((dstPort) => ({
          policy: rule.action === 'permit' ? ('allow' as const) : ('deny' as const),
          ipVersion: 'ipv4' as const,
          protocol,
          srcCidr,
          srcPort,
          dstCidr,
          dstPort,
        })),
      ),
    ),
  );
}

/** An access list on what comes in from a VLAN, as rows of the list of the network. */
export function networkRules(
  acl: Acl,
  groups: readonly ObjectGroup[],
  vlan: number,
  /**
   * The networks of the VLAN, for a list that was on its address: that one never saw the traffic
   * between two devices of the VLAN, while this one does.
   */
  inside: readonly string[],
): { rules: NewNetworkRule[]; lost: string[] } {
  const rules: NewNetworkRule[] = [];
  const lost: string[] = [];
  const add = (comment: string, row: Omit<NewNetworkRule, 'vlan' | 'comment'>) =>
    rules.push({ comment, ...row, vlan: String(vlan) });
  const whole = (policy: 'allow' | 'deny', cidr: string) => ({
    policy,
    ipVersion: 'ipv4' as const,
    protocol: 'any' as const,
    srcCidr: cidr,
    srcPort: 'any',
    dstCidr: cidr,
    dstPort: 'any',
  });
  for (const cidr of inside) add(`${acl.name}: inside VLAN ${vlan}`, whole('allow', cidr));
  const names = new Map(groups.map((g) => [g.name, g.name]));
  let remark: string | undefined;
  for (const e of acl.entries) {
    if (e.action === 'remark') {
      remark = e.remark;
      continue;
    }
    const list = aclRules(e, groups, names, 'meraki')?.map((r) => rows(r, groups));
    if (list?.every((r) => r !== null))
      for (const row of list.flat()) add(remark ?? acl.name, row!);
    else lost.push(e.text.trim());
    remark = undefined;
  }
  const last = rules.at(-1);
  const closed =
    last?.protocol === 'any' &&
    [last.srcCidr, last.dstCidr].every((x) => x === 'any') &&
    rules.length > inside.length;
  if (acl.implicit !== 'permit' && !closed) add(`${acl.name}: the rest`, whole('deny', 'any'));
  return { rules, lost };
}

// ---- the calls ----------------------------------------------------------------------------

/** "{serial1}": what only the user, or an earlier answer, can say. */
const PLACE = /\{(\w+)\}/g;
const placesIn = (text: string) => [...text.matchAll(PLACE)].map((m) => m[1]!);

/** The access policies are made on the Dashboard, with their RADIUS servers and keys. */
const accessPolicy = (d: { dot1x: boolean; mab: boolean }) =>
  d.dot1x && d.mab ? '{policyHybrid}' : d.mab ? '{policyMab}' : '{policyDot1x}';

function portBody(p: NewPort, poe: boolean): Record<string, unknown> {
  const l2 = p.l2;
  const access = !l2 || l2.access;
  const native = l2 && !l2.blocked ? l2.untagged : undefined;
  const allowed =
    l2 &&
    (native === undefined ? l2.tagged : vlanSetAdd(l2.tagged, [{ from: native, to: native }]));
  return {
    ...(p.description ? { name: p.description } : {}),
    enabled: !p.shutdown,
    ...(access
      ? { type: 'access', vlan: l2?.untagged ?? 1, voiceVlan: l2?.voice ?? null }
      : {
          type: 'trunk',
          vlan: native ?? null,
          allowedVlans: allowed!.all ? 'all' : formatVlanSet(allowed!),
        }),
    ...(poe ? { poeEnabled: !p.poeOff } : {}),
    rstpEnabled: true,
    stpGuard: p.bpduguard ? 'bpdu guard' : 'disabled',
    ...(access ? {} : { stpPortFastTrunk: !!p.edge }),
    ...(!access
      ? {}
      : p.dot1x
        ? {
            accessPolicyType: 'Custom access policy',
            accessPolicyNumber: accessPolicy(p.dot1x),
          }
        : p.security
          ? p.security.sticky
            ? {
                accessPolicyType: 'Sticky MAC allow list',
                stickyMacAllowList: p.security.macs.map((m) => m.mac),
                stickyMacAllowListLimit: p.security.maximum ?? 1,
              }
            : {
                accessPolicyType: 'MAC allow list',
                macAllowList: p.security.macs.map((m) => m.mac),
              }
          : { accessPolicyType: 'Open' }),
  };
}

const network = (ip: string, prefix: number) => formatPrefix(networkOf({ ip, prefix }));

const contains = (i: NewVlanInterface, ip: string | undefined) => {
  const a = i.l3?.addresses[0];
  return !!a && !!ip && network(ip, a.prefix) === network(a.ip, a.prefix);
};

export function merakiCalls(c: NewSwitchConfig): MerakiCall[] {
  const out: MerakiCall[] = [];
  const { members, hostname } = c.target;
  const stacked = members.length > 1;
  const serial = (member: number) => `{serial${member}}`;
  const name = (member: number) => (stacked ? `${hostname}-${member}` : hostname);

  for (const m of members)
    out.push({
      method: 'PUT',
      path: `/devices/${serial(m.member)}`,
      body: {
        name: name(m.member),
        ...(c.location ? { notes: c.location.slice(0, 255) } : {}),
      },
      note: `The name of the ${m.model}`,
    });
  if (stacked)
    out.push({
      method: 'POST',
      path: '/networks/{network}/switch/stacks',
      body: { name: hostname, serials: members.map((m) => serial(m.member)) },
      note: 'The stack: its cables are already in place',
      gives: { name: 'stack', field: 'id' },
    });

  const poe = new Map(c.target.ports.map((p) => [p.name, p.poe]));
  for (const p of c.ports) {
    const at = merakiPort(p.name);
    out.push({
      method: 'PUT',
      path: `/devices/${serial(at.member)}/switch/ports/${encodeURIComponent(at.id)}`,
      body: portBody(p, poe.get(p.name) ?? false),
      note: p.name,
    });
  }
  for (const l of c.lags)
    out.push({
      method: 'POST',
      path: '/networks/{network}/switch/linkAggregations',
      body: {
        switchPorts: l.members.map((name) => {
          const at = merakiPort(name);
          return { serial: serial(at.member), portId: at.id };
        }),
      },
      note: `${l.name}${l.description ? ` (${l.description})` : ''}, with LACP`,
    });

  // The areas first: an interface goes in one that is there.
  const [ospf] = c.ospf;
  if (ospf)
    out.push({
      method: 'PUT',
      path: '/networks/{network}/switch/routing/ospf',
      body: {
        enabled: true,
        areas: ospf.areas.map((a) => ({
          areaId: a.id,
          areaName: `Area ${a.id}`,
          areaType: a.type ?? 'normal',
        })),
      },
      note: 'OSPF, for the whole network',
    });
  const routing = stacked
    ? '/networks/{network}/switch/stacks/{stack}/routing'
    : `/devices/${serial(1)}/switch/routing`;
  const gateway = c.routes.find((r) => r.prefix === 0)?.gateway;
  // The first interface is the one that has to have the default gateway.
  const svis = [...c.svis].sort(
    (a, b) => Number(contains(b, gateway)) - Number(contains(a, gateway)),
  );
  for (const i of svis) {
    const a = i.l3!.addresses[0]!;
    const { ospf: area, helpers } = i.l3!;
    const id = `vlan${i.vlan}`;
    out.push({
      method: 'POST',
      path: `${routing}/interfaces`,
      body: {
        name: i.description ?? c.vlans.find((v) => v.id === i.vlan)?.name ?? `VLAN ${i.vlan}`,
        subnet: network(a.ip, a.prefix),
        interfaceIp: a.ip,
        vlanId: i.vlan,
        ...(contains(i, gateway) ? { defaultGateway: gateway } : {}),
        ...(area
          ? {
              ospfSettings: {
                area: area.area,
                ...(area.cost !== undefined ? { cost: area.cost } : {}),
                isPassiveEnabled: area.passive,
              },
            }
          : {}),
      },
      note: `The address of VLAN ${i.vlan}`,
      ...(helpers.length > 0 ? { gives: { name: id, field: 'interfaceId' } } : {}),
    });
    if (helpers.length > 0)
      out.push({
        method: 'PUT',
        path: `${routing}/interfaces/{${id}}/dhcp`,
        body: { dhcpMode: 'dhcpRelay', dhcpRelayServerIps: helpers },
        note: `The DHCP servers of VLAN ${i.vlan}`,
      });
  }
  const advertise = ospf?.redistribute.includes('static');
  for (const r of c.routes) {
    if (r.prefix === 0) continue;
    const subnet = `${r.ip}/${r.prefix}`;
    out.push({
      method: 'POST',
      path: `${routing}/staticRoutes`,
      body: {
        name: r.name ?? subnet,
        subnet,
        nextHopIp: r.gateway,
        ...(ospf ? { advertiseViaOspfEnabled: !!advertise } : {}),
      },
      note: `The route to ${subnet}`,
    });
  }
  if (c.rules?.length)
    out.push({
      method: 'PUT',
      path: '/networks/{network}/switch/accessControlLists',
      body: { rules: c.rules },
      note: 'The access list of every switch of the network: it takes the place of the one there',
    });
  // Last: after it the switch may be somewhere else.
  if (c.cloud) {
    const { vlan, address, gateway: via } = c.cloud;
    out.push({
      method: 'PUT',
      path: `/devices/${serial(1)}/managementInterface`,
      body: {
        wan1: address
          ? {
              usingStaticIp: true,
              staticIp: address.ip,
              staticSubnetMask: prefixToMask(address.prefix),
              staticGatewayIp: via ?? '{gateway}',
              staticDns: ['{dns}'],
              vlan,
            }
          : { usingStaticIp: false, vlan },
      },
      note: 'The management address',
      ...(address ? { optional: true } : {}),
    });
  }
  return out;
}

/** The names of a call that only the user knows. */
export const placesOf = (call: MerakiCall): string[] => [
  ...new Set([...placesIn(call.path), ...placesIn(JSON.stringify(call.body))]),
];

/** The calls as text: a line for the call and one for its body, as in the API reference. */
export function writeMeraki(c: NewSwitchConfig, calls: readonly MerakiCall[]): string {
  const out = [
    `# ${c.target.hostname}: calls of the Meraki Dashboard API v1, made by Network Config Viewer.`,
    '# The app does not run them: use its script, or any client of the API.',
    '#   {network}: the ID of the network, with the switch already in it',
    ...c.target.members.map((m) => `#   {serial${m.member}}: the serial number of the ${m.model}`),
  ];
  const places = new Set(calls.flatMap(placesOf));
  const given = new Set(calls.flatMap((x) => (x.gives ? [x.gives.name] : [])));
  const say = (place: string, text: string) => {
    if (places.has(place)) out.push(`#   {${place}}: ${text}`);
  };
  const policy = (kind: string) =>
    `the number of the access policy with ${kind}, to make on the Dashboard with its RADIUS servers`;
  say('policyDot1x', policy('802.1X'));
  say('policyMab', policy('the authentication of the MAC address'));
  say('policyHybrid', policy('802.1X and the authentication of the MAC address'));
  say('gateway', 'the default gateway of the management address');
  say('dns', 'the DNS server of the management address');
  const line = (text: string) => text.replace(/\s+/g, ' ').trim();
  calls.forEach((call, n) => {
    out.push('', `# ${n + 1}. ${line(call.note)}`);
    if (call.gives && given.has(call.gives.name))
      out.push(`#    {${call.gives.name}} is "${call.gives.field}" of the answer`);
    if (call.path.endsWith('/accessControlLists'))
      for (const x of c.lostRules ?? [])
        out.push(`#    not converted, VLAN ${x.vlan}: ${line(x.text)}`);
    out.push(`${call.method} ${call.path}`, json(call.body));
  });
  return `${out.join('\n')}\n`;
}

/** The body on one line, with the lists of rules one for each line. */
function json(body: Record<string, unknown>): string {
  const rules = body['rules'];
  const flat = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(flat).join(', ')}]`;
    if (typeof v === 'object' && v !== null)
      return `{${Object.entries(v)
        .map(([k, x]) => `${JSON.stringify(k)}: ${flat(x)}`)
        .join(', ')}}`;
    return JSON.stringify(v);
  };
  return Array.isArray(rules)
    ? `{"rules": [\n${rules.map((r) => `  ${flat(r)}`).join(',\n')}\n]}`
    : flat(body);
}

// ---- the network they make --------------------------------------------------------------------

type Doc = Record<string, unknown>;

/** The answers a network gives once the calls are done, as the app reads them from any network. */
export function merakiNetwork(target: SwitchTargetInfo, calls: readonly MerakiCall[]): string {
  const devices: Doc[] = target.members.map((m) => ({
    serial: `{serial${m.member}}`,
    model: m.model,
    productType: 'switch',
    networkId: '{network}',
  }));
  const ports: Doc[] = target.ports.map((p) => {
    const at = merakiPort(p.name);
    // As they are born.
    return {
      serial: `{serial${at.member}}`,
      portId: at.id,
      enabled: true,
      poeEnabled: p.poe,
      type: 'trunk',
      vlan: 1,
      allowedVlans: 'all',
      stpGuard: 'disabled',
      accessPolicyType: 'Open',
    };
  });
  const collections: Record<string, Doc[]> = {
    network: [{ id: '{network}', name: target.hostname }],
    devices,
    'devices/switch/ports': ports,
  };
  const push = (key: string, doc: Doc) => (collections[key] ??= []).push(doc);
  const given = (call: MerakiCall): Doc =>
    call.gives ? { [call.gives.field]: `{${call.gives.name}}` } : {};
  for (const call of calls) {
    const { path, body } = call;
    const owner: Doc = path.includes('/stacks/')
      ? { stackId: '{stack}' }
      : { serial: /^\/devices\/([^/]+)/.exec(path)?.[1] };
    const port = /^\/devices\/([^/]+)\/switch\/ports\/(.+)$/.exec(path);
    const relay = /\/routing\/interfaces\/([^/]+)\/dhcp$/.exec(path);
    if (port)
      Object.assign(
        ports.find((p) => p['serial'] === port[1] && p['portId'] === decodeURIComponent(port[2]!))!,
        body,
      );
    else if (relay)
      push('switch/routing/interfaces/dhcp', { ...owner, interfaceId: relay[1], ...body });
    else if (path.endsWith('/managementInterface'))
      push('devices/managementInterface', { ...owner, ...body });
    else if (path.endsWith('/routing/interfaces'))
      push('switch/routing/interfaces', { ...owner, ...given(call), ...body });
    else if (path.endsWith('/routing/staticRoutes'))
      push('switch/routing/staticRoutes', { ...owner, ...body });
    else if (path.endsWith('/switch/stacks')) push('switch/stacks', { ...given(call), ...body });
    else if (path.endsWith('/linkAggregations')) push('switch/linkAggregations', body);
    else if (path.endsWith('/accessControlLists'))
      for (const r of body['rules'] as Doc[]) push('switch/accessControlLists', r);
    else if (/^\/devices\/[^/]+$/.test(path))
      Object.assign(
        devices.find((d) => d['serial'] === owner['serial'])!,
        body,
      );
  }
  return `${JSON.stringify({ merakiApi: { name: target.hostname }, collections, state: {} }, null, 2)}\n`;
}

/** The new switch read from the network the calls make; null when it is not recognized. */
export function readMeraki(
  target: SwitchTargetInfo,
  calls: readonly MerakiCall[],
): { model: DeviceModel; network: DeviceModel } | null {
  const text = merakiNetwork(target, calls);
  const analysis = analyzeText(text);
  if (analysis.detection.os?.value !== 'meraki') return null;
  const network = buildModel(splitLines(text), analysis.tree, modelHints(analysis.detection));
  const own = network?.managedSwitches?.[0];
  return network && own ? { network, model: managedSwitchModel(network, own) } : null;
}
