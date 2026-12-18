// Juniper Junos (#57): the configuration of an SRX as "show configuration | display set", one
// "set" command per line. The hierarchy with braces ("show configuration") is recognised too,
// but not read: the app asks for the "display set" export.

import type { Detection } from './types';
import { detected, findLine, unquote } from './util';

/** Statements only Junos writes, in "display set" form. */
const SET_RULES = [
  /^(?:set|deactivate) system host-name \S/,
  /^set version \d+\.\d+/,
  /^(?:set|deactivate) interfaces [a-z]{2,5}-?\d*(?:\/\d+)*\S* unit \d+/,
  /^(?:set|deactivate) security (?:zones security-zone|policies from-zone|policies global|nat (?:source|destination|static)|ike gateway|ipsec vpn|address-book)\b/,
  /^(?:set|deactivate) routing-options (?:static route|autonomous-system|router-id)\b/,
  /^(?:set|deactivate) protocols (?:bgp group|ospf area|lldp)\b/,
];

/** "show configuration | display set", or the hierarchy with braces. */
export function detectJunos(lines: string[]): Detection | null {
  const limit = Math.min(lines.length, 5000);
  const hits = new Set<number>();
  let first = -1;
  for (let i = 0; i < limit && hits.size < SET_RULES.length; i++) {
    const line = lines[i]!;
    if (line.charCodeAt(0) !== 115 && line.charCodeAt(0) !== 100) continue; // "s", "d"
    SET_RULES.forEach((re, n) => {
      if (!hits.has(n) && re.test(line)) {
        hits.add(n);
        if (first === -1 || i < first) first = i;
      }
    });
  }
  if (hits.size >= 2) {
    const result: Detection = {
      kind: detected('config', 'junos.set', first, lines),
      vendor: detected('juniper', 'junos.set', first, lines),
      os: detected('junos', 'junos.set', first, lines),
      syntax: 'set',
    };
    const version = findLine(lines, /^set version "?([\w.-]+)"?\s*$/, 0, limit);
    if (version)
      result.version = detected(version.match[1]!, 'junos.version', version.index, lines);
    const host = findLine(lines, /^set system host-name (\S+)\s*$/, 0, limit);
    if (host)
      result.hostname = detected(unquote(host.match[1]!), 'junos.hostname', host.index, lines);
    return result;
  }
  return detectBraces(lines);
}

/** The hierarchy with braces: "system {", "host-name X;", "interfaces {". */
function detectBraces(lines: string[]): Detection | null {
  const system = findLine(lines, /^system \{\s*$/, 0, 3000);
  if (!system) return null;
  const host = findLine(lines, /^\s+host-name (\S+?);\s*$/, system.index, system.index + 40);
  const top = findLine(lines, /^(?:interfaces|security|routing-options|protocols) \{\s*$/, 0, 5000);
  if (!host || !top) return null;
  const result: Detection = {
    kind: detected('config', 'junos.braces', system.index, lines),
    vendor: detected('juniper', 'junos.braces', system.index, lines),
    os: detected('junos', 'junos.braces', system.index, lines),
    syntax: 'set',
  };
  const version = findLine(lines, /^version "?([\w.-]+?)"?;\s*$/, 0, 40);
  if (version) result.version = detected(version.match[1]!, 'junos.version', version.index, lines);
  result.hostname = detected(unquote(host.match[1]!), 'junos.hostname', host.index, lines);
  return result;
}
