import {
  vendorOf,
  type Detected,
  type Detection,
  type OsId,
  type ShowCommand,
  type Vendor,
} from './types';
import { edgeswitchModel, edgeswitchVersion } from './edgeswitch';
import { tplinkModel } from './tplink';
import { detected, findLine, firstNonEmpty } from './util';

export interface Prompt {
  /** 0-based line index. */
  index: number;
  vendor: Vendor;
  hostname: string;
  command: string;
  /** FortiOS: the VDOM, or "global", written in the prompt. */
  context?: string;
}

// FGT-HQ # get system status   |   FGT-HQ (global) # show   |   FGT-HQ (root) $ diagnose ...
// FGT-HQ (global) # sudo OFFICE get router info bgp summary: in that VDOM (#110)
const FORTI_PROMPT =
  /^([A-Za-z0-9][\w.-]*)(?: \(([^)\s]+)\))? [#$] (?:sudo ([\w-]+) )?((?:(?:GET|POST) \/api\/v2\/\S*|(?:get|show|diagnose|diag|execute|exec|fnsysctl|config|edit|end|next)\b.*?))\s*$/;
// FGT-HQ (OFFICE) # GET /api/v2/monitor/router/ipv4?vdom=OFFICE: a call of the REST API (#112)
// SW-CORE#show version   |   SW-CORE>show ip interface brief   |   SW(config)#do show run
const CISCO_PROMPT =
  /^([A-Za-z0-9][\w.\-/:]*?)(?:\([^)]*\))?[#>]\s?((?:show|sh|sho|terminal|term|more|dir|ping|traceroute|do)\b.*?)\s*$/;

// admin@FW-BR7> show version   |   admin@FW-BR7# run show route   |   root@srx:RE:0% (shell, no)
const JUNOS_PROMPT =
  /^[\w.-]+@([A-Za-z0-9][\w.-]*)[>#] ((?:show|request|monitor|ping|traceroute|run|file|set|configure|edit|exit|commit)\b.*?)\s*$/;

// pfSense shell: [2.7.2-RELEASE][admin@fw-br8.example.org]/root: netstat -rn
const PFSENSE_PROMPT =
  /^\[[^\]]+\]\[[\w.-]+@([A-Za-z0-9][\w-]*)(?:\.[\w.-]+)?\][^:\s]*:\s(\S.*?)\s*$/;
// OPNsense shell (FreeBSD): root@fw-br9:~ # opnsense-version
const OPNSENSE_PROMPT =
  /^[\w.-]+@([A-Za-z0-9][\w-]*)(?:\.[\w.-]+)?:\S* [#%$] ((?:opnsense-version|configctl|cat|netstat|ifconfig|swanctl|ipsec|arp|pfctl|uname|ping|traceroute)\b.*?)\s*$/;
// EdgeOS (Vyatta): admin@ER-BR10:~$ show version   |   admin@ER-BR10# show (configuration mode)
const EDGEOS_PROMPT =
  /^[\w.-]+@([A-Za-z0-9][\w.-]*?):\S*?[$#] ((?:show|run|cat|configure|ping|traceroute)\b.*?)\s*$/;

// EdgeSwitch: (SW-BR10-ACC) #show version   |   (UBNT EdgeSwitch) (Config)#do show vlan
const EDGESWITCH_PROMPT =
  /^\(([A-Za-z0-9][\w .-]*)\)\s?(?:\([^)]*\)\s?)?[#>]\s?((?:show|sh|sho|do|terminal|ping|traceroute)\b.*?)\s*$/;

// Comware: <SW-BR1-DIST>display version (user view; "[SW-BR1-DIST]" is the system view).
const COMWARE_PROMPT = /^<([A-Za-z0-9][\w.-]*)>\s?((?:display|dis|disp|ping|tracert)\b.*?)\s*$/;

const COMWARE_VIEW = /^\[~?([A-Za-z0-9][\w./:-]*)\]\s?((?:display|dis|disp)\b.*?)\s*$/;

/** The name of the switch in a prompt of the system view: the longest "<name>" it begins with. */
function comwareName(lines: string[], view: string): string | undefined {
  let name: string | undefined;
  for (const line of lines) {
    if (!line.startsWith('<')) continue;
    const own = /^<([A-Za-z0-9][\w.-]*)>/.exec(line)?.[1];
    if (own && (view === own || view.startsWith(`${own}-`)) && own.length > (name?.length ?? 0))
      name = own;
  }
  // Without a user view in the log, only a name that is not one of a view inside.
  return name ?? (/[/:]|-(?:vlan|line|acl|ospf|bgp|aggregation)/i.test(view) ? undefined : view);
}

/** Finds the lines where a command was typed after a device prompt. */
export function findPrompts(lines: string[]): Prompt[] {
  const prompts: Prompt[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length === 0 || line.length > 300) continue;
    const c = line.charCodeAt(0);
    // pfSense: "[2.7.2-RELEASE][admin@fw-br8]/root: ...".
    if (c === 91) {
      const m = PFSENSE_PROMPT.exec(line);
      if (m)
        prompts.push({ index: i, vendor: 'netgate', hostname: m[1]!, command: normalize(m[2]!) });
      else {
        // Comware from the system view, "[SW-01]display ...", or from a view inside it,
        // "[SW-01-Vlan-interface10]display this": the name is the one of the user view (#83).
        const view = COMWARE_VIEW.exec(line);
        const name = view && comwareName(lines, view[1]!);
        if (name)
          prompts.push({
            index: i,
            vendor: 'hpe',
            hostname: name,
            command: normalize(view[2]!),
          });
      }
      continue;
    }
    // Comware: "<SW-01>display ...".
    if (c === 60) {
      const m = COMWARE_PROMPT.exec(line);
      if (m) prompts.push({ index: i, vendor: 'hpe', hostname: m[1]!, command: normalize(m[2]!) });
      continue;
    }
    if (c === 40) {
      const m = EDGESWITCH_PROMPT.exec(line);
      if (m) {
        const command = normalize(m[2]!).replace(/^do\s+/, '');
        prompts.push({ index: i, vendor: 'ubiquiti', hostname: m[1]!, command });
      }
      continue;
    }
    // Prompts start with a letter or a digit: skip indented and comment lines quickly.
    if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122))) continue;
    if (!line.includes('#') && !line.includes('>') && !line.includes('$') && !line.includes('%'))
      continue;
    let m = OPNSENSE_PROMPT.exec(line);
    if (m) {
      prompts.push({ index: i, vendor: 'deciso', hostname: m[1]!, command: normalize(m[2]!) });
      continue;
    }
    m = EDGEOS_PROMPT.exec(line);
    if (m) {
      // "run show ip route" in configuration mode is the operational command.
      const command = normalize(m[2]!).replace(/^run\s+/, '');
      prompts.push({ index: i, vendor: 'ubiquiti', hostname: m[1]!, command });
      continue;
    }
    m = FORTI_PROMPT.exec(line);
    if (m) {
      prompts.push({
        index: i,
        vendor: 'fortinet',
        hostname: m[1]!,
        command: normalize(m[4]!),
        ...((m[3] ?? m[2]) ? { context: m[3] ?? m[2]! } : {}),
      });
      continue;
    }
    m = JUNOS_PROMPT.exec(line);
    if (m) {
      // "run show route" in configuration mode is the operational command.
      const command = normalize(m[2]!).replace(/^run\s+/, '');
      prompts.push({ index: i, vendor: 'juniper', hostname: m[1]!, command });
      continue;
    }
    m = CISCO_PROMPT.exec(line);
    if (!m) continue;
    const command = normalize(m[2]!);
    // The clish of a Check Point gateway has the same prompt: its configuration says it (#110).
    if (/^show configuration$/.test(command) && isGaiaHeader(lines, i + 1)) {
      const hostname = m[1]!.replace(/:\d+$/, '');
      prompts.push({ index: i, vendor: 'checkpoint', hostname, command });
    } else prompts.push({ index: i, vendor: 'cisco', hostname: m[1]!, command });
  }
  return prompts;
}

