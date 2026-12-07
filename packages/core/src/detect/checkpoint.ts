// Check Point (#49): the configuration of a Gaia gateway ("show configuration" of clish) and
// the JSON files of the policy written by the Management API (ShowPolicyPackage, mgmt_cli).

import type { Detection } from './types';
import { detected, findLine, unquote } from './util';

/** Gaia "show configuration": "# Configuration of <host>" header, or clish "set" commands. */
export function detectGaia(lines: string[]): Detection | null {
  const header = findLine(lines, /^#\s*Configuration of\s+(\S+)/, 0, 15);
  const language = findLine(lines, /^#\s*Language version:/, 0, 15);
  const commands = header
    ? null
    : findLine(
        lines,
        /^set interface \S+ (?:ipv4-address \S+ mask-length|state (?:on|off))/,
        0,
        500,
      );
  const gaiaOnly = header
    ? null
    : findLine(
        lines,
        /^(?:set static-route \S+ nexthop|add bonding group|set expert-password-hash)/,
        0,
        2000,
      );
  if (!(header && language) && !(commands && gaiaOnly)) return null;
  const rule = header && language ? 'gaia.header' : 'gaia.syntax';
  const anchor = header && language ? language.index : commands!.index;
  const result: Detection = {
    kind: detected('config', rule, anchor, lines),
    vendor: detected('checkpoint', rule, anchor, lines),
    os: detected('gaia', rule, anchor, lines),
    syntax: 'indent',
  };
  const host = findLine(lines, /^set hostname\s+(\S+)\s*$/);
  if (host) result.hostname = detected(unquote(host.match[1]!), 'gaia.hostname', host.index, lines);
  else if (header) result.hostname = detected(header.match[1]!, 'gaia.header', header.index, lines);
  return result;
}

/** Types of the Management API that say a JSON file is a part of a Check Point policy. */
const CHECKPOINT_TYPES =
  /"type"\s*:\s*"(?:access-rule|access-section|access-layer|nat-rule|nat-section|threat-rule|https-rule|place-holder|host|network|address-range|group|service-tcp|service-udp|service-group|simple-gateway|simple-cluster|CpmiGatewayCluster|CpmiClusterMember|CpmiAnyObject|RulebaseAction|vpn-community-star|vpn-community-meshed)"/;

/**
 * A JSON file of the Management API: an array of objects or rules (ShowPolicyPackage) or a
 * reply of mgmt_cli ("rulebase", "objects"), with the "uid" and "type" of Check Point.
 */
export function detectCheckpointJson(lines: string[]): Detection | null {
  const first = lines.findIndex((l) => l.trim() !== '');
  if (first < 0) return null;
  if (!/^\s*[[{]/.test(lines[first]!)) return null;
  // Only the beginning: a policy can be one line of many megabytes.
  let head = '';
  for (let i = first; i < lines.length && head.length < 20000; i++)
    head += lines[i]!.slice(0, 20000);
  const index = /"(?:policyPackages|policy-packages|packageName)"\s*:/.test(head);
  if (!index && !(/"uid"\s*:\s*"/.test(head) && CHECKPOINT_TYPES.test(head))) return null;
  return {
    kind: detected('policy', 'checkpoint.json', first, lines),
    vendor: detected('checkpoint', 'checkpoint.json', first, lines),
    syntax: 'plain',
  };
}
