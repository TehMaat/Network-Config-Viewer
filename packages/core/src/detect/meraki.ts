// Cisco Meraki (#118): the JSON the app makes from the answers of the Dashboard API about a network
// (input/meraki-api.ts). The device is its firewall, or the whole network when it has none.

import { isMerakiApi, merakiApiOutputs } from '../show/merakiapi';
import type { Detection } from './types';
import { detected, findLine } from './util';

/** The fields of a document of a collection, as the app writes them. */
const FIELD = /^ {8}"(\w+)": "((?:[^"\\]|\\.)*)",?$/;

export function detectMeraki(lines: string[]): Detection | null {
  if (!isMerakiApi(lines)) return null;
  const result: Detection = {
    kind: detected('config', 'meraki.api', 1, lines),
    vendor: detected('cisco', 'meraki.api', 1, lines),
    os: detected('meraki', 'meraki.api', 1, lines),
    commands: merakiApiOutputs(lines).map(({ command, line }) => ({
      command,
      line,
      inferred: true,
    })),
    syntax: 'plain',
  };
  const text = (json: string) => JSON.parse(`"${json}"`) as string;
  const name = findLine(lines, /^ {4}"name": "((?:[^"\\]|\\.)+)"/, 2, 4);
  if (name) result.hostname = detected(text(name.match[1]!), 'meraki.api', name.index, lines);
  // With a warm spare there are two: the first is the primary one.
  const spare = findLine(lines, /^ {8}"primarySerial": "([\w-]+)",?$/)?.match[1];
  const own = spare && findLine(lines, new RegExp(`^ {8}"serial": "${spare}",?$`));
  const appliance = own || findLine(lines, /^ {8}"productType": "appliance",?$/);
  if (appliance) {
    const start = lines.lastIndexOf('      {', appliance.index);
    for (let i = start + 1; i < lines.length && !/^ {6}\},?$/.test(lines[i]!); i++) {
      const m = FIELD.exec(lines[i]!);
      if (!m?.[2]) continue;
      const value = text(m[2]);
      if (m[1] === 'name') result.hostname = detected(value, 'meraki.appliance', i, lines);
      if (m[1] === 'model') result.model = detected(value, 'meraki.appliance', i, lines);
      if (m[1] === 'firmware')
        result.version = detected(merakiVersion(value), 'meraki.appliance', i, lines);
    }
  }
  return result;
}

/** "18.211.2" of "wired-18-1-07" or "MX 18.211.2": the numbers alone. */
export const merakiVersion = (firmware: string): string =>
  /\d+(?:[-.]\d+)*/.exec(firmware)?.[0].replaceAll('-', '.') ?? firmware;