function isGaiaHeader(lines: string[], from: number): boolean {
  return lines.slice(from, from + 5).some((l) => /^#\s*Configuration of\s+\S/.test(l));
}

/** A prompt with nothing typed after it, as found at the end of a terminal log. */
const BARE_PROMPTS = [
  // SW-01#   |   FGT-01 (global) #   |   (SW-01) (Config)#
  /^(?:[A-Za-z0-9][\w.\-/:]*(?:\([^)]*\))?(?: \([^)\s]+\))?|\([A-Za-z0-9][\w .-]*\)(?:\s?\([^)]*\))?)\s?[#>$]\s*$/,
  // admin@FW-01>   |   root@fw-01:~ #   |   <SW-01>   |   [2.7.2-RELEASE][admin@fw-01]/root: (#110)
  /^[\w.-]+@[A-Za-z0-9][\w.-]*(?::\S*?)? ?[#>$%]\s*$/,
  /^<[A-Za-z0-9][\w.-]*>\s*$/,
  /^\[[^\]]+\]\[[\w.-]+@[^\]]+\][^:\s]*:\s*$/,
];

export function isBarePrompt(line: string): boolean {
  return line.length < 300 && BARE_PROMPTS.some((prompt) => prompt.test(line));
}

function normalize(command: string): string {
  return command.trim().replace(/\s+/g, ' ');
}

/** The backup of a FortiGate, with its REST API (#112). */
const API_BACKUP = /^(?:get|post) \/api\/v2\/monitor\/system\/config\/backup\b/;

/** Commands whose output is the configuration itself. */
export function isConfigDump(prompt: Prompt): boolean {
  const cmd = prompt.command.toLowerCase();
  if (prompt.vendor === 'fortinet') return /^show(\s|$)/.test(cmd) || API_BACKUP.test(cmd);
  if (prompt.vendor === 'checkpoint') return true;
  // pfSense and OPNsense: the configuration is a file.
  if (prompt.vendor === 'netgate' || prompt.vendor === 'deciso')
    return /^cat\s+\/conf\/config\.xml\b/.test(cmd);
  // EdgeOS: "show configuration" (also "commands") and the file config.boot; EdgeSwitch (#91):
  // "show running-config".
  if (prompt.vendor === 'ubiquiti')
    return /^show\s+configuration\b|^cat\s+\/config\/config\.boot\b|^sho?w?\s+(?:run|start)/.test(
      cmd,
    );
  // Comware: "display current-configuration" (also "dis cu") and the saved one.
  if (prompt.vendor === 'hpe') return /^dis\w*\s+(cu\w*|saved-configuration|saved)\b/.test(cmd);
  // Junos: "show configuration", also "| display set"; in configuration mode, "show".
  if (prompt.vendor === 'juniper') return /^show(?:\s+conf\w*\b.*|\s*\|.*)?$/.test(cmd);
  return /^(do\s+)?(show|sh|sho)\s+(run|runn|runni|runnin|running|running-config|start|startup|startup-config)\b/.test(
    cmd,
  );
}

/**
 * A command whose output is the whole configuration, not a part of it ("show running-config",
 * not "show running-config interface 1/1/1"): in a session log with other commands, it is the
 * configuration of the device (#66).
 */
