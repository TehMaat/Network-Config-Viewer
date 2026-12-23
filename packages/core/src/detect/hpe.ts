// HPE Aruba Networking switches (#64): AOS-CX, ArubaOS-Switch (formerly ProCurve) and Comware;
// and the clusters of Aruba access points, Aruba Instant (#85).
// They are recognised so that they are not taken for Cisco. Their configurations look like those of Cisco ("interface",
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
  const type = findLine(lines, /^\s+type ([jrs]\w{5})\s*$/i);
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
  let first = firstNonEmpty(lines);
  // "show running-config" writes a title before it.
  if (/^\s*Running configuration:\s*$/.test(lines[first] ?? ''))
    first = lines.findIndex((l, i) => i > first && l.trim() !== '');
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
    syntax: 'indent',
  };
  const host = findLine(lines, /^hostname\s+(?:"([^"]+)"|(\S+))\s*$/);
  if (host) {
    const name = (host.match[1] ?? host.match[2]!).trim();
    result.hostname = detected(name, 'arubaos.hostname', host.index, lines);
  }
  // A stack writes its family there, "hpStack_WC": the model is the one of the first member.
  const members = findLines(lines, /^\s+member (\d+)(?:\s+type\s.*)?$/);
  const type = findLine(lines, /^\s+(?:member \d+ )?type "?(\w+)"?(?:\s|$)/);
  if (!/^hpstack/i.test(header[1]!))
    result.model = detected(header[1]!.toUpperCase(), rule, first, lines);
  else if (type && members.length > 0)
    result.model = detected(type.match[1]!.toUpperCase(), 'arubaos.stacking', type.index, lines);
  // "oobm" lists the members of the stack again.
  const count = new Set(members.map((m) => m.match[1])).size;
  if (count > 1) result.stack = detected(count, 'arubaos.stacking', members[1]!.index, lines);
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
    /^\s*version (\d+(?:\.\d+)+),\s*(?:Release|ESS|Feature|Alpha)\s+(\S+)/,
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

/**
 * Aruba Instant (#85): one configuration for the whole cluster, "version 8.10.0.0-8.10.0" at the
 * top, then "virtual-controller-country IT", "name cluster-01" and the "allowed-ap" lines with
 * the MAC addresses of the access points. The mobility controllers have "wlan ssid-profile" too,
 * together with "wlan virtual-ap": they are another system.
 */
export function detectArubaInstant(lines: string[]): Detection | null {
  const controller = findLine(lines, /^virtual-controller-(?:country|key|ip|vlan)\s+\S/, 0, 400);
  const syntax =
    controller ??
    findLine(lines, /^allowed-ap\s+[0-9a-f]{2}(?::[0-9a-f]{2}){5}\s*$/i, 0, 2000) ??
    (findLine(lines, /^wlan access-rule\s+\S/) ? findLine(lines, /^wlan ssid-profile\s+\S/) : null);
  if (!syntax || findLine(lines, /^wlan virtual-ap\s/)) return null;
  const rule = 'instant.syntax';
  const result: Detection = {
    kind: detected('config', rule, syntax.index, lines),
    vendor: detected('hpe', rule, syntax.index, lines),
    os: detected('aruba-instant', rule, syntax.index, lines),
    syntax: 'indent',
  };
  const version = findLine(lines, /^version (\d+(?:\.\d+)+(?:-\S+)?)\s*$/, 0, 60);
  if (version)
    result.version = detected(version.match[1]!, 'instant.version', version.index, lines);
  const name = findLine(lines, /^name\s+(?:"([^"]+)"|(\S+))\s*$/, 0, 400);
  if (name)
    result.hostname = detected(
      (name.match[1] ?? name.match[2]!).trim(),
      'instant.name',
      name.index,
      lines,
    );
  return result;
}
