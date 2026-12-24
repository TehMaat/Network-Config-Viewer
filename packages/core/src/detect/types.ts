export type Vendor =
  | 'fortinet'
  | 'cisco'
  | 'checkpoint'
  | 'sophos'
  | 'juniper'
  | 'netgate'
  | 'deciso'
  | 'ubiquiti'
  | 'hpe'
  | 'tplink';

export type OsId =
  | 'fortios'
  | 'fortiswitchos'
  /** An ADOM of a FortiManager, read with its API (#112). */
  | 'fortimanager'
  | 'ios'
  | 'ios-xe'
  | 'nx-os'
  | 'asa'
  | 'cisco-sb'
  | 'gaia'
  | 'sfos'
  | 'junos'
  | 'pfsense'
  | 'opnsense'
  | 'edgeos'
  /** The UniFi Network application: the database of a backup (#61). */
  | 'unifi'
  /** A UniFi switch adopted by the application, from its backup (#61). */
  | 'unifi-switch'
  /** A TP-Link Omada controller, from the answers of its API: the gateway of a site (#116). */
  | 'omada'
  /** A switch adopted by an Omada controller (#116). */
  | 'omada-switch'
  /** A Meraki network, from the answers of the Dashboard API: its firewall (#118). */
  | 'meraki'
  /** A switch of a Meraki network (#118). */
  | 'meraki-switch'
  // HPE and HPE Aruba Networking switches (#64).
  | 'aos-cx'
  | 'arubaos-switch'
  | 'comware'
  /** The virtual controller of a cluster of Aruba access points (#85). */
  | 'aruba-instant'
  /** The access points with AOS 10 of a site of Aruba Central (#120). */
  | 'aruba-central'
  /** TP-Link JetStream and Omada managed switches (#89). */
  | 'jetstream'
  | 'edgeswitch';

/**
 * "policy": a part of the policy of a firewall kept apart from its configuration (Check Point
 * Management API JSON), that goes with the device as the shows do.
 */
export type FileKind = 'config' | 'show' | 'policy' | 'unknown';

/**
 * How the text is split into blocks for folding and navigation. "set": one command per line,
 * "set a b c value" (Junos "display set", EdgeOS "show configuration commands"), grouped by
 * the words they begin with (#57); also the hierarchy with braces of the same trees.
 */
export type SyntaxFamily = 'fortios' | 'indent' | 'set' | 'show' | 'plain';

/**
 * The rule that produced a detected value. The user interface turns it into a sentence
 * in the user's language, so the core never produces visible text.
 */
export type EvidenceRule =
  | 'fortios.header'
  | 'fortios.syntax'
  | 'fortios.hostname'
  | 'fortios.vdoms'
  | 'fortios.encrypted'
  /** Variables "$(name)" of a CLI template of FortiManager (#71). */
  | 'fortios.fmg-template'
  | 'fortimanager.call'
  | 'fortimanager.status'
  | 'cisco.version-ios'
  | 'cisco.version-xe'
  | 'cisco.provision'
  | 'cisco.license-udi'
  | 'cisco.hostname'
  | 'cisco.syntax'
  | 'cisco.stack-interfaces'
  | 'nxos.header'
  | 'nxos.version'
  | 'asa.version'
  | 'asa.hardware'
  | 'sb.header'
  | 'sb.version'
  | 'sb.family'
  | 'gaia.header'
  | 'gaia.syntax'
  | 'gaia.hostname'
  | 'checkpoint.json'
  | 'sophos.xml'
  | 'sophos.api-version'
  | 'sophos.hostname'
  | 'junos.set'
  | 'junos.braces'
  | 'junos.version'
  | 'junos.hostname'
  | 'pfsense.xml'
  | 'opnsense.xml'
  | 'pfsense.hostname'
  | 'pfsense.encrypted'
  | 'edgeos.set'
  | 'edgeos.braces'
  | 'edgeos.version'
  | 'edgeos.hostname'
  | 'edgeos.usg'
  | 'unifi.backup'
  | 'unifi.api'
  | 'omada.api'
  | 'omada.gateway'
  | 'meraki.api'
  | 'meraki.appliance'
  | 'central.api'
  | 'unifi.version'
  | 'unifi.gateway'
  | 'unifi.udapi'
  | 'unifi.udapi-hostname'
  | 'aoscx.version'
  | 'aoscx.vsf'
  | 'aoscx.hostname'
  | 'aoscx.show-version'
  | 'aoscx.show-command'
  | 'aoscx.show-system'
  | 'arubaos.header'
  | 'arubaos.hostname'
  | 'arubaos.stacking'
  | 'arubaos.show-version'
  | 'arubaos.show-system'
  | 'arubaos.show-command'
  | 'comware.version'
  | 'comware.sysname'
  | 'comware.irf'
  | 'comware.display-version'
  | 'instant.version'
  | 'instant.syntax'
  | 'instant.name'
  | 'instant.show-version'
  | 'instant.show-command'
  | 'tplink.header'
  | 'tplink.syntax'
  | 'tplink.hostname'
  | 'tplink.show-system'
  | 'tplink.show-command'
  | 'edgeswitch.header'
  | 'edgeswitch.syntax'
  | 'edgeswitch.hostname'
  | 'edgeswitch.show-version'
  | 'edgeswitch.show-prompt'
  | 'show.prompt'
  | 'show.signature'
  | 'show.version-output'
  | 'none';