export function isFullConfigDump(prompt: Prompt): boolean {
  if (!isConfigDump(prompt)) return false;
  const cmd = prompt.command.toLowerCase().replace(/\s*\|\s*no-more\s*$/, '');
  switch (prompt.vendor) {
    case 'fortinet':
      return /^show(\s+full-configuration)?$/.test(cmd) || API_BACKUP.test(cmd);
    case 'checkpoint':
      return true;
    case 'juniper':
      return /^show(\s+conf\w*)?(\s*\|\s*display set)?$/.test(cmd);
    case 'ubiquiti':
      return /^show\s+configuration(\s+commands)?$|^cat\s+\/config\/config\.boot$|^sho?w?\s+(run[\w-]*|start[\w-]*)(\s+all)?$/.test(
        cmd,
      );
    case 'netgate':
    case 'deciso':
      return /^cat\s+\/conf\/config\.xml$/.test(cmd);
    case 'hpe':
      return /^dis\w*\s+(cu[\w-]*|saved-configuration|saved)$/.test(cmd);
    default:
      return /^(do\s+)?(show|sh|sho)\s+(run[\w-]*|start[\w-]*)(\s+all)?$/.test(cmd);
  }
}

/** Detection for a file containing commands typed after a prompt and their output. */
export function detectShowWithPrompts(lines: string[], prompts: Prompt[]): Detection {
  const first = prompts[0]!;
  const result: Detection = {
    kind: detected('show', 'show.prompt', first.index, lines),
    vendor: detected(first.vendor, 'show.prompt', first.index, lines),
    hostname: detected(first.hostname, 'show.prompt', first.index, lines),
    commands: prompts.map((p) => ({ command: p.command, line: p.index + 1, inferred: false })),
    syntax: 'show',
  };
  Object.assign(result, versionOfPrompts(lines, prompts));
  return result;
}

/**
 * What the version commands of a session log say about the device. The operating system
 * decides the vendor: an AOS-CX switch has the same "host#" prompt as a Cisco one (#64).
 */
export function versionOfPrompts(
  lines: string[],
  prompts: Prompt[],
): VersionInfo & Pick<Detection, 'vendor'> {
  const info: VersionInfo & Pick<Detection, 'vendor'> = {};
  prompts.forEach((prompt, n) => {
    const end = prompts[n + 1]?.index ?? lines.length;
    if (!isVersionCommand(prompt)) return;
    for (const [key, value] of Object.entries(versionInfo(lines, prompt.index + 1, end))) {
      const k = key as keyof VersionInfo;
      if (value && !info[k]) Object.assign(info, { [k]: value });
    }
  });
  // Without them, the commands only AOS-CX has say enough (#79).
  const aos = info.os
    ? undefined
    : prompts.find(
        (p) => ARUBAOS_COMMAND.test(p.command) || /VSF Domain ID/.test(lines[p.index + 2] ?? ''),
      );
  if (aos) info.os = detected<OsId>('arubaos-switch', 'arubaos.show-command', aos.index, lines);
  const instant = info.os ? undefined : prompts.find((p) => INSTANT_COMMAND.test(p.command));
  if (instant)
    info.os = detected<OsId>('aruba-instant', 'instant.show-command', instant.index, lines);
  const tplink = info.os ? undefined : prompts.find((p) => JETSTREAM_COMMAND.test(p.command));
  if (tplink) info.os = detected<OsId>('jetstream', 'tplink.show-command', tplink.index, lines);
  const edge = info.os ? undefined : prompts.find((p) => isEdgeswitchPrompt(lines[p.index]));
  if (edge) info.os = detected<OsId>('edgeswitch', 'edgeswitch.show-prompt', edge.index, lines);
  const cx = info.os ? undefined : prompts.find((p) => AOS_CX_COMMAND.test(p.command));
  if (cx) info.os = detected<OsId>('aos-cx', 'aoscx.show-command', cx.index, lines);
  if (info.os) info.vendor = { value: vendorOf(info.os.value), evidence: info.os.evidence };
  return info;
}

const AOS_CX_COMMAND = /^show\s+(vsx|vsf|lldp\s+neighbor-info|lacp\s+interfaces)\b/i;

/** The commands only ArubaOS-Switch has (#81). */
const ARUBAOS_COMMAND =
  /^show\s+(lldp\s+info|trunks|stacking|vlans|interfaces\s+brief)\b|^show\s+mac-address\s*$/i;

/** The commands only an Aruba Instant access point has (#85). */
const INSTANT_COMMAND =
  /^show\s+(aps|swarm|allowed-aps|ap-env|network-summary|wired-port-settings|port\s+status)\b/i;

/** The commands only a TP-Link JetStream has (#89). */
const JETSTREAM_COMMAND =
  /^show\s+(system-info|lldp\s+neighbor-information|power\s+inline\s+(?:information|configuration))\b/i;

/** The name in brackets, "(SW-BR10-ACC) #": the prompt of an EdgeSwitch (#91). */
export function isEdgeswitchPrompt(line: string | undefined): boolean {
  return line !== undefined && EDGESWITCH_PROMPT.test(line);
}

function isVersionCommand(prompt: Prompt): boolean {
  const cmd = prompt.command.toLowerCase();
  if (prompt.vendor === 'fortinet')
    return /^get\s+(?:sys(tem)?\s+stat(us)?|\/api\/v2\/monitor\/system\/status)\b/.test(cmd);
  if (prompt.vendor === 'juniper') return /^show\s+ver(s|si|sio|sion)?\b/.test(cmd);
  if (prompt.vendor === 'netgate') return /^cat\s+\/etc\/version\b/.test(cmd);
  if (prompt.vendor === 'deciso') return /^opnsense-version\b/.test(cmd);
  // "show sysinfo" of an EdgeSwitch (#91) has the name of the switch.
  if (prompt.vendor === 'ubiquiti') return /^sho?w?\s+(?:ver|sysinfo\b)/.test(cmd);
  if (prompt.vendor === 'hpe') return /^dis(p|pl|pla|play)?\s+ver(s|si|sio|sion)?\b/.test(cmd);
  // "show system" is the AOS-CX command with the model and the serial number (#64).
  return /^(do\s+)?(show|sh|sho)\s+(ver(s|si|sio|sion)?\b|system(\s+information|-info)?\s*$)/.test(
    cmd,
  );
}

