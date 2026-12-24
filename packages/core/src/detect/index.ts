import { detectCheckpointJson, detectGaia } from './checkpoint';
import { detectAsa, detectCiscoSb, detectCiscoSyntax, detectIos, detectNxos } from './cisco';
import { detectEdgeos } from './edgeos';
import { detectEdgeswitch } from './edgeswitch';
import { detectFortiosHeader, detectFortiosSyntax } from './fortios';
import { detectFortimanager } from './fortimanager';
import { detectArubaInstant, detectArubaOsSwitch, detectAosCx, detectComware } from './hpe';
import { detectJunos } from './junos';
import { detectPfsense } from './pfsense';
import { detectSophos } from './sophos';
import { detectJetstream } from './tplink';
import { detectCentral } from './central';
import { detectMeraki } from './meraki';
import { detectOmada } from './omada';
import { detectUdapi, detectUnifi } from './unifi';
import {
  detectShowSignature,
  detectShowWithPrompts,
  findPrompts,
  isBarePrompt,
  isConfigDump,
  isFullConfigDump,
  versionOfPrompts,
  type Prompt,
} from './show';
import { syntaxFor, type Detection } from './types';
import { detected, maskLines } from './util';

export * from './date';
export { edgeswitchModel } from './edgeswitch';
export { tplinkModel } from './tplink';
export * from './types';
export { maskLines } from './util';

const CONFIG_DETECTORS = [
  // Before the JSON of Check Point: the JSON made from a UniFi backup.
  detectUnifi,
  detectOmada,
  detectMeraki,
  detectCentral,
  detectFortiosHeader,
  detectCiscoSb,
  detectAsa,
  detectGaia,
  detectSophos,
  detectPfsense,
  // Before Junos: both write "set" commands, and some of them are the same.
  detectEdgeos,
  detectJunos,
  // Before the Cisco ones: HPE Aruba switches write "interface", "hostname" and "!" too (#64).
  detectAosCx,
  detectArubaOsSwitch,
  detectComware,
  detectArubaInstant,
  detectJetstream,
  detectEdgeswitch,
  detectNxos,
  detectIos,
  detectFortiosSyntax,
  detectCiscoSyntax,
  detectCheckpointJson,
];

/**
 * Recognises what a text file contains: a configuration, the output of show commands or
 * something unknown, with vendor, operating system, version, model and host name when present.
 * Every value carries the rule and the line it comes from.
 */
export function detect(lines: string[]): Detection {
  const prompts = findPrompts(lines);

  if (prompts.length > 0 && prompts.every(isConfigDump)) {
    // The log of a Check Point gateway is its configuration, between two prompts (#110).
    const gaia = prompts[0]!.vendor === 'checkpoint' ? detectSession(lines, prompts) : null;
    if (gaia) return gaia;
    // "show running-config" or FortiOS "show": the output is a configuration.
    const config = detectConfig(lines);
    const first = prompts[0]!;
    if (config) {
      config.hostname ??= detected(first.hostname, 'show.prompt', first.index, lines);
      return config;
    }
    const vendor = detected(first.vendor, 'show.prompt', first.index, lines);
    return {
      kind: detected('config', 'show.prompt', first.index, lines),
      vendor,
      hostname: detected(first.hostname, 'show.prompt', first.index, lines),
      syntax: syntaxFor('config', undefined, first.vendor),
    };
  }
  if (prompts.length > 0)
    return (
      detectFortimanager(lines, prompts) ??
      detectSession(lines, prompts) ??
      detectShowWithPrompts(lines, prompts)
    );

  return (
    detectConfig(lines) ??
    detectUdapi(lines) ??
    detectShowSignature(lines) ?? {
      kind: { value: 'unknown', evidence: { rule: 'none' } },
      syntax: 'plain',
    }
  );
}

function detectConfig(lines: string[]): Detection | null {
  for (const detector of CONFIG_DETECTORS) {
    const result = detector(lines);
    if (result) return result;
  }
  return null;
}

/**
 * A session log with the whole configuration and other commands (#66): a configuration read
 * on the lines of its output, whose other commands are its shows. With more than one, the
 * last configuration counts. Null when the log has no whole configuration.
 */
function detectSession(lines: string[], prompts: Prompt[]): Detection | null {
  const dump = prompts.filter(isFullConfigDump).at(-1);
  if (!dump) return null;
  const next = prompts.find((p) => p.index > dump.index);
  let last = (next?.index ?? lines.length) - 1;
  while (last > dump.index && (lines[last]!.trim() === '' || isBarePrompt(lines[last]!))) last--;
  if (last <= dump.index) return null;
  const range: [number, number] = [dump.index + 2, last + 1];
  const masked = maskLines(lines, range);
  const version = versionOfPrompts(lines, prompts);
  const config = detectConfig(masked);
  const result: Detection = config ?? {
    kind: detected('config', 'show.prompt', dump.index, lines),
    vendor: version.vendor ?? detected(dump.vendor, 'show.prompt', dump.index, lines),
    ...(version.os ? { os: version.os } : {}),
    syntax: syntaxFor('config', version.os?.value, version.vendor?.value ?? dump.vendor),
  };
  // What the configuration does not say, the version commands may: model, serial, stack.
  for (const key of ['version', 'build', 'model', 'stack'] as const) {
    if (!result[key] && version[key]) Object.assign(result, { [key]: version[key] });
  }
  result.hostname ??= version.hostname ?? detected(dump.hostname, 'show.prompt', dump.index, lines);
  result.configLines = range;
  result.commands = prompts
    .filter((p) => !isConfigDump(p))
    .map((p) => ({ command: p.command, line: p.index + 1, inferred: false }));
  return result;
}
