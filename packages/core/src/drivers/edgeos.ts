// Ubiquiti EdgeOS driver for EdgeRouters (#63): the configuration as "show configuration
// commands" (one "set" command per line) or as config.boot (the same tree with braces, in the
// backup of the web interface). Both become the same statements, each word with its line, so
// every element points to the lines it comes from in either form.
//
// The firewall follows EdgeOS: named rulesets bound to an interface in three directions ("in"
// for the flows that come in from it, "out" for those that go out of it, "local" for those to
// the router itself), each with its rules in the order of their numbers and its default action,
// which becomes the last rule of the ruleset. An interface without a ruleset lets everything
// through. The rules match the state of the connection, and the answers of a connection go
// through the rulesets again ("state established"). The destination NAT (and the port forward
// of the wizard) changes the destination before the rules, which see the translated one; the
// source NAT and the masquerade change the source on the way out. The names of the statements
// follow the documentation of EdgeOS 2.0: to be checked against real configurations.

import { isIpv4, networkOf, parsePrefix } from '../model/ip';
import {
  emptyContext,
  type AddressObject,
  type Bgp,
  type BgpNeighbor,
  type ConnectionState,
  type DeviceModel,
  type FeatureCode,
  type FirewallPolicy,
  type Interface,
  type InterfaceKind,
  type IpsecPhase2,
  type IpsecTunnel,
  type ModelWarning,
  type NatRule,
  type NatSide,
  type Ospf,
  type PolicyRoute,
  type PrefixList,
  type RouteMap,
  type ServiceObject,
  type ServicePorts,
  type Src,
  type StaticRoute,
} from '../model/types';
import { setWords, unquoteWord } from '../syntax/set';
import type { DriverInput } from './cisco';
import { DriverContext, type SymbolKind } from './context';

/** Reads the configuration of an EdgeRouter into the neutral model. */
export function buildEdgeosModel(input: DriverInput): DeviceModel {
  return new EdgeosReader(input).read();
}

// ---- statements ----------------------------------------------------------------------

/** A block of config.boot: the lines of its braces. */
interface Block {
  line: number;
  end: number;
}

/** A word of a statement, on its line; in config.boot, the block it opens. */
interface Word {
  word: string;
  line: number;
  from: number;
  to: number;
  block?: Block;
}

/** A statement: its path of words, and the line of its last word. */
interface Statement {
  line: number;
  words: Word[];
}