interface Signature {
  re: RegExp;
  command: string;
  vendor: Vendor;
  /** The output describes the device itself (version, model): parse it. */
  version?: boolean;
}

const SIGNATURES: Signature[] = [
  {
    re: /^Cisco IOS XE Software, Version/,
    command: 'show version',
    vendor: 'cisco',
    version: true,
  },
  { re: /^Cisco IOS Software\b.*Version/, command: 'show version', vendor: 'cisco', version: true },
  {
    re: /^Cisco Nexus Operating System \(NX-OS\) Software/,
    command: 'show version',
    vendor: 'cisco',
    version: true,
  },
  {
    re: /^Cisco Adaptive Security Appliance Software Version/,
    command: 'show version',
    vendor: 'cisco',
    version: true,
  },
  {
    re: /^Version: (FortiGate|FortiWiFi|FortiGateRugged|FortiSwitch)-/,
    command: 'get system status',
    vendor: 'fortinet',
    version: true,
  },
  { re: /^Device ID: /, command: 'show cdp neighbors detail', vendor: 'cisco' },
  { re: /^Device ID\s+Local Intrfce\s+Holdtme/, command: 'show cdp neighbors', vendor: 'cisco' },
  { re: /^Chassis id: /, command: 'show lldp neighbors detail', vendor: 'cisco' },
  {
    re: /^Port\s+Name\s+Status\s+Vlan\s+Duplex\s+Speed\s+Type/,
    command: 'show interfaces status',
    vendor: 'cisco',
  },
  { re: /^VLAN\s+Name\s+Status\s+Ports/, command: 'show vlan brief', vendor: 'cisco' },
  {
    re: /^Group\s+Port-channel\s+Protocol\s+Ports/,
    command: 'show etherchannel summary',
    vendor: 'cisco',
  },
  // Cisco Nexus (#77).
  {
    re: /^Group\s+Port-\s+Type\s+Protocol\s+Member Ports/,
    command: 'show port-channel summary',
    vendor: 'cisco',
  },
  { re: /^vPC domain id\s+:/, command: 'show vpc', vendor: 'cisco' },
  {
    re: /^\s+VLAN\s+MAC Address\s+Type\s+age\s+Secure\s+NTFY/,
    command: 'show mac address-table',
    vendor: 'cisco',
  },
  { re: /^IP ARP Table for /, command: 'show ip arp', vendor: 'cisco' },
  { re: /^\s*Mac Address Table\s*$/, command: 'show mac address-table', vendor: 'cisco' },
  {
    re: /^Protocol\s+Address\s+Age \(min\)\s+Hardware Addr\s+Type\s+Interface/,
    command: 'show ip arp',
    vendor: 'cisco',
  },
  { re: /^NAME: ".*", DESCR: "/, command: 'show inventory', vendor: 'cisco' },
  { re: /^Interface\s+Admin\s+Oper\s+Power/, command: 'show power inline', vendor: 'cisco' },
  // Aruba AOS-CX (#79).
  { re: /^Hostname {8,}: \S/, command: 'show system', vendor: 'hpe', version: true },
  {
    re: /^Port\s+Native\s+Mode\s+Type\s+Enabled/,
    command: 'show interface brief',
    vendor: 'hpe',
  },
  {
    re: /^MAC Address\s+VLAN\s+Type\s+Port/,
    command: 'show mac-address-table',
    vendor: 'hpe',
  },
  { re: /^IPv4 Address\s+MAC\s+Port\s+Physical Port/, command: 'show arp', vendor: 'hpe' },
  { re: /^LLDP Neighbor Information\s*$/, command: 'show lldp neighbor-info', vendor: 'hpe' },
  { re: /^Actor details of all interfaces/, command: 'show lacp interfaces', vendor: 'hpe' },
  { re: /^ISL State\s+:/, command: 'show vsx brief', vendor: 'hpe' },
  { re: /^VSX Operational State/, command: 'show vsx status', vendor: 'hpe' },
  // ArubaOS-Switch (#81).
  { re: /^Image stamp:/, command: 'show version', vendor: 'hpe', version: true },
  {
    re: /^\s*Status and Counters - General System Information/,
    command: 'show system',
    vendor: 'hpe',
    version: true,
  },
  {
    re: /^\s*Port\s+Type\s+\|\s+Alert\s+Enabled/,
    command: 'show interfaces brief',
    vendor: 'hpe',
  },
  {
    re: /^\s*Port\s+Name\s+Status\s+Config-mode/,
    command: 'show interfaces status',
    vendor: 'hpe',
  },
  { re: /^\s*VLAN ID\s+Name\s+\|\s+Status/, command: 'show vlans', vendor: 'hpe' },
  {
    re: /^\s*MAC Address\s+(?:Ports?\s+VLAN|Located on Port)/,
    command: 'show mac-address',
    vendor: 'hpe',
  },
  { re: /^\s*IP Address\s+MAC Address\s+Type\s+Port/, command: 'show arp', vendor: 'hpe' },
  {
    re: /^\s*LLDP Remote Devices? Information/,
    command: 'show lldp info remote-device',
    vendor: 'hpe',
  },
  // Aruba Instant (#85).
  {
    re: /^Aruba Operating System Software\.|^ArubaOS \(MODEL: /,
    command: 'show version',
    vendor: 'hpe',
    version: true,
  },
  {
    re: /^Name\s+IP Address\s+Mode\s+Spectrum\s+Clients\s+Type/,
    command: 'show aps',
    vendor: 'hpe',
  },
  { re: /^Client List\s*$/, command: 'show clients', vendor: 'hpe' },
  { re: /^Kernel IP routing table/, command: 'show ip route', vendor: 'hpe' },
  // TP-Link JetStream (#89).
  {
    re: /^\s*System Description\s+- \S/,
    command: 'show system-info',
    vendor: 'tplink',
    version: true,
  },
  {
    re: /^\s*Port\s+Status\s+Speed\s+Duplex\s+FlowCtrl/,
    command: 'show interface status',
    vendor: 'tplink',
  },
  {
    re: /^\s*MAC(?: Address)?\s+VLAN\s+Port\s+Type\s+Aging/,
    command: 'show mac address-table',
    vendor: 'tplink',
  },
  {
    re: /^\s*Interface\s+Address\s+Hardware Addr\s+Type/,
    command: 'show arp',
    vendor: 'tplink',
  },
  {
    re: /^LLDP Neighbor Information:/,
    command: 'show lldp neighbor-information',
    vendor: 'tplink',
  },
  {
    re: /^\s*Interface\s+Power\(w\)\s+Current\(mA\)/,
    command: 'show power inline information',
    vendor: 'tplink',
  },
  // Ubiquiti EdgeSwitch (#91).
  {
    re: /^System Description\.+ .*EdgeSwitch/,
    command: 'show version',
    vendor: 'ubiquiti',
    version: true,
  },
  {
    re: /^VLAN ID\s+MAC Address\s+Interface\s+IfIndex\s+Status/,
    command: 'show mac-addr-table',
    vendor: 'ubiquiti',
  },
  {
    re: /^VLAN ID\s+VLAN Name\s+VLAN Type/,
    command: 'show vlan',
    vendor: 'ubiquiti',
  },
  {
    re: /^Port\s+Name\s+State\s+Mode\s+Status\s+Type\s+Status/,
    command: 'show interfaces status all',
    vendor: 'ubiquiti',
  },
  {
    re: /^LLDP Remote Device Summary/,
    command: 'show lldp remote-device all',
    vendor: 'ubiquiti',
  },
  {
    re: /^LLDP Remote Device Detail/,
    command: 'show lldp remote-device detail',
    vendor: 'ubiquiti',
  },
  {
    re: /^Intf\s+Detection\s+Class\s+Consumed/,
    command: 'show poe status all',
    vendor: 'ubiquiti',
  },
  // HPE Comware (#83).
  {
    re: /^(?:HPE|HP|H3C) Comware (?:Platform )?Software, Version/,
    command: 'display version',
    vendor: 'hpe',
    version: true,
  },
  {
    re: /^(?:The )?[Bb]rief information (?:on|of) interfaces?(?:\(s\))? (?:in|under) \S+ mode/,
    command: 'display interface brief',
    vendor: 'hpe',
  },
  {
    re: /^Aggregat(?:e|ion) Interface: (?:Bridge|Route)-Aggregation/,
    command: 'display link-aggregation verbose',
    vendor: 'hpe',
  },
  {
    re: /^Brief information about all VLANs/,
    command: 'display vlan brief',
    vendor: 'hpe',
  },
  {
    re: /^MAC ADDR(?:ESS)?\s+VLAN ID\s+STATE\s+PORT/i,
    command: 'display mac-address',
    vendor: 'hpe',
  },
  {
    re: /^\s*IP address\s+MAC address\s+VLAN(?:\/VSI name| ID)?\s+Interface/i,
    command: 'display arp',
    vendor: 'hpe',
  },
  {
    re: /^LLDP neighbor-information of port \d+/,
    command: 'display lldp neighbor-information verbose',
    vendor: 'hpe',
  },
  {
    re: /^(?:System Name\s+)?Local Interface\s+Chassis ID\s+Port ID/,
    command: 'display lldp neighbor-information list',
    vendor: 'hpe',
  },
  { re: /^MemberID\s+Role\s+Priority\s+CPU-Mac/i, command: 'display irf', vendor: 'hpe' },
  { re: /^DEVICE_NAME\s+: /, command: 'display device manuinfo', vendor: 'hpe' },
  { re: /^Interface\s+PoE\s+Priority\s+CurPower/, command: 'display poe interface', vendor: 'hpe' },
  {
    re: /^Destination\/Mask\s+Proto\s+Pre\s+Cost/,
    command: 'display ip routing-table',
    vendor: 'hpe',
  },
  // Cisco Small Business.
  {
    re: /^Port\s+Type\s+Duplex\s+Speed\s+Neg\s+ctrl\s+State/,
    command: 'show interfaces status',
    vendor: 'cisco',
  },
  {
    re: /^\s+Vlan\s+Mac Address\s+Port\s+Type\s*$/,
    command: 'show mac address-table',
    vendor: 'cisco',
  },
  {
    re: /^\s*Port\s+Device ID\s+Port ID\s+System Name\s+Capabilities/,
    command: 'show lldp neighbors',
    vendor: 'cisco',
  },
  {
    re: /^\s*Port\s+Powered Device\s+State\s+Status\s+Priority\s+Class/,
    command: 'show power inline',
    vendor: 'cisco',
  },
  // FortiOS.
  {
    re: /^Codes: K - kernel, C - connected, S - static/,
    command: 'get router info routing-table all',
    vendor: 'fortinet',
  },
  {
    re: /^'[^']+' \S+:\d+\s+selectors\(total,up\):/,
    command: 'get vpn ipsec tunnel summary',
    vendor: 'fortinet',
  },
  {
    re: /^Health Check\(.+\):\s*$/,
    command: 'diagnose sys sdwan health-check',
    vendor: 'fortinet',
  },
  {
    re: /^Service\(\d+\): Address Mode/,
    command: 'diagnose sys sdwan service',
    vendor: 'fortinet',
  },
  { re: /^== \[onboard\]\s*$/, command: 'get system interface physical', vendor: 'fortinet' },
];

/** Where each output recognised from its shape begins, in a file without prompts. */
export function signatureStarts(lines: string[]): { index: number; command: string }[] {
  const out: { index: number; command: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length === 0 || line.length > 300) continue;
    const sig = SIGNATURES.find((s) => s.re.test(line));
    if (!sig) continue;
    // The same command matches only once in a row (CDP has one block per neighbour).
    if (out.at(-1)?.command === sig.command) continue;
    out.push({ index: i, command: sig.command });
  }
  return out;
}

