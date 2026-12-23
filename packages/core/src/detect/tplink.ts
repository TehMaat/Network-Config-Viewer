// TP-Link JetStream and Omada managed switches (#89): T1500, T1600G, T2600G, T3700G, and the same
// switches with their newer names, TL-SG3428X, SG2218P, TL-SX3016F. The commands look like those
// of Cisco IOS, so this detector runs before the Cisco ones.

import type { Detection } from './types';
import { detected, findLine, findLines, unquote } from './util';

/** The names of the managed switches: "T2600G-28TS", "TL-SG3428X", "SG2218P", "TL-SL2428P". */
const MODEL = String.raw`(?:TL-)?S[GXL][2-6]\d{3}[\w-]*|T[1-3]\d{3}[A-Z]?(?:-\w+)*`;

/** "T3700G-52TQRev1", "TL-SG3428X 2.0": the model without the revision of the hardware. */
export function tplinkModel(text: string): string {
  return text
    .trim()
    .split(/\s/)[0]!
    .replace(/(?:Rev\s*\d.*|\(UN\).*)$/i, '')
    .toUpperCase();
}

/**
 * The first line of the running configuration is "!" with the model, "!T2600G-28TS", then come
 * blocks separated by "#". Without that line, a VLAN on a port says it: "switchport general
 * allowed vlan 10 tagged", that no other system writes so, or the name of a port, with its space
 * and its small letter: "interface gigabitEthernet 1/0/1".
 */
export function detectJetstream(lines: string[]): Detection | null {
  const header = findLine(lines, new RegExp(String.raw`^!\s?(${MODEL})(?:\s.*)?$`), 0, 40);
  const port = String.raw`interface (?:ten-|two-|twentyfive-)?gigabitEthernet \d+\/0\/\d+`;
  const syntax =
    header ??
    (findLine(lines, /^#\s*$/)
      ? (findLine(
          lines,
          /^\s+(?:no )?switchport general allowed vlan [\d,-]+ (?:tagged|untagged)\s*$/,
        ) ?? findLine(lines, new RegExp(String.raw`^${port}\s*$`)))
      : null);
  if (!syntax) return null;
  const rule = header ? 'tplink.header' : 'tplink.syntax';
  const result: Detection = {
    kind: detected('config', rule, syntax.index, lines),
    vendor: detected('tplink', rule, syntax.index, lines),
    os: detected('jetstream', rule, syntax.index, lines),
    syntax: 'indent',
  };
  const provision = findLines(lines, /^switch (\d+) provision (\S+)/);
  if (header)
    result.model = detected(tplinkModel(header.match[1]!), 'tplink.header', header.index, lines);
  else if (provision[0])
    result.model = detected(
      tplinkModel(provision[0].match[2]!),
      'cisco.provision',
      provision[0].index,
      lines,
    );
  const host = findLine(lines, /^hostname\s+(\S.*?)\s*$/);
  if (host)
    result.hostname = detected(unquote(host.match[1]!), 'tplink.hostname', host.index, lines);
  if (provision.length > 1)
    result.stack = detected(provision.length, 'cisco.provision', provision[1]!.index, lines);
  return result;
}
