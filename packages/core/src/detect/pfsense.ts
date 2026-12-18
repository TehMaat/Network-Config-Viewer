// pfSense and OPNsense (#60): the config.xml of the backup (Diagnostics → Backup & Restore on
// pfSense, System → Configuration → Backups on OPNsense). The two come from the same code and
// share the file: the root element tells them apart. The version of the product is not in the
// file ("<version>" is the one of its schema): it comes from the shows.

import type { Detection, OsId } from './types';
import { detected, findLine, firstNonEmpty } from './util';

const ROOT = /^\s*(?:<\?xml[^>]*\?>\s*)?<(pfsense|opnsense)>\s*$/;
const BEGIN = /^-{4} BEGIN config\.xml -{4}\s*$/;

/** The XML of a backup, or a backup encrypted with a password. */
export function detectPfsense(lines: string[]): Detection | null {
  const first = firstNonEmpty(lines);
  if (first < 0) return null;
  if (BEGIN.test(lines[first]!)) return encrypted(lines, first);
  if (!lines[first]!.trimStart().startsWith('<')) return null;
  const root = findLine(lines, ROOT, first, first + 5);
  if (!root) return null;
  const os: OsId = root.match[1] === 'opnsense' ? 'opnsense' : 'pfsense';
  const rule = os === 'opnsense' ? 'opnsense.xml' : 'pfsense.xml';
  const result: Detection = {
    kind: detected('config', rule, root.index, lines),
    vendor: detected(os === 'opnsense' ? 'deciso' : 'netgate', rule, root.index, lines),
    os: detected(os, rule, root.index, lines),
    syntax: 'indent',
  };
  // The host name of <system>, the first one of the file.
  const system = findLine(lines, /^\s*<system>\s*$/, root.index, root.index + 400);
  const host = findLine(
    lines,
    /<hostname>\s*([^<\s][^<]*?)\s*<\/hostname>/,
    system?.index ?? root.index,
    (system?.index ?? root.index) + 400,
  );
  if (host) result.hostname = detected(host.match[1]!, 'pfsense.hostname', host.index, lines);
  return result;
}

/**
 * A backup encrypted with a password: the XML is in base64 between the two markers. OPNsense
 * writes its name and the cipher in clear text before it; pfSense writes nothing else.
 */
function encrypted(lines: string[], index: number): Detection {
  const opnsense = findLine(lines, /^Version:\s*OPNsense\b/, index + 1, index + 8);
  const os: OsId = opnsense ? 'opnsense' : 'pfsense';
  return {
    kind: detected('config', 'pfsense.encrypted', index, lines),
    vendor: detected(os === 'opnsense' ? 'deciso' : 'netgate', 'pfsense.encrypted', index, lines),
    os: detected(os, 'pfsense.encrypted', index, lines),
    encrypted: detected(true, 'pfsense.encrypted', index, lines),
    syntax: 'plain',
  };
}