/** Detection for command output without prompts, from the shape of the output. */
export function detectShowSignature(lines: string[]): Detection | null {
  const limit = Math.min(lines.length, 300);
  const commands: ShowCommand[] = [];
  let vendor: Vendor | null = null;
  let anchor = -1;
  for (let i = 0; i < limit; i++) {
    const line = lines[i]!;
    for (const sig of SIGNATURES) {
      if (!sig.re.test(line)) continue;
      if (commands.some((c) => c.command === sig.command)) break;
      commands.push({ command: sig.command, line: i + 1, inferred: true });
      vendor ??= sig.vendor;
      if (anchor === -1) anchor = i;
      break;
    }
  }
  if (commands.length === 0 || vendor === null) return null;
  const result: Detection = {
    kind: detected('show', 'show.signature', anchor, lines),
    vendor: detected(vendor, 'show.signature', anchor, lines),
    commands,
    syntax: 'show',
  };
  // Only a file that starts with "show version" describes the device itself: other outputs
  // (CDP, LLDP) also contain software versions, but of the neighbours.
  let first = firstNonEmpty(lines);
  // An EdgeSwitch writes "Switch: 1" before its description (#91).
  if (first !== -1 && /^Switch: \d+\s*$/.test(lines[first]!))
    first = firstNonEmpty(lines, first + 1);
  if (first !== -1 && SIGNATURES.some((s) => s.version && s.re.test(lines[first]!))) {
    Object.assign(result, versionInfo(lines, first, lines.length));
  }
  return result;
}

