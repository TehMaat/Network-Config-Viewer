// A site of Aruba Central (#120): the JSON the app makes from the answers about its access points
// (input/central-api.ts). It goes by the name of the site, as nothing else holds them together.

import { centralApiOutputs, isCentralApi } from '../show/centralapi';
import type { Detection } from './types';
import { detected, findLine } from './util';

export function detectCentral(lines: string[]): Detection | null {
  if (!isCentralApi(lines)) return null;
  const result: Detection = {
    kind: detected('config', 'central.api', 1, lines),
    vendor: detected('hpe', 'central.api', 1, lines),
    os: detected('aruba-central', 'central.api', 1, lines),
    commands: centralApiOutputs(lines).map(({ command, line }) => ({
      command,
      line,
      inferred: true,
    })),
    syntax: 'plain',
  };
  // With its spaces in the answers, without them in the prompt.
  const name =
    findLine(lines, /^ {8}"siteName": "((?:[^"\\]|\\.)+)"/) ??
    findLine(lines, /^ {4}"name": "((?:[^"\\]|\\.)+)"/, 2, 4);
  if (name) {
    const text = JSON.parse(`"${name.match[1]!}"`) as string;
    result.hostname = detected(text, 'central.api', name.index, lines);
  }
  return result;
}
