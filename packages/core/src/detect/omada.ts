// TP-Link Omada (#116): the JSON the app makes from the answers of the Open API of a controller
// (input/omada-api.ts). The device is the gateway, or the whole site when it has none.

import { isOmadaApi, omadaApiOutputs } from '../show/omadaapi';
import type { Detection } from './types';
import { detected, findLine } from './util';

/** The fields of a document of a collection, as the app writes them. */
const FIELD = /^ {8}"(\w+)": "((?:[^"\\]|\\.)*)",?$/;

export function detectOmada(lines: string[]): Detection | null {
  if (!isOmadaApi(lines)) return null;
  const result: Detection = {
    kind: detected('config', 'omada.api', 1, lines),
    vendor: detected('tplink', 'omada.api', 1, lines),
    os: detected('omada', 'omada.api', 1, lines),
    commands: omadaApiOutputs(lines).map(({ command, line }) => ({
      command,
      line,
      inferred: true,
    })),
    syntax: 'plain',
  };
  const text = (json: string) => JSON.parse(`"${json}"`) as string;
  const name = findLine(lines, /^ {4}"name": "((?:[^"\\]|\\.)+)"/, 2, 4);
  if (name) result.hostname = detected(text(name.match[1]!), 'omada.api', name.index, lines);
  const gateway = findLine(lines, /^ {8}"type": "gateway",?$/);
  if (gateway) {
    const { index } = gateway;
    const start = lines.lastIndexOf('      {', index);
    for (let i = start + 1; i < lines.length && !/^ {6}\},?$/.test(lines[i]!); i++) {
      const m = FIELD.exec(lines[i]!);
      if (!m?.[2]) continue;
      const value = text(m[2]);
      if (m[1] === 'name') result.hostname = detected(value, 'omada.gateway', i, lines);
      if (m[1] === 'modelName') result.model = detected(value, 'omada.gateway', i, lines);
      if (m[1] === 'version') result.version = detected(value, 'omada.gateway', i, lines);
    }
  }
  return result;
}
