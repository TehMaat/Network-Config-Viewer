// FortiManager (#112): the log of a reading of an ADOM with the JSON-RPC API. Every request comes
// after a prompt, "FMG-HQ (root) # get /pm/pkg/adom/root", and its answer follows as it arrived.

import type { Prompt } from './show';
import type { Detection, OsId } from './types';
import { detected, findLine } from './util';

const CALL = /^get \/(?:sys\/status|dvmdb\/|pm\/)/;

export function detectFortimanager(lines: string[], prompts: Prompt[]): Detection | null {
  const calls = prompts.filter((p) => p.vendor === 'fortinet' && CALL.test(p.command));
  const first = calls[0];
  if (!first) return null;
  const name =
    first.context && first.context !== 'root'
      ? // Each ADOM is a configuration of its own.
        `${first.hostname}_${first.context}`
      : first.hostname;
  const result: Detection = {
    kind: detected('config', 'fortimanager.call', first.index, lines),
    vendor: detected('fortinet', 'fortimanager.call', first.index, lines),
    os: detected<OsId>('fortimanager', 'fortimanager.call', first.index, lines),
    hostname: detected(name, 'show.prompt', first.index, lines),
    syntax: 'show',
  };
  const status = calls.findIndex((p) => p.command === 'get /sys/status');
  if (status >= 0) {
    const from = calls[status]!.index + 1;
    const to = calls[status + 1]?.index ?? lines.length;
    // "Version": "v7.4.5-build2553 240919 (GA)"
    const version = findLine(lines, /"Version"\s*:\s*"v?(\d+\.\d+\.\d+)(?:-build(\d+))?/, from, to);
    if (version) {
      const { match, index } = version;
      result.version = detected(match[1]!, 'fortimanager.status', index, lines);
      if (match[2]) result.build = detected(match[2], 'fortimanager.status', index, lines);
    }
    const model = findLine(lines, /"Platform Type"\s*:\s*"([^"]+)"/, from, to);
    if (model) result.model = detected(model.match[1]!, 'fortimanager.status', model.index, lines);
  }
  return result;
}