type VersionInfo = Partial<
  Pick<Detection, 'os' | 'version' | 'build' | 'model' | 'hostname' | 'stack'>
>;

/** Device details from the output of "show version" or "get system status". */
function versionInfo(lines: string[], from: number, to: number): VersionInfo {
  const info: VersionInfo = {};
  const set = <K extends keyof VersionInfo>(key: K, value: VersionInfo[K]) => {
    if (value && !info[key]) info[key] = value;
  };
  const rule = 'show.version-output' as const;

  const forti = findLine(
    lines,
    /^Version: (FortiGate|FortiWiFi|FortiGateRugged|FortiSwitch)-(\S+) v(\d+\.\d+\.\d+),build(\d+)/,
    from,
    to,
  );
  if (forti) {
    const [, family, model, version, build] = forti.match;
    // A FortiSwitch (#41), with its model as its configuration writes it.
    const fortiswitch = family === 'FortiSwitch';
    set('os', detected<OsId>(fortiswitch ? 'fortiswitchos' : 'fortios', rule, forti.index, lines));
    set('version', detected(version!, rule, forti.index, lines));
    set('build', detected(build!, rule, forti.index, lines));
    set(
      'model',
      detected(
        fortiswitch ? `FortiSwitch ${model}` : `${family}-${model}`,
        rule,
        forti.index,
        lines,
      ),
    );
    const host = findLine(lines, /^Hostname:\s+(\S+)/, from, to);
    if (host) set('hostname', detected(host.match[1]!, rule, host.index, lines));
    return info;
  }

  // The REST API of a FortiGate (#112): '"version":"v7.4.4"', '"model_name":"FortiGate"'.
  const api = findLine(lines, /"version"\s*:\s*"v(\d+\.\d+\.\d+)"/, from, to);
  if (api) {
    set('os', detected<OsId>('fortios', rule, api.index, lines));
    set('version', detected(api.match[1]!, rule, api.index, lines));
    const build = findLine(lines, /"build"\s*:\s*(\d+)/, from, to);
    if (build) set('build', detected(build.match[1]!, rule, build.index, lines));
    const name = findLine(lines, /"model_name"\s*:\s*"([^"]+)"/, from, to);
    const number = findLine(lines, /"model_number"\s*:\s*"([^"]+)"/, from, to);
    if (name && number) {
      const model = `${name.match[1]}-${number.match[1]}`;
      set('model', detected(model, rule, name.index, lines));
    }
    const host = findLine(lines, /"hostname"\s*:\s*"([^"]+)"/, from, to);
    if (host) set('hostname', detected(host.match[1]!, rule, host.index, lines));
    return info;
  }

  // Junos: "Hostname: FW-BR7", "Model: srx340", "Junos: 22.4R3-S2.11".
  const junos =
    findLine(lines, /^Junos:\s+(\S+)/, from, to) ??
    findLine(lines, /^JUNOS Software Release \[([^\]]+)\]/, from, to);
  if (junos) {
    set('os', detected<OsId>('junos', rule, junos.index, lines));
    set('version', detected(junos.match[1]!, rule, junos.index, lines));
    const model = findLine(lines, /^Model:\s+(\S+)/, from, to);
    if (model) set('model', detected(junosModel(model.match[1]!), rule, model.index, lines));
    const host = findLine(lines, /^Hostname:\s+(\S+)/, from, to);
    if (host) set('hostname', detected(host.match[1]!, rule, host.index, lines));
    return info;
  }

  // EdgeOS: "Version:      v2.0.9-hotfix.7", "HW model:     EdgeRouter 4".
  const edgeos = findLine(lines, /^Version:\s+v(\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?)/, from, to);
  if (edgeos) {
    set('os', detected<OsId>('edgeos', rule, edgeos.index, lines));
    set('version', detected(edgeos.match[1]!, rule, edgeos.index, lines));
    const model = findLine(lines, /^HW model:\s+(\S.*?)\s*$/, from, to);
    if (model) set('model', detected(model.match[1]!, rule, model.index, lines));
    return info;
  }

  // pfSense: "2.7.2-RELEASE" (cat /etc/version); OPNsense: "OPNsense 25.1.5_5 (amd64)".
  const opnsense = findLine(lines, /^OPNsense\s+(\d[\w.-]*)/, from, to);
  if (opnsense) {
    set('os', detected<OsId>('opnsense', rule, opnsense.index, lines));
    set('version', detected(opnsense.match[1]!, rule, opnsense.index, lines));
    return info;
  }
  const pfsense = findLine(lines, /^(\d+\.\d+(?:\.\d+)?(?:-p\d+)?)-RELEASE\b/, from, to);
  if (pfsense) {
    set('os', detected<OsId>('pfsense', rule, pfsense.index, lines));
    set('version', detected(pfsense.match[1]!, rule, pfsense.index, lines));
    return info;
  }

  // AOS-CX (#64): "show version" ("AOS-CX" alone on a line, then "Version : ML.10.16.1040")
  // and "show system" ("Product Name : JL727B 6200F ...", "AOS-CX Version : ...").
  const cxHeader = findLine(lines, /^AOS-CX\s*$/, from, to);
  const cxSystem = findLine(lines, /^AOS-CX Version\s*:\s*(\S+)/, from, to);
  if (cxHeader || cxSystem) {
    const cxRule = cxSystem ? 'aoscx.show-system' : 'aoscx.show-version';
    const version = cxSystem ?? findLine(lines, /^Version\s*:\s*(\S+)/, from, to);
    const anchor = cxSystem ?? cxHeader!;
    set('os', detected<OsId>('aos-cx', cxRule, anchor.index, lines));
    if (version) set('version', detected(version.match[1]!, cxRule, version.index, lines));
    const product = findLine(lines, /^Product Name\s*:\s*([JRS]\w{5})\b/, from, to);
    if (product) {
      set('model', detected(product.match[1]!.toUpperCase(), cxRule, product.index, lines));
    }
    const host = findLine(lines, /^Hostname\s*:\s*(\S+)/, from, to);
    if (host) set('hostname', detected(host.match[1]!, cxRule, host.index, lines));
    return info;
  }

  // ArubaOS-Switch (#81): "show system" ("System Name", "Software revision  : WC.16.10.0009")
  // and "show version" ("Image stamp:", then the release alone on a line).
  const aosSystem = findLine(
    lines,
    /^\s*Software revision\s+:\s+([A-Z]{1,2}\.\d\d\.\d\d\S*)/,
    from,
    to,
  );
  const aosStamp = findLine(lines, /^\s*Image stamp:/, from, to);
  if (aosSystem || aosStamp) {
    const aosRule = aosSystem ? 'arubaos.show-system' : 'arubaos.show-version';
    const version =
      aosSystem ?? findLine(lines, /^\s+([A-Z]{1,2}\.\d\d\.\d\d\S*)\s*$/, aosStamp!.index, to);
    const anchor = aosSystem ?? aosStamp!;
    set('os', detected<OsId>('arubaos-switch', aosRule, anchor.index, lines));
    if (version) set('version', detected(version.match[1]!, aosRule, version.index, lines));
    const host = findLine(lines, /^\s*System Name\s+:\s+(\S.*?)\s*$/, from, to);
    if (host) set('hostname', detected(host.match[1]!, aosRule, host.index, lines));
    return info;
  }

  // Aruba Instant (#85): "ArubaOS (MODEL: 515), Version 8.10.0.6-8.10.0.6".
  const instant = findLine(
    lines,
    /^ArubaOS \(MODEL: ([^)]+)\), Version (\d+(?:\.\d+)+)(-\S+)?/,
    from,
    to,
  );
  if (instant) {
    const iapRule = 'instant.show-version';
    const [, model, release, own] = instant.match;
    set('os', detected<OsId>('aruba-instant', iapRule, instant.index, lines));
    set('version', detected(release! + (own ?? ''), iapRule, instant.index, lines));
    set('model', detected(instantModel(model!), iapRule, instant.index, lines));
    return info;
  }

  // TP-Link JetStream (#89): " Hardware Version     - T2600G-28TS 3.0",
  // " Software Version     - 3.0.0 Build 20170820 Rel.65183(s)".
  const jetstream = findLine(
    lines,
    /^\s*Software Version\s+- (\d+(?:\.\d+)+)(?:\s+Build\s+(\S+(?:\s+Rel\.\d+)?))?/,
    from,
    to,
  );
  if (jetstream) {
    const tpRule = 'tplink.show-system';
    set('os', detected<OsId>('jetstream', tpRule, jetstream.index, lines));
    set('version', detected(jetstream.match[1]!, tpRule, jetstream.index, lines));
    if (jetstream.match[2])
      set('build', detected(jetstream.match[2], tpRule, jetstream.index, lines));
    const model = findLine(lines, /^\s*Hardware Version\s+- (\S+)/, from, to);
    if (model) set('model', detected(tplinkModel(model.match[1]!), tpRule, model.index, lines));
    const host = findLine(lines, /^\s*System Name\s+- (\S.*?)\s*$/, from, to);
    if (host) set('hostname', detected(host.match[1]!, tpRule, host.index, lines));
    return info;
  }

  // EdgeSwitch (#91): "show version" and "show sysinfo", a label, dots and the value.
  const edgeswitch = findLine(lines, /^System Description\.+ (.*EdgeSwitch.*?)\s*$/, from, to);
  if (edgeswitch) {
    const esRule = 'edgeswitch.show-version';
    set('os', detected<OsId>('edgeswitch', esRule, edgeswitch.index, lines));
    const software = findLine(lines, /^Software Version\.+ (\S+)/, from, to);
    const release = edgeswitchVersion(
      software?.match[1] ?? edgeswitch.match[1]!.split(/,\s*/)[1] ?? '',
    );
    const at = (software ?? edgeswitch).index;
    if (release) set('version', detected(release.version, esRule, at, lines));
    if (release?.build) set('build', detected(release.build, esRule, at, lines));
    const own = findLine(lines, /^Machine Model\.+ (ES-\S+)/, from, to) ?? edgeswitch;
    const model = edgeswitchModel(own.match[1]!);
    if (model) set('model', detected(model, esRule, own.index, lines));
    const host = findLine(lines, /^System Name\.+ (\S.*?)\s*$/, from, to);
    if (host) set('hostname', detected(host.match[1]!, esRule, host.index, lines));
    return info;
  }

  // Comware (#64): "HPE Comware Software, Version 7.1.070, Release 3208P02" and
  // "HPE 5130 24G 4SFP+ EI Switch uptime is ...".
  const comware = findLine(
    lines,
    /Comware (?:Platform )?Software, Version (\d+(?:\.\d+)+),?\s*(?:Release|ESS|Feature)\s+(\S+)/,
    from,
    to,
  );
  if (comware) {
    const cwRule = 'comware.display-version';
    set('os', detected<OsId>('comware', cwRule, comware.index, lines));
    set('version', detected(comware.match[1]!, cwRule, comware.index, lines));
    set('build', detected(comware.match[2]!, cwRule, comware.index, lines));
    const model = findLine(lines, /^(?:HPE|H3C|HP)\s+(.+?)\s+uptime is\b/, from, to);
    if (model) set('model', detected(model.match[1]!, cwRule, model.index, lines));
    return info;
  }

  const xe = findLine(lines, /^Cisco IOS XE Software, Version\s+(\S+)/, from, to);
  const ios = findLine(lines, /^Cisco IOS Software\b.*?Version\s+([^,\s]+)/, from, to);
  const nxos = findLine(lines, /^\s*(?:NXOS|system):\s+version\s+(\S+)/, from, to);
  const asa = findLine(
    lines,
    /^Cisco Adaptive Security Appliance Software Version\s+(\S+)/,
    from,
    to,
  );
  const os: [OsId, typeof xe] | null = xe
    ? ['ios-xe', xe]
    : asa
      ? ['asa', asa]
      : nxos
        ? ['nx-os', nxos]
        : ios
          ? ['ios', ios]
          : null;
  if (!os) return info;
  const [osId, match] = os;
  set('os', detected(osId, rule, match!.index, lines));
  set('version', detected(match!.match[1]!, rule, match!.index, lines));

  if (osId === 'nx-os') {
    // Nexus (#77): "  cisco Nexus9000 C93180YC-FX Chassis", "  Device name: SW-DC-NX1".
    const chassis = findLine(lines, NEXUS_CHASSIS, from, to);
    if (chassis)
      set(
        'model',
        detected(nexusModel(chassis.match[1]!, chassis.match[2]), rule, chassis.index, lines),
      );
    const name = findLine(lines, /^\s+Device name:\s+(\S+)/, from, to);
    if (name) set('hostname', detected(name.match[1]!, rule, name.index, lines));
    return info;
  }

  const model =
    findLine(lines, /^Model [Nn]umber\s*:\s*(\S+)/, from, to) ??
    findLine(lines, /^Hardware:\s+([^,\s]+)/, from, to) ??
    findLine(lines, /^cisco\s+(\S+)\s.*processor/, from, to);
  if (model) set('model', detected(model.match[1]!, rule, model.index, lines));

  const host = findLine(lines, /^(\S+) uptime is /, from, to);
  if (host) set('hostname', detected(host.match[1]!, rule, host.index, lines));

  const table = findLine(lines, /^Switch\s+Ports\s+Model\s+SW Version/, from, to);
  if (table) {
    let members = 0;
    let second = -1;
    for (let i = table.index + 2; i < to; i++) {
      if (!/^\*?\s+\d+\s+\d+\s+\S+/.test(lines[i]!)) break;
      members++;
      if (members === 2) second = i;
    }
    if (members > 1) set('stack', detected(members, rule, second, lines) as Detected<number>);
  }
  return info;
}

/** The line of "show version" with the model of a Nexus: "  cisco Nexus9000 C93180YC-FX Chassis". */
export const NEXUS_CHASSIS =
  /^\s+cisco\s+Nexus\s?(\d{4,6}\w*)(?:\s+(C\d\S*))?.*?(?:Chassis|\bSlot\b)/i;

/** "9000 C93180YC-FX" → "N9K-C93180YC-FX"; "5548" → "N5K-C5548". */
export function nexusModel(series: string, model?: string): string {
  const name = model ?? `C${series.toUpperCase()}`;
  const family = series.startsWith('77') ? 'N77' : `N${series[0]}K`;
  return `${family}-${name.toUpperCase()}`;
}

/** "515" in the shows of an Aruba Instant access point, "AP-515" as the model is named (#85). */
export function instantModel(text: string): string {
  const name = text.trim();
  return /^\d/.test(name) ? `AP-${name}` : name;
}

/** "srx340" as Junos writes it, "SRX340" as the model is named. */
export function junosModel(text: string): string {
  return /^(srx|ex|mx|qfx|vsrx)/i.test(text) ? text.toUpperCase() : text;
}
