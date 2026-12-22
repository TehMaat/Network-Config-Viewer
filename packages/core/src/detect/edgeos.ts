// Ubiquiti EdgeOS (#63): the configuration of an EdgeRouter as "show configuration commands",
// one "set" command per line, or as the config.boot of the backup of the web interface, the
// same tree with braces. The commands are told apart from those of Junos by what only EdgeOS
// writes: "ethernet eth0" interfaces, "firewall name" rulesets, "service nat rule", the
// "service gui" and "ubnt-discover" services.

import type { Detection } from './types';
import { detected, findLine } from './util';

/** Statements only EdgeOS writes, as "set" commands. */
const SET_RULES = [
  /^set interfaces (?:ethernet eth\d+|switch switch\d+|bonding bond\d+)\b/,
  /^set firewall (?:name|modify) \S+ (?:rule \d+|default-action)\b/,
  /^set firewall group (?:address-group|network-group|port-group) \S/,
  /^set service (?:nat rule \d+|gui|ubnt-discover|unms)\b/,
  /^set system (?:offload|analytics-handler|traffic-analysis|conntrack)\b/,
  /^set vpn ipsec (?:site-to-site peer|ike-group|esp-group|ipsec-interfaces|auto-firewall-nat-exclude)\b/,
  /^set port-forward\b/,
];

/** The same statements in the tree with braces, by their indentation. */
const BRACE_RULES = [
  /^\s{4}(?:ethernet eth\d+|switch switch\d+|bonding bond\d+) \{\s*$/,
  /^\s{4}(?:name|modify) \S+ \{\s*$/,
  /^\s{4}(?:nat|gui|ubnt-discover|unms) \{\s*$/,
  /^\s{4}(?:offload|analytics-handler|traffic-analysis|conntrack) \{\s*$/,
  /^\s{8}(?:site-to-site|ike-group \S+|esp-group \S+) \{\s*$/,
  /^port-forward \{\s*$/,
];

/**
 * What only the UniFi Security Gateway writes (#61): the DHCP networks named by the UniFi
 * application ("net_LAN_eth1_10.0.0.0-24") and its automatic rules 3001 and 3002 in the
 * rulesets of the networks (WAN_IN, LAN_LOCAL, GUEST_IN). To be checked on real gateways.
 */
const USG_RULES = [
  /^(?:set service dhcp-server shared-network-name|\s+shared-network-name) '?net_\S+_eth\d+_\d/,
  /^(?:set firewall name|\s{4}name) (?:WAN|LAN|GUEST)_(?:IN|OUT|LOCAL) (?:rule|\{)/,
];

/** The model of a UniFi Security Gateway, when the configuration is one. */
function usg(lines: string[], result: Detection, limit: number) {
  const found = USG_RULES.map((re) => findLine(lines, re, 0, limit));
  if (found.some((f) => !f)) return;
  const first = Math.min(...found.map((f) => f!.index));
  result.model = detected('UniFi Security Gateway', 'edgeos.usg', first, lines);
}

/** "/* Release version: v2.0.9-hotfix.7.5622731.230615.0857 *\/" at the end of config.boot. */
const RELEASE = /Release version: v(\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?)/;

export function detectEdgeos(lines: string[]): Detection | null {
  const limit = Math.min(lines.length, 5000);
  const set = hits(lines, SET_RULES, limit, 115); // "s"
  if (set.count >= 2) {
    const result: Detection = {
      kind: detected('config', 'edgeos.set', set.first, lines),
      vendor: detected('ubiquiti', 'edgeos.set', set.first, lines),
      os: detected('edgeos', 'edgeos.set', set.first, lines),
      syntax: 'set',
    };
    const host = findLine(lines, /^set system host-name '?([^'\s]+)'?\s*$/, 0, limit);
    if (host) result.hostname = detected(host.match[1]!, 'edgeos.hostname', host.index, lines);
    usg(lines, result, limit);
    return result;
  }
  const top = findLine(lines, /^(?:firewall|interfaces|service|system|vpn) \{\s*$/, 0, 200);
  if (!top) return null;
  const braces = hits(lines, BRACE_RULES, limit);
  if (braces.count < 2) return null;
  const result: Detection = {
    kind: detected('config', 'edgeos.braces', braces.first, lines),
    vendor: detected('ubiquiti', 'edgeos.braces', braces.first, lines),
    os: detected('edgeos', 'edgeos.braces', braces.first, lines),
    syntax: 'set',
  };
  const host = findLine(lines, /^\s{4}host-name "?([^"\s]+)"?\s*$/, 0, lines.length);
  if (host) result.hostname = detected(host.match[1]!, 'edgeos.hostname', host.index, lines);
  const release = findLine(lines, RELEASE, Math.max(0, lines.length - 20), lines.length);
  if (release) result.version = detected(release.match[1]!, 'edgeos.version', release.index, lines);
  usg(lines, result, limit);
  return result;
}

function hits(
  lines: string[],
  rules: RegExp[],
  limit: number,
  firstChar?: number,
): { count: number; first: number } {
  const found = new Set<number>();
  let first = -1;
  for (let i = 0; i < limit && found.size < rules.length; i++) {
    const line = lines[i]!;
    if (firstChar !== undefined && line.charCodeAt(0) !== firstChar) continue;
    rules.forEach((re, n) => {
      if (!found.has(n) && re.test(line)) {
        found.add(n);
        if (first === -1 || i < first) first = i;
      }
    });
  }
  return { count: found.size, first };
}
