// HPE Aruba Networking switches (#64): AOS-CX, ArubaOS-Switch (formerly ProCurve) and Comware.
// They are recognised, so that they are not taken for Cisco, but not read yet: the readers are
// in the roadmap (phase 5). Their configurations look like those of Cisco ("interface",
// "hostname", "!"), so these detectors run before the Cisco ones.

import type { Detection } from './types';
import { detected, findLine, findLines, firstNonEmpty } from './util';

/**
 * AOS-CX: "!Version AOS-CX ML.10.16.1040" (older releases "!Version ArubaOS-CX ..."), after
 * "Current configuration:". The members of a VSF stack are "vsf member 1" with "type jl727b".
 */
export function detectAosCx(lines: string[]): Detection | null {
  const version = findLine(lines, /^!Version (?:AOS-CX|ArubaOS-CX) (\S+)/, 0, 200);
  if (!version) return null;
  const rule = 'aoscx.version';
  const result: Detection = {
    kind: detected('config', rule, version.index, lines),
    vendor: detected('hpe', rule, version.index, lines),
    os: detected('aos-cx', rule, version.index, lines),
    version: detected(version.match[1]!, rule, version.index, lines),
    syntax: 'indent',
  };
  const host = findLine(lines, /^hostname\s+(\S+)\s*$/);
  if (host) result.hostname = detected(host.match[1]!, 'aoscx.hostname', host.index, lines);
  const members = findLines(lines, /^vsf member (\d+)\s*$/);
  const type = findLine(lines, /^\s+type (j[lh]\d+\w)\s*$/i);
  if (type && members.length > 0) {
    result.model = detected(type.match[1]!.toUpperCase(), 'aoscx.vsf', type.index, lines);
  }
  if (members.length > 1) {
    result.stack = detected(members.length, 'aoscx.vsf', members[1]!.index, lines);
  }
  return result;
}

/**
 * ArubaOS-Switch: the first line is "; JL256A Configuration Editor; Created on release
 * #WC.16.10.0009"; the host name is between quotes. A stack lists "member 2 type "JL256A"".
 */
export function detectArubaOsSwitch(lines: string[]): Detection | null {
  const first = firstNonEmpty(lines);
  if (first === -1) return null;
  const header = /^;\s*(\S+)\s+Configuration Editor;\s*Created on release #(\S+)/.exec(
    lines[first]!,
  );
  if (!header) return null;
  const rule = 'arubaos.header';
  const result: Detection = {
    kind: detected('config', rule, first, lines),
    vendor: detected('hpe', rule, first, lines),
    os: detected('arubaos-switch', rule, first, lines),
    version: detected(header[2]!, rule, first, lines),
    model: detected(header[1]!.toUpperCase(), rule, first, lines),
    syntax: 'indent',
  };
  const host = findLine(lines, /^hostname\s+(?:"([^"]+)"|(\S+))\s*$/);
  if (host) {
    const name = (host.match[1] ?? host.match[2]!).trim();
    result.hostname = detected(name, 'arubaos.hostname', host.index, lines);
  }
  const members = findLines(lines, /^\s+member (\d+) type /);
  if (members.length > 1) {
    result.stack = detected(members.length, 'arubaos.stacking', members[1]!.index, lines);
  }
  return result;
}

/**
 * Comware (HPE 1950, 5130, 5140...): blocks separated by "#", " version 7.1.070, Release
 * 3208P02" near the top, " sysname SW-01", "return" at the end. IRF members are
 * " irf member 2 priority 1".
 */
export function detectComware(lines: string[]): Detection | null {
  const version = findLine(
    lines,
    /^\s*version (\d+\.\d+\.\d+),\s*(?:Release|ESS|Feature|Alpha)\s+(\S+)/,
    0,
    60,
  );
  const sysname = findLine(lines, /^\s*sysname\s+(\S+)\s*$/, 0, 5000);
  if (!version && !sysname) return null;
  if (!findLine(lines, /^#\s*$/, 0, 200)) return null;
  const anchor = version ?? sysname!;
  const rule = version ? 'comware.version' : 'comware.sysname';
  const result: Detection = {
    kind: detected('config', rule, anchor.index, lines),
    vendor: detected('hpe', rule, anchor.index, lines),
    os: detected('comware', rule, anchor.index, lines),
    syntax: 'indent',
  };
  if (version) {
    result.version = detected(version.match[1]!, 'comware.version', version.index, lines);
    result.build = detected(version.match[2]!, 'comware.version', version.index, lines);
  }
  if (sysname) {
    result.hostname = detected(sysname.match[1]!, 'comware.sysname', sysname.index, lines);
  }
  const members = findLines(lines, /^\s*irf member (\d+) priority \d+/);
  if (members.length > 1) {
    result.stack = detected(members.length, 'comware.irf', members[1]!.index, lines);
  }
  return result;
}
