// Ubiquiti EdgeSwitch (#91): the configuration written by "show running-config", whose comments
// at the top have the model and the version. The system is FASTPATH, that other vendors use too:
// their switches write another name in the description and are not read here.

import type { Detection } from './types';
import { detected, findLine, unquote } from './util';

/**
 * The model as the shop and the library of the fronts name it: "EdgeSwitch 24-Port 500W" is the
 * ES-24-500W, "EdgeSwitch 16-Port 10G" the ES-16-XG.
 */
export function edgeswitchModel(text: string): string | undefined {
  const code = /\bES-\d+[\w-]*/i.exec(text);
  if (code) return code[0].toUpperCase();
  const m = /\bEdgeSwitch\s+(\d+)(?:[ -]?Port)?(?:\s+([\w-]+))?/i.exec(text);
  if (!m) return undefined;
  const [, ports, kind = ''] = m;
  if (/^(?:10G|XG)$/i.test(kind)) return `ES-${ports}-XG`;
  if (ports === '12') return 'ES-12F';
  return `ES-${ports}${kind ? `-${kind.toUpperCase()}` : ''}`;
}

/** "1.7.4.5075842": the version, and the number of the build after it. */
export function edgeswitchVersion(text: string): { version: string; build?: string } | undefined {
  const m = /^v?(\d+\.\d+\.\d+)(?:[.-](\S+))?$/.exec(text.trim());
  return m ? { version: m[1]!, ...(m[2] ? { build: m[2] } : {}) } : undefined;
}

export function detectEdgeswitch(lines: string[]): Detection | null {
  const header = findLine(lines, /^!\s?System Description "([^"]*\bEdgeSwitch\b[^"]*)"/i, 0, 60);
  // A file without its first lines: only Ubiquiti writes "poe opmode", and the VLANs of a port
  // written this way tell it from the other commands with the same words.
  const syntax =
    header ??
    (findLine(lines, /^\s*vlan (?:participation (?:include|exclude)|pvid)\s+\d/)
      ? findLine(lines, /^\s*poe opmode (?:auto|passive24v|shutdown)\s*$/i)
      : null);
  if (!syntax) return null;
  const rule = header ? 'edgeswitch.header' : 'edgeswitch.syntax';
  const result: Detection = {
    kind: detected('config', rule, syntax.index, lines),
    vendor: detected('ubiquiti', rule, syntax.index, lines),
    os: detected('edgeswitch', rule, syntax.index, lines),
    syntax: 'indent',
  };
  const model = header && edgeswitchModel(header.match[1]!);
  if (model) result.model = detected(model, rule, header.index, lines);
  const line = findLine(lines, /^!\s?System Software Version "([^"]+)"/, 0, 60);
  const release = line && edgeswitchVersion(line.match[1]!);
  if (release) {
    result.version = detected(release.version, 'edgeswitch.header', line.index, lines);
    if (release.build)
      result.build = detected(release.build, 'edgeswitch.header', line.index, lines);
  }
  const host =
    findLine(lines, /^hostname\s+(\S.*?)\s*$/) ??
    findLine(lines, /^snmp-server sysname\s+(\S.*?)\s*$/);
  if (host)
    result.hostname = detected(unquote(host.match[1]!), 'edgeswitch.hostname', host.index, lines);
  return result;
}