export interface Evidence {
  rule: EvidenceRule;
  /** 1-based line where the value was found. */
  line?: number;
  /** The text that was matched, shortened. */
  excerpt?: string;
}

export interface Detected<T> {
  value: T;
  evidence: Evidence;
}

export interface ShowCommand {
  command: string;
  /** 1-based line of the prompt, when the command was typed in the file. */
  line?: number;
  /** True when the command was recognised from the shape of its output (no prompt). */
  inferred: boolean;
}

export interface Detection {
  kind: Detected<FileKind>;
  vendor?: Detected<Vendor>;
  os?: Detected<OsId>;
  version?: Detected<string>;
  build?: Detected<string>;
  model?: Detected<string>;
  hostname?: Detected<string>;
  /** Number of stack members, only when more than one. */
  stack?: Detected<number>;
  /** FortiOS virtual domains, only in multi-VDOM configurations. */
  vdoms?: Detected<string[]>;
  /** A CLI template of FortiManager, with variables "$(name)" (#71). */
  template?: Detected<boolean>;
  /** Encrypted FortiGate backup: the content cannot be read. */
  encrypted?: Detected<boolean>;
  commands?: ShowCommand[];
  /**
   * A session log with "show running-config" and other commands (#66): the 1-based first and
   * last line of the configuration. The file is a configuration read on these lines only, and
   * the other commands are its shows.
   */
  configLines?: [number, number];
  syntax: SyntaxFamily;
}

export function vendorOf(os: OsId): Vendor {
  if (os === 'gaia') return 'checkpoint';
  if (os === 'sfos') return 'sophos';
  if (os === 'junos') return 'juniper';
  if (os === 'pfsense') return 'netgate';
  if (os === 'opnsense') return 'deciso';
  if (os === 'edgeos' || os === 'edgeswitch' || os === 'unifi' || os === 'unifi-switch')
    return 'ubiquiti';
  if (os === 'aos-cx' || os === 'arubaos-switch' || os === 'comware' || os === 'aruba-instant')
    return 'hpe';
  if (os === 'jetstream' || os === 'omada' || os === 'omada-switch') return 'tplink';
  return os === 'fortios' || os === 'fortiswitchos' || os === 'fortimanager' ? 'fortinet' : 'cisco';
}

export function syntaxFor(kind: FileKind, os?: OsId, vendor?: Vendor): SyntaxFamily {
  if (kind === 'show') return 'show';
  if (kind === 'policy') return 'plain';
  if (kind === 'unknown' && !os && !vendor) return 'plain';
  if (os === 'fortios' || os === 'fortiswitchos') return 'fortios';
  // One block for every call.
  if (os === 'fortimanager') return 'show';
  if (os === 'junos' || os === 'edgeos') return 'set';
  // The JSON made from a UniFi backup (#61): shown as it is, without blocks.
  if (os === 'unifi' || os === 'unifi-switch') return 'plain';
  if (os === 'omada' || os === 'omada-switch') return 'plain';
  if (os === 'meraki' || os === 'meraki-switch' || os === 'aruba-central') return 'plain';
  if (os) return 'indent';
  if (vendor === 'fortinet') return 'fortios';
  if (vendor === 'cisco' || vendor === 'checkpoint') return 'indent';
  if (vendor === 'hpe' || vendor === 'tplink') return 'indent';
  if (vendor === 'juniper' || vendor === 'ubiquiti') return 'set';
  return 'plain';
}