/** The statements of "show configuration commands", or of config.boot, with their blocks. */
export function edgeosStatements(lines: string[]): {
  statements: Statement[];
  blocks: Block[];
  braces: boolean;
} {
  const first = lines.find((l) => l.trim() !== '' && !isComment(l.trim()));
  const braces = first !== undefined && /\{\s*$/.test(first) && !/^\s*set\s/.test(first);
  const statements: Statement[] = [];
  const blocks: Block[] = [];
  if (!braces) {
    lines.forEach((raw, index) => {
      const all = setWords(raw);
      if (all[0]?.word !== 'set') return;
      statements.push({
        line: index + 1,
        words: all.slice(1).map((w) => ({ ...w, word: unquoteWord(w.word), line: index + 1 })),
      });
    });
    return { statements, blocks, braces };
  }
  const stack: { words: Word[]; block: Block; children: number }[] = [];
  lines.forEach((raw, index) => {
    const line = index + 1;
    const text = raw.trim();
    if (text === '' || isComment(text)) return;
    if (text === '}') {
      const open = stack.pop();
      if (!open) return;
      open.block.end = line;
      // An empty block is a statement of its own: "vif 20 {" "}".
      if (open.children === 0)
        statements.push({
          line: open.block.line,
          words: [...stack.flatMap((f) => f.words), ...open.words],
        });
      return;
    }
    const opens = /\{\s*$/.test(text);
    const words: Word[] = setWords(raw)
      .filter((w) => w.word !== '{')
      .map((w) => ({ ...w, word: unquoteWord(w.word), line }));
    if (stack.length > 0) stack.at(-1)!.children++;
    if (opens) {
      const block: Block = { line, end: lines.length };
      blocks.push(block);
      for (const w of words) w.block = block;
      stack.push({ words, block, children: 0 });
      return;
    }
    statements.push({ line, words: [...stack.flatMap((f) => f.words), ...words] });
  });
  return { statements, blocks, braces };
}

const isComment = (text: string) => text.startsWith('#') || text.startsWith('/*');

// ---- tables --------------------------------------------------------------------------

/** Ports by the names of /etc/services that the rules may use. */
const PORT_NAMES: Record<string, number> = {
  ftp: 21,
  ssh: 22,
  telnet: 23,
  smtp: 25,
  domain: 53,
  dns: 53,
  bootps: 67,
  bootpc: 68,
  tftp: 69,
  http: 80,
  www: 80,
  pop3: 110,
  ntp: 123,
  imap: 143,
  snmp: 161,
  bgp: 179,
  ldap: 389,
  https: 443,
  'microsoft-ds': 445,
  isakmp: 500,
  syslog: 514,
  submission: 587,
  ldaps: 636,
  imaps: 993,
  pop3s: 995,
  openvpn: 1194,
  'ms-sql-s': 1433,
  'ipsec-nat-t': 4500,
  'ms-wbt-server': 3389,
  rdp: 3389,
};

const ICMP_TYPES: Record<string, number> = {
  'echo-reply': 0,
  'destination-unreachable': 3,
  'source-quench': 4,
  redirect: 5,
  'echo-request': 8,
  'time-exceeded': 11,
  'parameter-problem': 12,
};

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
  sctp: 132,
};

/** Rulesets and NAT rules: the statements of the system that say nothing about the network. */
/** Services of EdgeOS that the views do not show. */
const OTHER_SERVICES = new Set([
  'dhcp-server',
  'dhcpv6-server',
  'dhcp-relay',
  'dns',
  'mdns',
  'ntp',
  'pppoe-server',
  'telnet',
  'udapi-server',
  'ubnt-discover',
  'ubnt-discover-server',
  'unms',
  'upnp',
  'upnp2',
  'webproxy',
]);

const IGNORED_TOP = new Set(['system', 'traffic-control', 'traffic-policy', 'load-balance']);

// ---- pending elements ----------------------------------------------------------------

/** Lines of an element: its statements, and in config.boot the block that names it. */
type Lines = [number, number][];

interface Side {
  addresses: string[];
  negate: boolean;
  addressGroups: string[];
  networkGroups: string[];
  ports?: string;
  portGroups: string[];
}

const emptySide = (): Side => ({
  addresses: [],
  negate: false,
  addressGroups: [],
  networkGroups: [],
  portGroups: [],
});

interface RawRule {
  number: number;
  lines: Lines;
  action?: string;
  description?: string;
  disabled: boolean;
  log: boolean;
  protocol?: string;
  source: Side;
  destination: Side;
  states: ConnectionState[];
  icmp?: string;
  ipsec?: string;
  time: boolean;
  /** "modify" rulesets (policy routing): the table or the load-balance group. */
  modifyTable?: string;
}

interface Ruleset {
  name: string;
  modify: boolean;
  lines: Lines;
  defaultAction?: { action: string; line: number };
  description?: string;
  rules: Map<number, RawRule>;
}

interface Binding {
  iface: string;
  direction: 'in' | 'out' | 'local';
  modify: boolean;
  line: number;
}

interface RawNat {
  number: number;
  lines: Lines;
  type?: string;
  description?: string;
  disabled: boolean;
  exclude: boolean;
  inbound?: string;
  outbound?: string;
  protocol?: string;
  source: Side;
  destination: Side;
  translationAddress?: string;
  translationPort?: string;
}

interface RawForward {
  number: number;
  lines: Lines;
  description?: string;
  protocol?: string;
  originalPort?: string;
  address?: string;
  port?: string;
}

interface Proposal {
  encryption?: string;
  hash?: string;
  dh?: number;
}

interface IkeGroup {
  proposals: Map<number, Proposal>;
  version?: number;
  lifetime?: number;
  dpd: boolean;
  mode?: string;
}

interface EspGroup {
  proposals: Map<number, Proposal>;
  pfs?: string;
  lifetime?: number;
  mode?: string;
}

interface Peer {
  address: string;
  lines: Lines;
  description?: string;
  ikeGroup?: string;
  localAddress?: string;
  auth?: string;
  localId?: string;
  remoteId?: string;
  initiate?: boolean;
  vti?: string;
  vtiEsp?: string;
  defaultEsp?: string;
  tunnels: Map<string, { local?: string; remote?: string; esp?: string; disabled: boolean }>;
}

interface PendingRoute {
  route: StaticRoute;
  lines: Lines;
}

class EdgeosReader {
  private readonly ctx: DriverContext;
  private readonly context = emptyContext('root');
  private readonly features = new Set<FeatureCode>();
  private readonly warnings: ModelWarning[] = [];
  private readonly interfaces = new Map<string, Interface & { lines: Lines }>();
  private readonly bindings: Binding[] = [];
  private readonly rulesets = new Map<string, Ruleset>();
  private readonly addressGroups = new Map<
    string,
    { members: string[]; lines: Lines; comment?: string }
  >();
  private readonly networkGroups = new Map<
    string,
    { members: string[]; lines: Lines; comment?: string }
  >();
  private readonly portGroups = new Map<
    string,
    { members: string[]; lines: Lines; comment?: string }
  >();
  private readonly nat = new Map<number, RawNat>();
  private readonly forwards = new Map<number, RawForward>();
  private forward: {
    wan?: string;
    lan: string[];
    autoFirewall: boolean;
    hairpin: boolean;
    lines: Lines;
  } = { lan: [], autoFirewall: false, hairpin: false, lines: [] };
  private readonly routes = new Map<string, PendingRoute>();
  private bgp?: Bgp & { lines: Lines };
  private ospf?: Ospf;
  private readonly prefixLists = new Map<string, PrefixList>();
  private readonly routeMaps = new Map<string, RouteMap>();
  private readonly ikeGroups = new Map<string, IkeGroup>();
  private readonly espGroups = new Map<string, EspGroup>();
  private readonly peers = new Map<string, Peer>();
  private ipsecInterfaces: string[] = [];
  private natExclude = false;
  private natTraversal?: boolean;
  private hostname?: string;
  private location?: DeviceModel['location'];
  private listen?: { ip: string; line: number };
  private lldp?: { on: boolean; line: number };
  /** The statement path of each line, for the sections of the coverage. */
  private readonly pathOfLine = new Map<number, string>();

  constructor(private readonly input: DriverInput) {
    this.ctx = new DriverContext(input.lines);
  }

  read(): DeviceModel {
    const { statements, blocks } = edgeosStatements(this.input.lines);
    this.input.lines.forEach((raw, i) => {
      if (isComment(raw.trim())) this.ctx.ignored(i + 1);
    });
    for (const st of statements) {
      const p = st.words.map((w) => w.word);
      this.pathOfLine.set(st.line, sectionOf(p));
      this.readStatement(st, p);
    }
    // The braces of a block are understood when something in it is, ignored otherwise.
    for (const b of [...blocks].reverse()) {
      let status: 'understood' | 'ignored' | null = null;
      for (let l = b.line + 1; l < b.end && status !== 'understood'; l++) {
        const s = this.ctx.lineStatus(l);
        if (s === 'understood') status = 'understood';
        else if (s === 'ignored') status = 'ignored';
      }
      // An empty block is a statement of its own, on the line that opens it.
      if (status === null && b.end === b.line + 1) {
        const s = this.ctx.lineStatus(b.line);
        if (s === 'understood' || s === 'ignored') status = s;
      }
      for (const l of [b.line, b.end]) {
        if (status === 'understood') this.ctx.understood(l);
        else if (status === 'ignored') this.ctx.ignored(l);
      }
      const words = this.pathOfLine.get(b.line + 1);
      if (words) {
        this.pathOfLine.set(b.line, words);
        this.pathOfLine.set(b.end, words);
      }
    }
    this.finish();
    return this.model();
  }

  private model(): DeviceModel {
    const interfaces = [...this.interfaces.values()].map(({ lines, ...iface }) => ({
      ...iface,
      src: srcOf(lines),
    }));
    const hostname = this.hostname ?? this.input.hostname;
    const management = this.management(interfaces);
    return {
      vendor: 'ubiquiti',
      os: 'edgeos',
      ...(this.input.version ? { version: this.input.version } : {}),
      ...(this.input.model ? { model: this.input.model } : {}),
      ...(hostname ? { hostname } : {}),
      stack: [],
      interfaces,
      vlans: [],
      contexts: [this.context],
      ...(management ? { management } : {}),
      ...(this.location ? { location: this.location } : {}),
      ...(this.lldp
        ? {
            discovery: {
              lldp: this.lldp.on,
              cdp: false,
              src: [[this.lldp.line, this.lldp.line] as const],
            },
          }
        : {}),
      features: [...this.features].sort(),
      references: this.ctx.references(),
      coverage: this.ctx.coverage((line) => this.pathOfLine.get(line) ?? 'other'),
      warnings: this.warnings,
    };
  }

  // ---- helpers ----

  private ref(word: Word | undefined, kind: SymbolKind | SymbolKind[]) {
    if (word && word.word) this.ctx.refAt(word.line, word.from, word.to, kind, word.word);
  }

  private define(kind: SymbolKind, word: Word | undefined) {
    if (word) this.ctx.define(kind, word.word, word.block?.line ?? word.line);
  }

  /** The lines of an element named by the word at "depth" of a statement. */
  private touch(lines: Lines, st: Statement, depth: number) {
    lines.push([st.line, st.line]);
    const b = st.words[depth]?.block;
    if (b) lines.push([b.line, b.end]);
  }

  // ---- statements ----

  private readStatement(st: Statement, p: string[]) {
    const line = st.line;
    const ok = (value: boolean) => {
      if (value) this.ctx.understood(line);
    };
    switch (p[0]) {
      case 'interfaces':
        return ok(this.readInterface(st, p));
      case 'firewall':
        return ok(this.readFirewall(st, p));
      case 'service':
        return ok(this.readService(st, p));
      case 'protocols':
        return ok(this.readProtocols(st, p));
      case 'policy':
        return ok(this.readPolicy(st, p));
      case 'vpn':
        return ok(this.readVpn(st, p));
      case 'port-forward':
        return ok(this.readForward(st, p));
      case 'system':
        if (p[1] === 'host-name' && p[2]) {
          this.hostname = p[2];
          return ok(true);
        }
        if (p[1] === 'domain-name' && p[2]) return ok(true);
        if (p[1] === 'gateway-address' && p[2] && isIpv4(p[2])) {
          this.route('0.0.0.0/0', p[2], undefined, st, 1);
          return ok(true);
        }
        this.ctx.ignored(line);
        return;
      default:
        if (IGNORED_TOP.has(p[0] ?? '')) this.ctx.ignored(line);
    }
  }

  // ---- interfaces ----

  private iface(name: string, kind: InterfaceKind, st: Statement, depth: number) {
    let i = this.interfaces.get(name);
    if (!i) {
      i = { name, kind, shutdown: false, ipv4: [], src: [], lines: [] };
      this.interfaces.set(name, i);
      this.ctx.define('interface', name, st.words[depth]?.block?.line ?? st.line);
    }
    this.touch(i.lines, st, depth);
    return i;
  }

  private readInterface(st: Statement, p: string[]): boolean {
    const type = p[1];
    const name = p[2];
    if (!type || !name) return false;
    const kind = interfaceKind(type);
    if (!kind) return false;
    const port = this.iface(name, kind, st, 2);
    return this.readInterfaceBody(port, p.slice(3), st, 3);
  }

  /** What follows the name of an interface, a "vif" or a "pppoe": the same statements. */
  private readInterfaceBody(
    port: Interface & { lines: Lines },
    rest: string[],
    st: Statement,
    at: number,
  ): boolean {
    const words = st.words;
    switch (rest[0]) {
      case undefined:
        return true;
      case 'address': {
        const value = rest[1];
        if (value === 'dhcp') {
          port.dhcpClient = true;
          return true;
        }
        if (value === 'dhcpv6') return true;
        const [ip, len] = (value ?? '').split('/');
        if (!ip || !isIpv4(ip) || len === undefined)
          return value !== undefined && value.includes(':');
        port.ipv4.push({
          ip,
          prefix: Number(len),
          ...(port.ipv4.length > 0 ? { secondary: true } : {}),
        });
        return true;
      }
      case 'description':
        port.description = rest.slice(1).join(' ');
        return true;
      case 'disable':
        port.shutdown = true;
        return true;
      case 'mtu':
        port.mtu = Number(rest[1]);
        return true;
      case 'speed':
        if (rest[1]) port.speed = rest[1];
        return true;
      case 'duplex':
        if (rest[1]) port.duplex = rest[1];
        return true;
      case 'poe':
        if (rest[1] === 'output' && rest[2]) port.poe = { mode: rest[2] };
        return true;
      case 'firewall': {
        const direction = rest[1];
        const kind = rest[2];
        const ruleset = rest[3];
        if (
          (direction !== 'in' && direction !== 'out' && direction !== 'local') ||
          (kind !== 'name' && kind !== 'modify') ||
          !ruleset
        )
          return false;
        this.bindings.push({
          iface: port.name,
          direction,
          modify: kind === 'modify',
          line: st.line,
        });
        this.ref(words[at + 3], 'acl');
        return true;
      }
      case 'vif': {
        const id = rest[1];
        if (!id || !/^\d+$/.test(id)) return false;
        const vif = this.iface(`${port.name}.${id}`, 'subinterface', st, at + 1);
        vif.parent = port.name;
        vif.vlanId = Number(id);
        return this.readInterfaceBody(vif, rest.slice(2), st, at + 2);
      }
      case 'pppoe': {
        const id = rest[1];
        if (!id || !/^\d+$/.test(id)) return false;
        const ppp = this.iface(`pppoe${id}`, 'virtual', st, at + 1);
        ppp.parent = port.name;
        ppp.addressingMode = 'pppoe';
        if (rest[2] === 'user-id' || rest[2] === 'password' || rest[2] === 'default-route')
          return true;
        return this.readInterfaceBody(ppp, rest.slice(2), st, at + 2);
      }
      case 'bond-group': {
        const lag = rest[1];
        if (!lag) return false;
        const parent = this.iface(lag, 'lag', st, at + 1);
        parent.members = [...new Set([...(parent.members ?? []), port.name])];
        port.lag = { group: lag };
        this.ref(words[at + 1], 'interface');
        return true;
      }
      case 'bridge-group':
        if (rest[1] === 'bridge' && rest[2]) {
          const parent = this.iface(rest[2], 'virtual', st, at + 2);
          parent.members = [...new Set([...(parent.members ?? []), port.name])];
          this.ref(words[at + 2], 'interface');
          return true;
        }
        return rest[1] === 'cost' || rest[1] === 'priority';
      case 'mode':
        if (port.kind === 'lag' && rest[1]) {
          for (const m of port.members ?? []) {
            const member = this.interfaces.get(m);
            if (member?.lag) member.lag.mode = rest[1];
          }
          (port as Interface & { bondMode?: string }).bondMode = rest[1];
          return true;
        }
        return port.kind === 'tunnel';
      case 'switch-port': {
        if (rest[1] === 'vlan-aware') return true;
        if (rest[1] !== 'interface' || !rest[2]) return false;
        const member = this.iface(rest[2], 'physical', st, at + 2);
        port.members = [...new Set([...(port.members ?? []), member.name])];
        this.ref(words[at + 2], 'interface');
        if (rest[3] === 'vlan' && rest[4] === 'pvid' && rest[5]) {
          const sp = (member.switchport ??= { mode: 'access' });
          sp.accessVlan = Number(rest[5]);
          sp.nativeVlan = Number(rest[5]);
        } else if (rest[3] === 'vlan' && rest[4] === 'vid' && rest[5]) {
          const sp = (member.switchport ??= { mode: 'trunk' });
          sp.mode = 'trunk';
          const id = Number(rest[5]);
          sp.allowed ??= { all: false, ranges: [] };
          sp.allowed.ranges.push({ from: id, to: id });
        }
        return true;
      }
      case 'ip':
        if (rest[1] === 'ospf') {
          const o = (port.ospf ??= {});
          if (rest[2] === 'cost' && rest[3]) o.cost = Number(rest[3]);
          return true;
        }
        return rest[1] === 'enable-proxy-arp' || rest[1] === 'source-validation';
      // Tunnels: GRE, OpenVPN, WireGuard; read as interfaces, not as tunnels.
      case 'encapsulation':
      case 'local-ip':
      case 'remote-ip':
      case 'remote-host':
      case 'local-port':
      case 'remote-port':
      case 'local-address':
      case 'remote-address':
      case 'shared-secret-key-file':
      case 'tls':
      case 'protocol':
      case 'peer':
      case 'private-key':
      case 'listen-port':
      case 'route-allowed-ips':
      case 'openvpn-option':
      case 'server':
        if (port.kind === 'tunnel') return true;
        return false;
      case 'hw-id':
      case 'mac':
      case 'ipv6':
      case 'dhcp-options':
      case 'dhcpv6-pd':
      case 'traffic-policy':
      case 'redirect':
      case 'hash-policy':
      case 'link-detect':
      case 'flow-control':
      case 'egress-qos':
      case 'ingress-qos':
      case 'aging':
      case 'stp':
      case 'priority':
      case 'hello-time':
      case 'max-age':
      case 'forwarding-delay':
        return true;
      default:
        return false;
    }
  }

  // ---- firewall ----

  private readFirewall(st: Statement, p: string[]): boolean {
    const words = st.words;
    if (p[1] === 'group') return this.readGroup(st, p);
    if (p[1] === 'ipv6-name' || p[1] === 'ipv6-modify') {
      this.ctx.ignored(st.line);
      return false;
    }
    if (p[1] !== 'name' && p[1] !== 'modify') {
      // Global settings: ping, redirects, syn cookies, timeouts of the connections.
      return [
        'all-ping',
        'broadcast-ping',
        'ip-src-route',
        'ipv6-receive-redirects',
        'ipv6-src-route',
        'log-martians',
        'receive-redirects',
        'send-redirects',
        'source-validation',
        'syn-cookies',
        'options',
        'conntrack-expect-table-size',
        'conntrack-hash-size',
        'conntrack-table-size',
        'conntrack-tcp-loose',
        'conntrack-timeout',
      ].includes(p[1] ?? '');
    }
    const name = p[2];
    if (!name) return false;
    let set = this.rulesets.get(name);
    if (!set) {
      set = { name, modify: p[1] === 'modify', lines: [], rules: new Map() };
      this.rulesets.set(name, set);
      this.define('acl', words[2]);
    }
    this.touch(set.lines, st, 2);
    const rest = p.slice(3);
    switch (rest[0]) {
      case undefined:
        return true;
      case 'default-action':
        if (!rest[1]) return false;
        set.defaultAction = { action: rest[1], line: st.line };
        return true;
      case 'description':
        set.description = rest.slice(1).join(' ');
        return true;
      case 'enable-default-log':
        return true;
      case 'rule':
        break;
      default:
        return false;
    }
    const number = Number(rest[1]);
    if (!Number.isInteger(number)) return false;
    let rule = set.rules.get(number);
    if (!rule) {
      rule = {
        number,
        lines: [],
        disabled: false,
        log: false,
        source: emptySide(),
        destination: emptySide(),
        states: [],
        time: false,
      };
      set.rules.set(number, rule);
    }
    this.touch(rule.lines, st, 4);
    const r = rest.slice(2);
    const value = r[1];
    switch (r[0]) {
      case undefined:
        return true;
      case 'action':
        rule.action = value;
        return value !== undefined;
      case 'description':
        rule.description = r.slice(1).join(' ');
        return true;
      case 'disable':
        rule.disabled = true;
        return true;
      case 'log':
        rule.log = value === 'enable';
        return true;
      case 'protocol':
        rule.protocol = value;
        return value !== undefined;
      case 'state':
        if (
          (value === 'new' ||
            value === 'established' ||
            value === 'related' ||
            value === 'invalid') &&
          r[2] === 'enable'
        )
          rule.states.push(value);
        return r[2] === 'enable' || r[2] === 'disable';
      case 'source':
      case 'destination':
        return this.readSide(
          r[0] === 'source' ? rule.source : rule.destination,
          r.slice(1),
          words,
          7,
        );
      case 'icmp':
        if ((r[1] === 'type-name' || r[1] === 'type') && r[2]) {
          rule.icmp = r[2];
          return true;
        }
        return r[1] === 'code';
      case 'ipsec':
        rule.ipsec = value;
        return value === 'match-ipsec' || value === 'match-none';
      case 'time':
        rule.time = true;
        return true;
      case 'modify':
        if ((r[1] === 'table' || r[1] === 'lb-group') && r[2]) {
          rule.modifyTable = `${r[1]} ${r[2]}`;
          return true;
        }
        return r[1] === 'mark' || r[1] === 'dscp' || r[1] === 'connmark';
      default:
        return false;
    }
  }

  /** "address X", "port 80,443", "group address-group G": a side of a rule or of a NAT rule. */
  private readSide(side: Side, r: string[], words: Word[], at: number): boolean {
    switch (r[0]) {
      case 'address': {
        const value = r[1];
        if (!value) return false;
        if (value.startsWith('!')) side.negate = true;
        side.addresses.push(value.replace(/^!/, ''));
        return true;
      }
      case 'port':
        if (!r[1]) return false;
        side.ports = r[1];
        return true;
      case 'group': {
        const name = r[2];
        if (!name) return false;
        const clean = name.replace(/^!/, '');
        if (name.startsWith('!')) side.negate = true;
        if (r[1] === 'address-group') side.addressGroups.push(clean);
        else if (r[1] === 'network-group') side.networkGroups.push(clean);
        else if (r[1] === 'port-group') side.portGroups.push(clean);
        else return false;
        this.ref(words[at + 2], r[1] === 'port-group' ? 'service' : 'address');
        return true;
      }
      case 'mac-address':
        return false;
      default:
        return false;
    }
  }

  private readGroup(st: Statement, p: string[]): boolean {
    const kind = p[2];
    const name = p[3];
    if (!name) return false;
    const map =
      kind === 'address-group'
        ? this.addressGroups
        : kind === 'network-group'
          ? this.networkGroups
          : kind === 'port-group'
            ? this.portGroups
            : undefined;
    if (!map) {
      if (kind === 'ipv6-address-group' || kind === 'ipv6-network-group') this.ctx.ignored(st.line);
      return false;
    }
    let g = map.get(name);
    if (!g) {
      g = { members: [], lines: [] };
      map.set(name, g);
      this.define(kind === 'port-group' ? 'service' : 'address', st.words[3]);
    }
    this.touch(g.lines, st, 3);
    const rest = p.slice(4);
    if (rest[0] === 'description') {
      g.comment = rest.slice(1).join(' ');
      return true;
    }
    if ((rest[0] === 'address' || rest[0] === 'network' || rest[0] === 'port') && rest[1]) {
      g.members.push(rest[1]);
      return true;
    }
    return rest[0] === undefined;
  }

  // ---- services: NAT, GUI, SNMP, LLDP ----

  private readService(st: Statement, p: string[]): boolean {
    switch (p[1]) {
      case 'nat':
        return this.readNat(st, p);
      case 'gui':
      case 'ssh':
        if (p[2] === 'listen-address' && p[3] && isIpv4(p[3])) {
          if (p[1] === 'gui' || !this.listen) this.listen = { ip: p[3], line: st.line };
          return true;
        }
        this.ctx.ignored(st.line);
        return false;
      case 'snmp':
        if (p[2] === 'location' && p[3] !== undefined) {
          this.location = { text: p.slice(3).join(' '), src: [[st.line, st.line]] };
          return true;
        }
        this.ctx.ignored(st.line);
        return false;
      case 'lldp':
        this.lldp ??= { on: true, line: st.line };
        if (p[2] === 'interface' && p[3] === 'all' && p[4] === 'disable')
          this.lldp = { on: false, line: st.line };
        return true;
      default:
        // Services the views do not show; any other is left unknown.
        if (OTHER_SERVICES.has(p[1] ?? '')) this.ctx.ignored(st.line);
        return false;
    }
  }

  private readNat(st: Statement, p: string[]): boolean {
    if (p[2] !== 'rule' || !p[3]) return false;
    const number = Number(p[3]);
    if (!Number.isInteger(number)) return false;
    let rule = this.nat.get(number);
    if (!rule) {
      rule = {
        number,
        lines: [],
        disabled: false,
        exclude: false,
        source: emptySide(),
        destination: emptySide(),
      };
      this.nat.set(number, rule);
    }
    this.touch(rule.lines, st, 3);
    const r = p.slice(4);
    const words = st.words;
    switch (r[0]) {
      case undefined:
        return true;
      case 'type':
        rule.type = r[1];
        return r[1] === 'source' || r[1] === 'destination' || r[1] === 'masquerade';
      case 'description':
        rule.description = r.slice(1).join(' ');
        return true;
      case 'disable':
        rule.disabled = true;
        return true;
      case 'exclude':
        rule.exclude = true;
        return true;
      case 'log':
        return true;
      case 'inbound-interface':
        rule.inbound = r[1];
        this.ref(words[5], 'interface');
        return r[1] !== undefined;
      case 'outbound-interface':
        rule.outbound = r[1];
        this.ref(words[5], 'interface');
        return r[1] !== undefined;
      case 'protocol':
        rule.protocol = r[1];
        return r[1] !== undefined;
      case 'source':
      case 'destination':
        return this.readSide(
          r[0] === 'source' ? rule.source : rule.destination,
          r.slice(1),
          words,
          5,
        );
      case 'translation':
        if (r[1] === 'address' && r[2]) {
          rule.translationAddress = r[2];
          return true;
        }
        if (r[1] === 'port' && r[2]) {
          rule.translationPort = r[2];
          return true;
        }
        return false;
      default:
        return false;
    }
  }

  private readForward(st: Statement, p: string[]): boolean {
    const f = this.forward;
    this.touch(f.lines, st, 0);
    switch (p[1]) {
      case 'auto-firewall':
        f.autoFirewall = p[2] === 'enable';
        return true;
      case 'hairpin-nat':
        f.hairpin = p[2] === 'enable';
        return true;
      case 'wan-interface':
        f.wan = p[2];
        this.ref(st.words[2], 'interface');
        return p[2] !== undefined;
      case 'lan-interface':
        if (p[2]) f.lan.push(p[2]);
        this.ref(st.words[2], 'interface');
        return p[2] !== undefined;
      case 'rule':
        break;
      default:
        return false;
    }
    const number = Number(p[2]);
    if (!Number.isInteger(number)) return false;
    let rule = this.forwards.get(number);
    if (!rule) {
      rule = { number, lines: [] };
      this.forwards.set(number, rule);
    }
    this.touch(rule.lines, st, 2);
    const r = p.slice(3);
    switch (r[0]) {
      case 'description':
        rule.description = r.slice(1).join(' ');
        return true;
      case 'protocol':
        rule.protocol = r[1];
        return true;
      case 'original-port':
        rule.originalPort = r[1];
        return true;
      case 'forward-to':
        if (r[1] === 'address') rule.address = r[2];
        else if (r[1] === 'port') rule.port = r[2];
        else return false;
        return true;
      default:
        return r[0] === undefined;
    }
  }

  // ---- routing ----

  private route(
    dstText: string,
    gateway: string | undefined,
    device: string | undefined,
    st: Statement,
    depth: number,
    table?: string,
  ): PendingRoute | null {
    const dst = parsePrefix(dstText);
    if (!dst || !dstText.includes('/')) return null;
    const key = `${table ?? ''}|${dstText}|${gateway ?? device ?? 'blackhole'}`;
    let r = this.routes.get(key);
    if (!r) {
      r = {
        route: {
          dst,
          ...(gateway ? { gateway } : {}),
          ...(device ? { device } : {}),
          ...(!gateway && !device ? { blackhole: true } : {}),
          ...(table ? { vrf: `table ${table}` } : {}),
          enabled: true,
          kind: 'route',
          src: [],
        },
        lines: [],
      };
      this.routes.set(key, r);
    }
    this.touch(r.lines, st, depth);
    return r;
  }

  private readProtocols(st: Statement, p: string[]): boolean {
    switch (p[1]) {
      case 'static':
        if (p[2] === 'table' && p[3]) return this.readStatic(st, p.slice(4), 4, p[3]);
        return this.readStatic(st, p.slice(2), 2);
      case 'bgp':
        return this.readBgp(st, p);
      case 'ospf':
        return this.readOspf(st, p);
      default:
        this.ctx.ignored(st.line);
        return false;
    }
  }

  /** "route X next-hop Y", "route X blackhole", "interface-route X next-hop-interface I". */
  private readStatic(st: Statement, p: string[], at: number, table?: string): boolean {
    const words = st.words;
    const dst = p[1];
    if (!dst) return false;
    if (p[0] === 'route') {
      if (p[2] === 'next-hop' && p[3] && isIpv4(p[3])) {
        const r = this.route(dst, p[3], undefined, st, at + 3, table);
        if (!r) return false;
        return this.routeOption(r, p.slice(4));
      }
      if (p[2] === 'blackhole') {
        const r = this.route(dst, undefined, undefined, st, at + 2, table);
        if (!r) return false;
        return this.routeOption(r, p.slice(3));
      }
      return p[2] === 'description';
    }
    if (p[0] === 'interface-route' && p[2] === 'next-hop-interface' && p[3]) {
      const r = this.route(dst, undefined, p[3], st, at + 3, table);
      if (!r) return false;
      this.ref(words[at + 3], 'interface');
      return this.routeOption(r, p.slice(4));
    }
    return false;
  }

  private routeOption(r: PendingRoute, rest: string[]): boolean {
    switch (rest[0]) {
      case undefined:
        return true;
      case 'distance':
        r.route.distance = Number(rest[1]);
        return true;
      case 'disable':
        r.route.enabled = false;
        return true;
      case 'description':
        r.route.name = rest.slice(1).join(' ');
        return true;
      default:
        return false;
    }
  }

  private readBgp(st: Statement, p: string[]): boolean {
    const asn = p[2];
    if (!asn) return false;
    const words = st.words;
    const bgp = (this.bgp ??= {
      asn,
      neighbors: [],
      groups: [],
      ranges: [],
      networks: [],
      redistribute: [],
      src: [],
      lines: [],
    });
    this.touch(bgp.lines, st, 2);
    const rest = p.slice(3);
    switch (rest[0]) {
      case undefined:
        return true;
      case 'parameters':
        if (rest[1] === 'router-id' && rest[2]) bgp.routerId = rest[2];
        return true;
      case 'network':
        if (!rest[1]) return false;
        bgp.networks.push({ prefix: rest[1], src: [[st.line, st.line]] });
        return true;
      case 'redistribute':
        if (!rest[1]) return false;
        if (rest[2] === 'route-map' && rest[3]) {
          const existing = bgp.redistribute.find((x) => x.protocol === rest[1]);
          if (existing) existing.routeMap = rest[3];
          else
            bgp.redistribute.push({
              protocol: rest[1],
              routeMap: rest[3],
              src: [[st.line, st.line]],
            });
          this.ref(words[6], 'route-map');
        } else if (!bgp.redistribute.some((x) => x.protocol === rest[1]))
          bgp.redistribute.push({ protocol: rest[1], src: [[st.line, st.line]] });
        return true;
      case 'neighbor':
      case 'peer-group':
        break;
      case 'timers':
      case 'maximum-paths':
        return true;
      default:
        return false;
    }
    const address = rest[1];
    if (!address) return false;
    const group = rest[0] === 'peer-group';
    if (!group && !isIpv4(address)) return false;
    const list = group ? bgp.groups : bgp.neighbors;
    let n = list.find((x) => x.address === address);
    if (!n) {
      n = { address, src: [] };
      list.push(n);
      if (group) this.ctx.define('peer-group', address, st.line);
    }
    (n.src as [number, number][]).push([st.line, st.line]);
    const more = rest.slice(2);
    return this.bgpNeighbor(n, more, words, 5);
  }

  private bgpNeighbor(n: BgpNeighbor, more: string[], words: Word[], at: number): boolean {
    switch (more[0]) {
      case undefined:
        return true;
      case 'remote-as':
        n.remoteAs = more[1];
        return true;
      case 'description':
        n.description = more.slice(1).join(' ');
        return true;
      case 'update-source':
        n.updateSource = more[1];
        return true;
      case 'peer-group':
        n.group = more[1];
        this.ref(words[at + 1], 'peer-group');
        return true;
      case 'shutdown':
        n.shutdown = true;
        return true;
      case 'next-hop-self':
        n.nextHopSelf = true;
        return true;
      case 'route-reflector-client':
        n.routeReflectorClient = true;
        return true;
      case 'route-map':
        if (more[1] === 'import') n.routeMapIn = more[2];
        else if (more[1] === 'export') n.routeMapOut = more[2];
        else return false;
        this.ref(words[at + 2], 'route-map');
        return true;
      case 'prefix-list':
        if (more[1] === 'import') n.prefixListIn = more[2];
        else if (more[1] === 'export') n.prefixListOut = more[2];
        else return false;
        this.ref(words[at + 2], 'prefix-list');
        return true;
      case 'address-family':
      case 'soft-reconfiguration':
      case 'ebgp-multihop':
      case 'password':
      case 'timers':
      case 'default-originate':
      case 'remove-private-as':
      case 'allowas-in':
      case 'maximum-prefix':
        return true;
      default:
        return false;
    }
  }

  private readOspf(st: Statement, p: string[]): boolean {
    const ospf = (this.ospf ??= {
      networks: [],
      areas: [],
      interfaces: [],
      passiveDefault: false,
      passive: [],
      notPassive: [],
      redistribute: [],
      src: [],
    });
    (ospf.src as [number, number][]).push([st.line, st.line]);
    const rest = p.slice(2);
    switch (rest[0]) {
      case 'area': {
        const area = rest[1];
        if (!area) return false;
        if (!ospf.areas.some((a) => a.id === area))
          ospf.areas.push({ id: area, src: [[st.line, st.line]] });
        if (rest[2] === 'network' && rest[3]) {
          ospf.networks.push({ prefix: rest[3], area, src: [[st.line, st.line]] });
          return true;
        }
        if (rest[2] === 'area-type' && rest[3]) {
          if (rest[3] !== 'normal') ospf.areas.find((a) => a.id === area)!.type = rest[3];
          return true;
        }
        return rest[2] === undefined || rest[2] === 'authentication' || rest[2] === 'range';
      }
      case 'parameters':
        if (rest[1] === 'router-id' && rest[2]) ospf.routerId = rest[2];
        return true;
      case 'passive-interface':
        if (rest[1] === 'default') ospf.passiveDefault = true;
        else if (rest[1]) {
          ospf.passive.push(rest[1]);
          this.ref(st.words[3], 'interface');
        }
        return rest[1] !== undefined;
      case 'passive-interface-exclude':
        if (rest[1]) ospf.notPassive.push(rest[1]);
        this.ref(st.words[3], 'interface');
        return rest[1] !== undefined;
      case 'redistribute':
        if (!rest[1]) return false;
        if (!ospf.redistribute.some((x) => x.protocol === rest[1]))
          ospf.redistribute.push({ protocol: rest[1], src: [[st.line, st.line]] });
        return true;
      case 'default-information':
        ospf.defaultOriginate = true;
        return true;
      case 'auto-cost':
      case 'log-adjacency-changes':
      case 'timers':
        return true;
      default:
        return false;
    }
  }

  private readPolicy(st: Statement, p: string[]): boolean {
    const name = p[2];
    if (!name) return false;
    const words = st.words;
    if (p[1] === 'prefix-list') {
      let list = this.prefixLists.get(name);
      if (!list) {
        list = { name, entries: [], src: [] };
        this.prefixLists.set(name, list);
        this.define('prefix-list', words[2]);
      }
      (list.src as [number, number][]).push([st.line, st.line]);
      if (p[3] === 'description') return true;
      if (p[3] !== 'rule' || !p[4]) return p[3] === undefined;
      const seq = Number(p[4]);
      let entry = list.entries.find((e) => e.seq === seq);
      if (!entry) {
        entry = { seq, action: 'permit', prefix: '', src: [] };
        list.entries.push(entry);
      }
      (entry.src as [number, number][]).push([st.line, st.line]);
      switch (p[5]) {
        case 'action':
          entry.action = p[6] === 'deny' ? 'deny' : 'permit';
          return true;
        case 'prefix':
          entry.prefix = p[6] ?? '';
          return true;
        case 'le':
          entry.le = Number(p[6]);
          return true;
        case 'ge':
          entry.ge = Number(p[6]);
          return true;
        case 'description':
        case undefined:
          return true;
        default:
          return false;
      }
    }
    if (p[1] === 'route-map') {
      let map = this.routeMaps.get(name);
      if (!map) {
        map = { name, entries: [], src: [] };
        this.routeMaps.set(name, map);
        this.define('route-map', words[2]);
      }
      (map.src as [number, number][]).push([st.line, st.line]);
      if (p[3] !== 'rule' || !p[4]) return p[3] === undefined || p[3] === 'description';
      const seq = Number(p[4]);
      let entry = map.entries.find((e) => e.seq === seq);
      if (!entry) {
        entry = { seq, action: 'permit', match: [], set: [], src: [] };
        map.entries.push(entry);
      }
      (entry.src as [number, number][]).push([st.line, st.line]);
      switch (p[5]) {
        case 'action':
          entry.action = p[6] === 'deny' ? 'deny' : 'permit';
          return true;
        case 'match':
          entry.match.push(p.slice(6).join(' '));
          if (p[8] === 'prefix-list') this.ref(words[9], 'prefix-list');
          return true;
        case 'set':
          entry.set.push(p.slice(6).join(' '));
          return true;
        case 'description':
        case 'continue':
        case 'on-match':
        case undefined:
          return true;
        default:
          return false;
      }
    }
    return p[1] === 'as-path-list' || p[1] === 'community-list';
  }

  // ---- IPsec ----

  private readVpn(st: Statement, p: string[]): boolean {
    if (p[1] !== 'ipsec') {
      this.ctx.ignored(st.line);
      return false;
    }
    const words = st.words;
    const rest = p.slice(2);
    switch (rest[0]) {
      case 'auto-firewall-nat-exclude':
        this.natExclude = rest[1] === 'enable';
        return true;
      case 'nat-traversal':
        this.natTraversal = rest[1] === 'enable';
        return true;
      case 'ipsec-interfaces':
        if (rest[1] === 'interface' && rest[2]) {
          this.ipsecInterfaces.push(rest[2]);
          this.ref(words[4], 'interface');
          return true;
        }
        return false;
      case 'allow-access-to-local-interface':
      case 'disable-uniqreqids':
      case 'logging':
      case 'nat-networks':
        return true;
      case 'ike-group':
      case 'esp-group':
        return this.readGroupIke(st, rest);
      case 'site-to-site':
        return this.readPeer(st, rest);
      default:
        return false;
    }
  }

  private readGroupIke(st: Statement, rest: string[]): boolean {
    const name = rest[1];
    if (!name) return false;
    const ike = rest[0] === 'ike-group';
    this.define('phase1', st.words[3]);
    const group: IkeGroup | EspGroup = ike
      ? (this.ikeGroups.get(name) ??
        (this.ikeGroups.set(name, { proposals: new Map(), dpd: false }), this.ikeGroups.get(name)!))
      : (this.espGroups.get(name) ??
        (this.espGroups.set(name, { proposals: new Map() }), this.espGroups.get(name)!));
    const r = rest.slice(2);
    switch (r[0]) {
      case undefined:
        return true;
      case 'proposal': {
        const n = Number(r[1]);
        if (!Number.isInteger(n)) return false;
        const prop = group.proposals.get(n) ?? {};
        group.proposals.set(n, prop);
        if (r[2] === 'encryption') prop.encryption = r[3];
        else if (r[2] === 'hash') prop.hash = r[3];
        else if (r[2] === 'dh-group' && ike) prop.dh = Number(r[3]);
        else return r[2] === undefined;
        return true;
      }
      case 'lifetime':
        group.lifetime = Number(r[1]);
        return true;
      case 'key-exchange':
        if (!ike) return false;
        (group as IkeGroup).version = r[1] === 'ikev2' ? 2 : 1;
        return true;
      case 'dead-peer-detection':
        if (!ike) return false;
        (group as IkeGroup).dpd = true;
        return true;
      case 'mode':
        group.mode = r[1];
        return true;
      case 'pfs':
        if (ike) return false;
        (group as EspGroup).pfs = r[1];
        return true;
      case 'ikev2-reauth':
      case 'compression':
        return true;
      default:
        return false;
    }
  }

  private readPeer(st: Statement, rest: string[]): boolean {
    if (rest[1] !== 'peer' || !rest[2]) return false;
    const words = st.words;
    const address = rest[2];
    let peer = this.peers.get(address);
    if (!peer) {
      peer = { address, lines: [], tunnels: new Map() };
      this.peers.set(address, peer);
      this.ctx.define('phase1', address, words[4]?.block?.line ?? st.line);
    }
    this.touch(peer.lines, st, 4);
    const r = rest.slice(3);
    switch (r[0]) {
      case undefined:
        return true;
      case 'description':
        peer.description = r.slice(1).join(' ');
        return true;
      case 'ike-group':
        peer.ikeGroup = r[1];
        this.ref(words[6], 'phase1');
        return true;
      case 'default-esp-group':
        peer.defaultEsp = r[1];
        this.ref(words[6], 'phase1');
        return true;
      case 'local-address':
        peer.localAddress = r[1];
        return true;
      case 'connection-type':
        peer.initiate = r[1] === 'initiate';
        return true;
      case 'authentication':
        if (r[1] === 'mode') peer.auth = r[2] === 'pre-shared-secret' ? 'psk' : 'signature';
        else if (r[1] === 'id') peer.localId = r[2];
        else if (r[1] === 'remote-id') peer.remoteId = r[2];
        // The secret, the certificates: they stay in the configuration.
        return true;
      case 'vti':
        if (r[1] === 'bind' && r[2]) {
          peer.vti = r[2];
          this.ref(words[7], 'interface');
          return true;
        }
        if (r[1] === 'esp-group' && r[2]) {
          peer.vtiEsp = r[2];
          this.ref(words[7], 'phase1');
          return true;
        }
        return false;
      case 'tunnel': {
        const id = r[1];
        if (!id) return false;
        const t = peer.tunnels.get(id) ?? { disabled: false };
        peer.tunnels.set(id, t);
        switch (r[2]) {
          case 'local':
            if (r[3] === 'prefix') t.local = r[4];
            return r[3] === 'prefix' || r[3] === 'port';
          case 'remote':
            if (r[3] === 'prefix') t.remote = r[4];
            return r[3] === 'prefix' || r[3] === 'port';
          case 'esp-group':
            t.esp = r[3];
            this.ref(words[8], 'phase1');
            return true;
          case 'disable':
            t.disabled = true;
            return true;
          case 'allow-nat-networks':
          case 'allow-public-networks':
          case 'protocol':
          case undefined:
            return true;
          default:
            return false;
        }
      }
      case 'dhcp-interface':
      case 'ikev2-reauth':
        return true;
      default:
        return false;
    }
  }

  // ---- after the last statement ----

  private finish() {
    const c = this.context;
    for (const i of this.interfaces.values()) {
      const mode = (i as Interface & { bondMode?: string }).bondMode;
      delete (i as Interface & { bondMode?: string }).bondMode;
      if (mode)
        for (const m of i.members ?? []) {
          const member = this.interfaces.get(m);
          if (member?.lag) member.lag.mode = mode;
        }
    }
    if ([...this.interfaces.values()].some((i) => i.kind === 'lag')) this.features.add('lag');
    if ([...this.interfaces.values()].some((i) => i.poe)) this.features.add('poe');

    // Objects.
    c.addresses.push({
      name: 'any',
      type: 'subnet',
      subnet: { ip: '0.0.0.0', prefix: 0 },
      inline: true,
      src: [],
    });
    for (const [name, g] of [...this.addressGroups, ...this.networkGroups]) {
      const members = g.members.map((m) => this.inlineEntry(m));
      c.addressGroups.push({
        name,
        members,
        exclude: [],
        ...(g.comment ? { comment: g.comment } : {}),
        src: srcOf(g.lines),
      });
    }
    for (const [name, g] of this.portGroups) {
      const ports = this.ports(g.members.join(',')) ?? [];
      const list: ServicePorts[] = ports.map((x) => ({ dst: x }));
      c.services.push({
        name,
        protocol: 'TCP/UDP/SCTP',
        tcp: list,
        udp: list,
        sctp: [],
        ...(g.comment ? { comment: g.comment } : {}),
        src: srcOf(g.lines),
      });
    }

    // Routing first: the rules of the IPsec tunnels and the policy routes need it.
    for (const r of this.routes.values()) {
      r.route.src = srcOf(r.lines);
      if (r.route.distance === undefined) {
        r.route.distance = 1;
        r.route.defaults = ['distance'];
      }
      c.routing.statics.push(r.route);
    }
    if (c.routing.statics.some((r) => !r.vrf)) this.features.add('static-routes');
    if (this.bgp) {
      const { lines, ...bgp } = this.bgp;
      bgp.src = srcOf(lines);
      for (const n of bgp.neighbors) {
        const g = n.group ? bgp.groups.find((x) => x.address === n.group) : undefined;
        if (!n.remoteAs && g?.remoteAs) n.remoteAs = g.remoteAs;
        if (!n.updateSource && g?.updateSource) n.updateSource = g.updateSource;
      }
      c.routing.bgp = bgp;
      this.features.add('bgp');
    }
    if (this.ospf) {
      c.routing.ospf.push(this.ospf);
      this.features.add('ospf');
    }
    c.routing.prefixLists.push(...this.prefixLists.values());
    c.routing.routeMaps.push(...this.routeMaps.values());

    this.finishIpsec();
    this.finishRules();
    this.finishNat();

    c.implicit = 'accept';
    c.outboundDefault = 'accept';
    c.replyRules = true;
    c.policyIdentity = 'name';
    if (c.ipsec.length > 0) this.features.add('ipsec');
    if (c.natRules && c.natRules.length > 0) this.features.add('nat');
    if (c.routing.policyRoutes.length > 0) this.features.add('pbr');
  }

  /** The name each binding gives its ruleset: with the direction when it is bound both ways. */
  private readonly bindingName = new Map<number, string>();

  private finishRules() {
    const c = this.context;
    // The rulesets and the interfaces they are bound to, in each direction.
    const directions = new Map<string, Map<'in' | 'out' | 'local', Binding[]>>();
    for (const b of this.bindings) {
      const name = this.bindingWordName(b);
      if (!name) continue;
      let byDir = directions.get(name);
      if (!byDir) {
        byDir = new Map();
        directions.set(name, byDir);
      }
      byDir.set(b.direction, [...(byDir.get(b.direction) ?? []), b]);
    }
    const out: FirewallPolicy[] = [];
    // The automatic rules first: the port forward of the wizard, the IPsec tunnels.
    out.push(...this.automaticRules);
    for (const set of this.rulesets.values()) {
      const byDir = directions.get(set.name);
      if (set.modify) {
        for (const b of byDir?.get('in') ?? []) this.bindingName.set(b.line, set.name);
        this.modifyRules(
          set,
          (byDir?.get('in') ?? []).map((b) => b.iface),
        );
        continue;
      }
      const bound = [...(byDir?.entries() ?? [])];
      const several = bound.length > 1;
      // A ruleset bound nowhere is still shown, as written, for the cleanup.
      const uses: ['in' | 'out' | 'local' | undefined, string[]][] =
        bound.length > 0
          ? bound.map(([dir, list]) => [dir, list.map((b) => b.iface)])
          : [[undefined, []]];
      for (const [dir, ifaces] of uses) {
        const rulesetName = several && dir ? `${set.name} (${dir})` : set.name;
        for (const b of byDir?.get(dir ?? 'in') ?? []) this.bindingName.set(b.line, rulesetName);
        const binding = dir ? `${dir} ${ifaces.join(', ')}` : undefined;
        const rules = [...set.rules.values()].sort((a, b) => a.number - b.number);
        for (const r of rules) {
          const policy = this.policyOf(set, r, rulesetName, dir, ifaces, binding);
          if (policy) out.push(policy);
        }
        // The default action: the last rule of the ruleset.
        const action = set.defaultAction?.action ?? 'drop';
        out.push(
          this.basePolicy({
            name: 'default-action',
            ruleset: rulesetName,
            dir,
            ifaces,
            ...(binding ? { binding } : {}),
            action: action === 'accept' ? 'accept' : 'deny',
            text: `default-action ${action}`,
            src: set.defaultAction
              ? [[set.defaultAction.line, set.defaultAction.line]]
              : srcOf(set.lines).slice(0, 1),
            ...(set.defaultAction ? {} : { defaults: ['action'] }),
          }),
        );
      }
    }
    out.forEach((p, index) => {
      p.id = index + 1;
      p.order = index + 1;
      c.policies.push(p);
      const line = p.src[0]?.[0];
      if (!p.enabled)
        this.warnings.push({ code: 'policy-disabled', ...(line ? { line } : {}), context: 'root' });
      else if (
        p.action === 'accept' &&
        p.logtraffic === 'disable' &&
        p.section !== 'automatic' &&
        p.name !== 'default-action' &&
        // The answers of open connections are not worth a log line.
        (!p.state || p.state.includes('new'))
      )
        this.warnings.push({ code: 'policy-no-log', ...(line ? { line } : {}), context: 'root' });
    });
    for (const i of this.interfaces.values()) {
      const inB = this.bindings.find(
        (b) => b.iface === i.name && b.direction === 'in' && !b.modify,
      );
      const outB = this.bindings.find(
        (b) => b.iface === i.name && b.direction === 'out' && !b.modify,
      );
      if (inB) i.aclIn = this.bindingName.get(inB.line) ?? this.bindingWordName(inB);
      if (outB) i.aclOut = this.bindingName.get(outB.line) ?? this.bindingWordName(outB);
    }
  }

  /** The ruleset a binding names, from its line. */
  private bindingWordName(b: Binding): string | undefined {
    const words = setWords(this.input.lines[b.line - 1] ?? '').map((w) => unquoteWord(w.word));
    return words.at(-1);
  }

  private readonly automaticRules: FirewallPolicy[] = [];

  private basePolicy(o: {
    name: string;
    ruleset: string;
    dir: 'in' | 'out' | 'local' | undefined;
    ifaces: string[];
    binding?: string;
    action: string;
    text: string;
    src: Src;
    defaults?: string[];
    section?: string;
    srcaddr?: string[];
    dstaddr?: string[];
    service?: string[];
  }): FirewallPolicy {
    const out = o.dir === 'out';
    return {
      id: 0,
      order: 0,
      name: o.name,
      enabled: true,
      srcintf: out ? [] : o.ifaces,
      dstintf: out ? o.ifaces : [],
      ...(o.dir === 'out'
        ? { stage: 'out' as const }
        : o.dir === 'local'
          ? { stage: 'local' as const }
          : {}),
      ruleset: o.ruleset,
      ...(o.binding ? { binding: o.binding } : {}),
      ...(o.section ? { section: o.section } : {}),
      text: o.text,
      srcaddr: o.srcaddr ?? ['any'],
      dstaddr: o.dstaddr ?? ['any'],
      srcaddrNegate: false,
      dstaddrNegate: false,
      service: o.service ?? [this.inlineService('any', { protocol: 'ALL' })],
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
      ...(o.defaults ? { defaults: o.defaults } : {}),
      src: o.src,
    };
  }

  private policyOf(
    set: Ruleset,
    r: RawRule,
    ruleset: string,
    dir: 'in' | 'out' | 'local' | undefined,
    ifaces: string[],
    binding: string | undefined,
  ): FirewallPolicy | null {
    const proto = r.protocol ?? 'all';
    const negateProto = proto.startsWith('!');
    const service = this.service(proto.replace(/^!/, ''), r.destination, r.source, r.icmp);
    const src = this.sideNames(r.source);
    const dst = this.sideNames(r.destination);
    const action = r.action ?? 'drop';
    const policy = this.basePolicy({
      name: String(r.number),
      ruleset,
      dir,
      ifaces,
      ...(binding ? { binding } : {}),
      action: action === 'accept' ? 'accept' : 'deny',
      text: ruleText(r, set.name),
      src: srcOf(r.lines),
      srcaddr: src,
      dstaddr: dst,
      service: [service],
    });
    policy.enabled = !r.disabled;
    policy.srcaddrNegate = r.source.negate;
    policy.dstaddrNegate = r.destination.negate;
    policy.serviceNegate = negateProto;
    policy.logtraffic = r.log ? 'all' : 'disable';
    if (r.description) policy.comments = r.description;
    if (r.states.length > 0) policy.state = [...new Set(r.states)];
    if (r.ipsec) policy.vpn = [r.ipsec];
    if (r.time) policy.schedule = 'time';
    if (!r.action) policy.defaults = ['action'];
    return policy;
  }

  /** The names of a side of a rule: its addresses and groups, "any" when it has none. */
  private sideNames(side: Side): string[] {
    const names = [
      ...side.addresses.map((a) => this.inlineEntry(a)),
      ...side.addressGroups,
      ...side.networkGroups,
    ];
    return names.length > 0 ? names : ['any'];
  }

  /** "modify" rulesets bound in: rules that send the traffic to a routing table (policy routing). */
  private modifyRules(set: Ruleset, inputs: string[]) {
    const c = this.context;
    for (const r of [...set.rules.values()].sort((a, b) => a.number - b.number)) {
      if (r.action !== 'modify' || !r.modifyTable?.startsWith('table ')) continue;
      const table = r.modifyTable.slice(6);
      const route = c.routing.statics.find((x) => x.vrf === `table ${table}` && x.dst.prefix === 0);
      const proto = r.protocol ? IP_PROTOCOLS[r.protocol] : undefined;
      const pr: PolicyRoute = {
        id: `${set.name} ${r.number}`,
        inputDevices: inputs,
        srcaddr: this.sideNames(r.source).filter((n) => n !== 'any'),
        dstaddr: this.sideNames(r.destination).filter((n) => n !== 'any'),
        ...(proto !== undefined ? { protocol: proto } : {}),
        ...(route?.gateway ? { gateway: route.gateway } : {}),
        ...(route?.device ? { outputDevice: route.device } : {}),
        enabled: !r.disabled,
        ...(r.description ? { comment: r.description } : {}),
        src: srcOf(r.lines),
      };
      c.routing.policyRoutes.push(pr);
    }
  }

  /** The service of a rule: its protocol and ports, an object of its own. */
  private service(protocol: string, dst: Side, src: Side, icmp?: string): string {
    const proto = protocol.toLowerCase();
    if (proto === 'all' || proto === '') return this.inlineService('any', { protocol: 'ALL' });
    if (proto === 'icmp') {
      const type =
        icmp === undefined
          ? undefined
          : (ICMP_TYPES[icmp] ?? (/^\d+$/.test(icmp) ? Number(icmp) : undefined));
      const name = icmp && icmp !== 'any' ? `icmp/${icmp}` : 'icmp';
      return this.inlineService(name, {
        protocol: 'ICMP',
        ...(type !== undefined ? { icmpType: type } : {}),
      });
    }
    const tcp = proto === 'tcp' || proto === 'tcp_udp' || proto === '6';
    const udp = proto === 'udp' || proto === 'tcp_udp' || proto === '17';
    if (!tcp && !udp) {
      const number = IP_PROTOCOLS[proto] ?? (/^\d+$/.test(proto) ? Number(proto) : undefined);
      return this.inlineService(proto, {
        protocol: 'IP',
        ...(number !== undefined ? { protocolNumber: number } : {}),
      });
    }
    const portText = (side: Side) =>
      [...(side.ports ? [side.ports] : []), ...side.portGroups].join(',');
    const dstText = portText(dst);
    const srcText = portText(src);
    const name = `${proto}${dstText ? `/${dstText}` : ''}${srcText ? ` from ${srcText}` : ''}`;
    if (this.context.services.some((s) => s.name === name)) return name;
    const dstPorts = dstText ? this.ports(dstText) : [{ low: 1, high: 65535 }];
    const srcPorts = srcText ? this.ports(srcText) : null;
    if (!dstPorts || (srcText && !srcPorts)) return name;
    const list: ServicePorts[] = [];
    for (const d of dstPorts)
      for (const s of srcPorts ?? [undefined]) list.push({ dst: d, ...(s ? { src: s } : {}) });
    return this.inlineService(name, {
      protocol: 'TCP/UDP/SCTP',
      tcp: tcp ? list : [],
      udp: udp ? list : [],
    });
  }

  private inlineService(name: string, values: Partial<ServiceObject>): string {
    if (!this.context.services.some((s) => s.name === name))
      this.context.services.push({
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

  /** "80,443,8000-8010,http,WEB_PORTS": port ranges; null when one cannot be known. */
  private ports(text: string, seen = new Set<string>()): { low: number; high: number }[] | null {
    const out: { low: number; high: number }[] = [];
    for (const part of text.split(',').map((x) => x.trim().replace(/^!/, ''))) {
      if (part === '') continue;
      const range = /^(\d+)-(\d+)$/.exec(part);
      if (range) {
        out.push({ low: Number(range[1]), high: Number(range[2]) });
        continue;
      }
      if (/^\d+$/.test(part)) {
        out.push({ low: Number(part), high: Number(part) });
        continue;
      }
      const named = PORT_NAMES[part];
      if (named !== undefined) {
        out.push({ low: named, high: named });
        continue;
      }
      const group = this.portGroups.get(part);
      if (group && !seen.has(part)) {
        seen.add(part);
        const inner = this.ports(group.members.join(','), seen);
        if (!inner) return null;
        out.push(...inner);
        continue;
      }
      return null;
    }
    return out;
  }

  /** The object an address written in a rule or a group is. */
  private objectOf(text: string): Omit<AddressObject, 'name' | 'src'> {
    const range = /^(\d+\.\d+\.\d+\.\d+)-(\d+\.\d+\.\d+\.\d+)$/.exec(text);
    if (range) return { type: 'iprange', range: { start: range[1]!, end: range[2]! } };
    if (isIpv4(text)) return { type: 'subnet', subnet: { ip: text, prefix: 32 } };
    const prefix = parsePrefix(text);
    if (prefix && text.includes('/')) return { type: 'subnet', subnet: prefix };
    return { type: 'other' };
  }

  /** An address written in a rule or a group: an object of its own, not in the lists. */
  private inlineEntry(text: string): string {
    const c = this.context;
    if (c.addresses.some((a) => a.name === text) || c.addressGroups.some((g) => g.name === text))
      return text;
    if (this.addressGroups.has(text) || this.networkGroups.has(text)) return text;
    c.addresses.push({ ...this.objectOf(text), name: text, inline: true, src: [] });
    return text;
  }

  // ---- NAT ----

  private finishNat() {
    const c = this.context;
    const out: NatRule[] = [];
    const push = (rule: Omit<NatRule, 'order'>) => out.push({ ...rule, order: out.length + 1 });
    const sideOf = (side: Side): NatSide => {
      const names = this.sideNames(side).filter((n) => n !== 'any');
      return { names, ...(side.negate ? { negate: true } : {}) };
    };
    // The port forward of the wizard first: its rules come before those written by hand.
    const f = this.forward;
    if (f.wan) {
      const wan = this.interfaces.get(f.wan);
      const ips = wan?.ipv4.filter((a) => !a.secondary) ?? [];
      const wanAddress = ips[0]
        ? this.namedAddress(`${f.wan} address`, {
            type: 'subnet',
            subnet: { ip: ips[0].ip, prefix: 32 },
          })
        : undefined;
      for (const r of [...this.forwards.values()].sort((a, b) => a.number - b.number)) {
        if (!r.address || !r.originalPort) continue;
        const protocol = r.protocol ?? 'tcp_udp';
        const original = this.service(
          protocol,
          { ...emptySide(), ports: r.originalPort },
          emptySide(),
        );
        const translated =
          r.port && r.port !== r.originalPort
            ? this.service(protocol, { ...emptySide(), ports: r.port }, emptySide())
            : undefined;
        const target = this.inlineEntry(r.address);
        push({
          section: 'manual',
          type: 'dynamic',
          direction: 'destination',
          oneWay: true,
          name: `port-forward ${r.number}`,
          ingressInterfaces: f.hairpin ? [f.wan, ...f.lan] : [f.wan],
          originalSource: { names: [] },
          ...(wanAddress ? { originalDestination: { names: [wanAddress] } } : {}),
          translatedDestination: { names: [target] },
          originalService: original,
          ...(translated ? { translatedService: translated } : {}),
          enabled: true,
          ...(r.description ? { description: r.description } : {}),
          text: `port-forward rule ${r.number}: ${protocol} ${r.originalPort} on ${f.wan} -> ${r.address}${r.port ? ` port ${r.port}` : ''}`,
          src: srcOf(r.lines),
        });
      }
    }
    const rules = [...this.nat.values()].sort((a, b) => a.number - b.number);
    const destination = rules.filter((r) => r.type === 'destination');
    const source = rules.filter((r) => r.type === 'source' || r.type === 'masquerade');
    for (const r of destination) {
      const proto = r.protocol ?? 'all';
      const original =
        r.destination.ports || r.destination.portGroups.length > 0
          ? this.service(proto, r.destination, r.source)
          : undefined;
      const translated =
        r.translationPort && r.translationPort !== r.destination.ports
          ? this.service(proto, { ...emptySide(), ports: r.translationPort }, emptySide())
          : undefined;
      const target = r.translationAddress ? this.inlineEntry(r.translationAddress) : undefined;
      push({
        section: 'manual',
        type: 'dynamic',
        direction: 'destination',
        oneWay: true,
        name: `rule ${r.number}`,
        ...(r.inbound && r.inbound !== 'any' ? { ingressInterfaces: [r.inbound] } : {}),
        originalSource: sideOf(r.source),
        originalDestination: sideOf(r.destination),
        ...(target && !r.exclude ? { translatedDestination: { names: [target] } } : {}),
        ...(original ? { originalService: original } : {}),
        ...(translated && !r.exclude ? { translatedService: translated } : {}),
        ...(r.exclude ? { identity: true } : {}),
        enabled: !r.disabled,
        ...(r.description ? { description: r.description } : {}),
        text: natText(r),
        src: srcOf(r.lines),
      });
    }
    // The tunnels without NAT (auto-firewall-nat-exclude), before the source rules.
    for (const t of this.excludes) push(t);
    for (const r of source) {
      const proto = r.protocol ?? 'all';
      const original =
        r.destination.ports || r.destination.portGroups.length > 0
          ? this.service(proto, r.destination, r.source)
          : undefined;
      const masquerade = r.type === 'masquerade' || r.translationAddress === 'masquerade';
      const translatedSource: NatSide | undefined = r.exclude
        ? undefined
        : masquerade
          ? { names: [], interface: true }
          : r.translationAddress
            ? { names: [this.inlineEntry(r.translationAddress)] }
            : undefined;
      const dst = sideOf(r.destination);
      push({
        section: 'manual',
        type: 'dynamic',
        direction: 'source',
        oneWay: true,
        name: `rule ${r.number}`,
        ...(r.outbound && r.outbound !== 'any' ? { egressInterfaces: [r.outbound] } : {}),
        originalSource: sideOf(r.source),
        ...(dst.names.length > 0 || dst.negate ? { originalDestination: dst } : {}),
        ...(translatedSource ? { translatedSource } : {}),
        ...(original ? { originalService: original } : {}),
        ...(r.exclude ? { identity: true } : {}),
        enabled: !r.disabled,
        ...(r.description ? { description: r.description } : {}),
        text: natText(r),
        src: srcOf(r.lines),
      });
    }
    // Rules without a type do nothing.
    if (out.length > 0) c.natRules = out;
  }

  private readonly excludes: Omit<NatRule, 'order'>[] = [];

  private namedAddress(name: string, value: Omit<AddressObject, 'name' | 'src'>): string {
    if (!this.context.addresses.some((a) => a.name === name))
      this.context.addresses.push({ ...value, name, inline: true, src: [] });
    return name;
  }

  // ---- IPsec ----

  private finishIpsec() {
    const c = this.context;
    for (const peer of this.peers.values()) {
      const ike = peer.ikeGroup ? this.ikeGroups.get(peer.ikeGroup) : undefined;
      const local = peer.localAddress && isIpv4(peer.localAddress) ? peer.localAddress : undefined;
      const port =
        (local
          ? [...this.interfaces.values()].find((i) => i.ipv4.some((a) => a.ip === local))?.name
          : undefined) ?? this.ipsecInterfaces[0];
      const defaults: string[] = [];
      if (!ike?.version) defaults.push('ikeVersion');
      const p1 = proposalsOf(ike?.proposals, true);
      const espOf = (name: string | undefined) => (name ? this.espGroups.get(name) : undefined);
      const phase = (
        name: string,
        esp: EspGroup | undefined,
        localPrefix: string | undefined,
        remotePrefix: string | undefined,
      ): IpsecPhase2 => {
        const p2 = proposalsOf(esp?.proposals, false);
        // "pfs enable" (the default) uses the group of phase 1.
        const pfsText = esp?.pfs ?? 'enable';
        const group = /^dh-group(\d+)$/.exec(pfsText);
        const pfsGroups =
          pfsText === 'disable' ? [] : group ? [Number(group[1])] : p1.dhgrp.slice(0, 1);
        return {
          name,
          proposals: p2.proposals,
          dhgrp: pfsGroups,
          pfs: pfsText !== 'disable',
          srcSubnet: localPrefix ?? '0.0.0.0/0',
          dstSubnet: remotePrefix ?? '0.0.0.0/0',
          autoNegotiate: peer.initiate === true,
          keylifeSeconds: esp?.lifetime ?? 3600,
          src: srcOf(peer.lines),
        };
      };
      const vti = peer.vti;
      const tunnels = [...peer.tunnels].filter(([, t]) => !t.disabled);
      const phase2 = vti
        ? [
            phase(
              `peer-${peer.address}-vti`,
              espOf(peer.vtiEsp ?? peer.defaultEsp),
              undefined,
              undefined,
            ),
          ]
        : tunnels.map(([id, t]) =>
            phase(
              `peer-${peer.address}-tunnel-${id}`,
              espOf(t.esp ?? peer.defaultEsp),
              t.local,
              t.remote,
            ),
          );
      const address = isIpv4(peer.address) && peer.address !== '0.0.0.0' ? peer.address : undefined;
      const tunnel: IpsecTunnel = {
        name: peer.description ? peer.address : peer.address,
        ...(port ? { interface: port } : {}),
        ...(vti ? { bindInterface: vti } : {}),
        type: address
          ? 'static'
          : peer.address === '0.0.0.0' || peer.address === 'any'
            ? 'dynamic'
            : 'ddns',
        ...(address
          ? { remoteGw: address }
          : peer.address !== '0.0.0.0' && peer.address !== 'any' && !peer.address.startsWith('@')
            ? { remoteGwDdns: peer.address }
            : {}),
        ikeVersion: ike?.version ?? 1,
        proposals: p1.proposals,
        dhgrp: p1.dhgrp,
        netDevice: false,
        addRoute: false,
        ...(ike?.dpd ? { dpd: 'on-idle' } : {}),
        ...((ike?.version ?? 1) === 1 ? { mode: ike?.mode ?? 'main' } : {}),
        ...(peer.auth ? { authMethod: peer.auth } : {}),
        ...(peer.localId ? { localId: peer.localId } : {}),
        ...(peer.remoteId ? { peerId: peer.remoteId } : {}),
        natTraversal: this.natTraversal === false ? 'disable' : 'enable',
        keylife: ike?.lifetime ?? 28800,
        stateName: vti ? `peer-${peer.address}-tunnel-vti` : `peer-${peer.address}`,
        phase2,
        ...(defaults.length > 0 ? { defaults } : {}),
        src: srcOf(peer.lines),
      };
      if (peer.description) tunnel.name = peer.description;
      c.ipsec.push(tunnel);
      if (vti) {
        const v = this.interfaces.get(vti);
        if (v) v.kind = 'tunnel';
      }
      // auto-firewall-nat-exclude: the traffic of the tunnels is accepted and not translated.
      if (this.natExclude && !vti && port) {
        for (const p of phase2) {
          const localName = this.inlineEntry(p.srcSubnet ?? '0.0.0.0/0');
          const remoteName = this.inlineEntry(p.dstSubnet ?? '0.0.0.0/0');
          this.automaticRules.push(
            this.basePolicy({
              name: p.name,
              ruleset: 'ipsec',
              dir: 'in',
              ifaces: [port],
              binding: `in ${port}`,
              section: 'automatic',
              action: 'accept',
              text: `accept from ${p.dstSubnet} to ${p.srcSubnet} ipsec`,
              src: tunnel.src,
              srcaddr: [remoteName],
              dstaddr: [localName],
            }),
          );
          this.excludes.push({
            section: 'auto',
            type: 'dynamic',
            direction: 'source',
            oneWay: true,
            name: p.name,
            egressInterfaces: [port],
            originalSource: { names: [localName] },
            originalDestination: { names: [remoteName] },
            identity: true,
            enabled: true,
            text: `exclude ${p.srcSubnet} -> ${p.dstSubnet} (auto-firewall-nat-exclude)`,
            src: tunnel.src,
          });
        }
      }
    }
    // The port forward of the wizard with "auto-firewall": the rules that let it through.
    const f = this.forward;
    if (f.wan && f.autoFirewall) {
      for (const r of [...this.forwards.values()].sort((a, b) => a.number - b.number)) {
        if (!r.address) continue;
        const protocol = r.protocol ?? 'tcp_udp';
        const service = this.service(
          protocol,
          { ...emptySide(), ports: r.port ?? r.originalPort ?? '' },
          emptySide(),
        );
        this.automaticRules.push({
          ...this.basePolicy({
            name: `port-forward ${r.number}`,
            ruleset: 'port-forward',
            dir: 'in',
            ifaces: f.hairpin ? [f.wan, ...f.lan] : [f.wan],
            binding: `in ${f.wan}`,
            section: 'automatic',
            action: 'accept',
            text: `accept ${protocol} to ${r.address} port ${r.port ?? r.originalPort ?? ''} (port-forward auto-firewall)`,
            src: srcOf(r.lines),
            dstaddr: [this.inlineEntry(r.address)],
            service: [service],
          }),
          // Only for the connections the port forward translated.
          natRule: `port-forward ${r.number}`,
        });
      }
    }
  }

  /** The address the device is managed at: where the GUI listens, or the first LAN address. */
  private management(interfaces: Interface[]) {
    if (this.listen) {
      const i = interfaces.find((x) => x.ipv4.some((a) => a.ip === this.listen!.ip));
      return { ip: this.listen.ip, ...(i ? { interface: i.name } : {}) };
    }
    const wan = new Set(
      this.context.routing.statics
        .filter((r) => r.dst.prefix === 0 && !r.vrf)
        .flatMap((r) => {
          const g = r.gateway;
          if (r.device) return [r.device];
          return interfaces
            .filter((i) =>
              i.ipv4.some(
                (a) =>
                  g !== undefined &&
                  networkOf({ ip: a.ip, prefix: a.prefix }).ip ===
                    networkOf({ ip: g, prefix: a.prefix }).ip,
              ),
            )
            .map((i) => i.name);
        }),
    );
    const lan = interfaces.find(
      (i) =>
        !wan.has(i.name) &&
        i.ipv4[0] &&
        (i.kind === 'physical' || i.kind === 'hard-switch' || i.kind === 'lag'),
    );
    return lan ? { ip: lan.ipv4[0]!.ip, interface: lan.name } : undefined;
  }
}

// ---- functions -----------------------------------------------------------------------

/** The kind of an interface from its type in "interfaces"; undefined for unknown types. */
function interfaceKind(type: string): InterfaceKind | undefined {
  switch (type) {
    case 'ethernet':
      return 'physical';
    case 'switch':
      return 'hard-switch';
    case 'bonding':
      return 'lag';
    case 'loopback':
      return 'loopback';
    case 'vti':
    case 'tunnel':
    case 'openvpn':
    case 'wireguard':
    case 'l2tpv3':
      return 'tunnel';
    case 'bridge':
    case 'pseudo-ethernet':
      return 'virtual';
    default:
      return undefined;
  }
}

/** Ranges of lines, sorted and merged. */
function srcOf(lines: Lines): Src {
  const sorted = [...lines].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: [number, number][] = [];
  for (const [a, b] of sorted) {
    const last = out.at(-1);
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Proposals of an IKE or ESP group, in the names of FortiOS, by the number of the proposal. */
function proposalsOf(
  proposals: Map<number, Proposal> | undefined,
  ike: boolean,
): { proposals: string[]; dhgrp: number[] } {
  const names: string[] = [];
  const groups: number[] = [];
  for (const [, p] of [...(proposals ?? new Map<number, Proposal>())].sort((a, b) => a[0] - b[0])) {
    const cipher = cipherName(p.encryption ?? 'aes128');
    const hash = hashName(p.hash ?? 'sha1');
    const gcm = /gcm/.test(cipher);
    const name = gcm ? (ike ? `${cipher}-prf${hash}` : cipher) : `${cipher}-${hash}`;
    if (!names.includes(name)) names.push(name);
    if (p.dh !== undefined && Number.isInteger(p.dh) && !groups.includes(p.dh)) groups.push(p.dh);
  }
  return { proposals: names, dhgrp: groups };
}

/** "aes256gcm128" is aes256gcm, "aes256" stays. */
function cipherName(text: string): string {
  const t = text.toLowerCase();
  const gcm = /^aes(128|256)gcm/.exec(t);
  if (gcm) return `aes${gcm[1]}gcm`;
  return t;
}

function hashName(text: string): string {
  const t = text.toLowerCase();
  if (t === 'sha1' || t === 'sha') return 'sha1';
  const m = /^sha(256|384|512)/.exec(t);
  return m ? `sha${m[1]}` : t;
}

/** A side as EdgeOS writes it, for the text of a rule. */
function sideText(side: Side): string {
  const parts = [
    ...side.addresses,
    ...side.addressGroups.map((g) => `group ${g}`),
    ...side.networkGroups.map((g) => `group ${g}`),
  ];
  const ports = [...(side.ports ? [side.ports] : []), ...side.portGroups.map((g) => `group ${g}`)];
  return `${side.negate ? '!' : ''}${parts.join(', ') || 'any'}${ports.length > 0 ? ` port ${ports.join(', ')}` : ''}`;
}

/** "accept tcp from any to 10.30.30.10 port 443 state new": the rule as it reads. */
function ruleText(r: RawRule, _set: string): string {
  return [
    r.action ?? 'drop',
    r.protocol && r.protocol !== 'all' ? r.protocol : '',
    `from ${sideText(r.source)}`,
    `to ${sideText(r.destination)}`,
    r.icmp ? `icmp ${r.icmp}` : '',
    r.states.length > 0 ? `state ${r.states.join(',')}` : '',
    r.ipsec ? `ipsec ${r.ipsec}` : '',
  ]
    .filter((x) => x !== '')
    .join(' ');
}

function natText(r: RawNat): string {
  const type = r.type ?? '';
  const on =
    type === 'destination'
      ? r.inbound
        ? ` on ${r.inbound}`
        : ''
      : r.outbound
        ? ` on ${r.outbound}`
        : '';
  const to = r.exclude
    ? 'exclude'
    : type === 'masquerade'
      ? 'masquerade'
      : `${r.translationAddress ?? ''}${r.translationPort ? ` port ${r.translationPort}` : ''}`;
  return `${type}${on}${r.protocol ? ` ${r.protocol}` : ''} from ${sideText(r.source)} to ${sideText(r.destination)} -> ${to}`;
}

/** Coverage sections: "firewall name", "interfaces ethernet", "service nat", "vpn ipsec"... */
function sectionOf(p: string[]): string {
  const top = p[0] ?? 'other';
  if (top === 'system' || top === 'port-forward') return top;
  return p.slice(0, 2).join(' ') || 'other';
}
