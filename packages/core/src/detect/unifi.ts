// UniFi (#61): the JSON the app makes from a backup of the UniFi Network application
// (input/unifi.ts), or from the answers of its API (#114, input/unifi-api.ts). It starts with
// "unifiBackup" or "unifiApi", with the version of the application; the host name is the name of the
// gateway, in the "device" collection.

import { looksLikeUdapiState, udapiHostname } from '../show/udapi';
import { isUnifiApi, unifiApiOutputs } from '../show/unifiapi';
import type { Detection } from './types';
import { detected, findLine } from './util';

/** The fields of a document of a collection, as the app writes them. */
const FIELD = /^ {8}"(\w+)": "((?:[^"\\]|\\.)*)",?$/;

export function detectUnifi(lines: string[]): Detection | null {
  const api = isUnifiApi(lines);
  if (!api && (lines[0] !== '{' || !/^ {2}"unifiBackup": \{$/.test(lines[1] ?? ''))) return null;
  const rule = api ? 'unifi.api' : 'unifi.backup';
  const result: Detection = {
    kind: detected('config', rule, 1, lines),
    vendor: detected('ubiquiti', rule, 1, lines),
    os: detected('unifi', rule, 1, lines),
    syntax: 'plain',
  };
  const version = findLine(lines, /^ {4}"version": "([^"]+)"/, 2, 6);
  if (version) result.version = detected(version.match[1]!, 'unifi.version', version.index, lines);
  if (api) {
    // What the application was asked for its state; the name is there also without a gateway.
    result.commands = unifiApiOutputs(lines).map(({ command, line }) => ({
      command,
      line,
      inferred: true,
    }));
    const name = findLine(lines, /^ {4}"name": "((?:[^"\\]|\\.)+)"/, 2, 6);
    if (name)
      result.hostname = detected(
        JSON.parse(`"${name.match[1]}"`) as string,
        'unifi.api',
        name.index,
        lines,
      );
  }
  const gateway = findLine(lines, /^ {8}"type": "(?:udm|ugw|uxg)",?$/);
  if (gateway) {
    let start = gateway.index;
    while (start > 0 && lines[start] !== '      {') start--;
    for (
      let i = start + 1;
      i < lines.length && lines[i] !== '      },' && lines[i] !== '      }';
      i++
    ) {
      const m = FIELD.exec(lines[i]!);
      if (m?.[1] === 'name')
        result.hostname = detected(JSON.parse(`"${m[2]}"`) as string, 'unifi.gateway', i, lines);
    }
  }
  return result;
}

/** The state of ubios-udapi-server taken from a UniFi gateway (#61): the state of the gateway. */
export function detectUdapi(lines: string[]): Detection | null {
  if (!looksLikeUdapiState(lines)) return null;
  const result: Detection = {
    kind: detected('show', 'unifi.udapi', 0, lines),
    vendor: detected('ubiquiti', 'unifi.udapi', 0, lines),
    commands: [{ command: UDAPI_COMMAND, line: 1, inferred: true }],
    syntax: 'plain',
  };
  const host = udapiHostname(lines);
  if (host) result.hostname = detected(host.name, 'unifi.udapi-hostname', host.index, lines);
  return result;
}

/** The command that shows the state, as it is typed on the gateway. */
export const UDAPI_COMMAND = 'cat ubios-udapi-server.state';
