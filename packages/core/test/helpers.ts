import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  accessPointNames,
  analyzeText,
  assignPolicyParts,
  assignShows,
  buildModel,
  combineCheckpoint,
  readCheckpointPart,
  readUnifiBackup,
  isCentralApi,
  isMerakiApi,
  isOmadaApi,
  renderCentralApi,
  renderMerakiApi,
  renderOmadaApi,
  renderUnifiApi,
  renderUnifiBackup,
  type CheckpointPart,
  managedSwitchId,
  mergeStates,
  modelHints,
  readShowFile,
  splitLines,
  withManagedCandidates,
  type CorrelationInput,
  type DeviceModel,
  type DeviceState,
} from '../src';

export const SAMPLES_DIR = fileURLToPath(new URL('../../../samples', import.meta.url));

/** Relative paths (with "/") of every sample configuration or command output. */
export function sampleFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      // The exported example client is an archive of the app, and its map is a file of the
      // app too, like its racks and the choices of its conversions: not samples to read.
      else if (
        name !== 'README.md' &&
        !/^(expected|mappa|rack|migrazione).*\.json$/.test(name) &&
        !name.endsWith('.zip') &&
        // The sources of the UniFi backups: the samples are the .unf files made from them.
        !full.includes(`${sep}unifi-sorgenti${sep}`) &&
        // The files of the sockets are read by their own import (#94).
        !full.includes(`${sep}prese${sep}`)
      ) {
        out.push(relative(SAMPLES_DIR, full).split(sep).join('/'));
      }
    }
  };
  walk(SAMPLES_DIR);
  return out.sort();
}

export function readSample(rel: string): Uint8Array {
  return new Uint8Array(readFileSync(join(SAMPLES_DIR, rel)));
}

/** The text of a sample as the app shows it: a UniFi backup becomes its JSON (#61). */
export function readSampleText(rel: string): string {
  if (rel.endsWith('.unf')) return renderUnifiBackup(readUnifiBackup(readSample(rel)));
  const text = readFileSync(join(SAMPLES_DIR, rel), 'utf8');
  if (rel.startsWith('omada/')) return renderOmadaApi(text)!;
  if (rel.startsWith('aruba-central/')) return renderCentralApi(text)!;
  if (rel.startsWith('meraki/')) return renderMerakiApi(text)!;
  return rel.startsWith('unifi-api/') ? renderUnifiApi(text)! : text;
}

export interface Expected {
  kind: string;
  vendor?: string;
  os?: string;
  version?: string;
  build?: string;
  model?: string;
  hostname?: string;
  stack?: number;
  vdoms?: string[];
  commands?: string[];
}

export function expectedDetections(): Record<string, Expected> {
  return JSON.parse(readFileSync(join(SAMPLES_DIR, 'expected.json'), 'utf8')) as Record<
    string,
    Expected
  >;
}

const encoder = new TextEncoder();
export const bytes = (text: string): Uint8Array => encoder.encode(text);

export interface TarInput {
  name: string;
  data: Uint8Array | string;
  type?: string;
}

/** Minimal ustar writer for the tests. */
export function makeTar(entries: TarInput[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const entry of entries) {
    const data = typeof entry.data === 'string' ? bytes(entry.data) : entry.data;
    const header = new Uint8Array(512);
    const put = (offset: number, value: string) => header.set(bytes(value), offset);
    put(0, entry.name.slice(0, 100));
    put(100, '0000644\0');
    put(108, '0000000\0');
    put(116, '0000000\0');
    put(124, data.length.toString(8).padStart(11, '0') + '\0');
    put(136, '00000000000\0');
    put(148, '        ');
    put(156, entry.type ?? '0');
    put(257, 'ustar\0');
    put(263, '00');
    let sum = 0;
    for (const b of header) sum += b;
    put(148, sum.toString(8).padStart(6, '0') + '\0 ');
    blocks.push(header);
    const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
    padded.set(data);
    blocks.push(padded);
  }
  blocks.push(new Uint8Array(1024));
  const total = blocks.reduce((n, b) => n + b.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const b of blocks) {
    out.set(b, offset);
    offset += b.length;
  }
  return out;
}

/** A pax extended header record: "<length> path=<value>\n". */
export function paxPathRecord(path: string): string {
  const body = ` path=${path}\n`;
  let length = body.length + 1;
  while (String(length).length + body.length !== length) length++;
  return `${length}${body}`;
}

/** The client of the samples, as the app gives it: current configurations with their shows. */
export function sampleClient(): CorrelationInput[] {
  const configs: { id: string; hostname: string; input: Omit<CorrelationInput, 'state'> }[] = [];
  const shows: {
    id: string;
    hostname?: string;
    serials: string[];
    fileName: string;
    state: DeviceState;
  }[] = [];
  const policy: CheckpointPart[] = [];
  for (const rel of sampleFiles()) {
    // Other readings of devices that are already there.
    if (/^(versioni|unifi-api)\//.test(rel)) continue;
    const text = readSampleText(rel);
    const analysis = analyzeText(text);
    const lines = splitLines(text);
    if (analysis.detection.kind.value === 'config') {
      const hints = modelHints(analysis.detection);
      const model = buildModel(lines, analysis.tree, hints);
      if (model?.hostname) {
        configs.push({
          id: rel,
          hostname: model.hostname,
          input: { hostname: model.hostname, file: rel, model },
        });
      }
    }
    // A session log with the configuration is also a file of shows (#66), and so are the answers
    // of the API of a controller (#116, #118).
    if (
      analysis.detection.kind.value === 'show' ||
      analysis.detection.configLines ||
      isOmadaApi(lines) ||
      isMerakiApi(lines) ||
      isCentralApi(lines)
    ) {
      const show = readShowFile(lines);
      shows.push({
        id: rel,
        ...(show.hostname ? { hostname: show.hostname } : {}),
        serials: show.state.serials,
        fileName: rel.split('/').at(-1)!,
        state: show.state,
      });
    } else if (analysis.detection.kind.value === 'policy') {
      policy.push(readCheckpointPart({ file: rel, name: rel.split('/').at(-1)!, text }));
    }
  }
  // Check Point: the policy files go with their gateway (#49).
  const given = assignPolicyParts(configs, policy);
  for (const c of configs) {
    const files = given.get(c.id);
    if (files)
      c.input.model = combineCheckpoint(
        c.input.model,
        policy.filter((p) => files.includes(p.file)),
      );
  }
  // The shows of a managed FortiSwitch without a configuration of its own go with its
  // FortiGate (#41).
  const assigned = assignShows(
    withManagedCandidates(
      configs.map((c) => ({
        id: c.id,
        hostname: c.hostname,
        ...(c.input.model.managedSwitches
          ? { managedSwitches: c.input.model.managedSwitches }
          : {}),
        aliases: accessPointNames(c.input.model),
      })),
    ),
    shows,
  );
  const stateOf = (id: string) => {
    const parts = shows
      .filter((s) => assigned.get(s.id)?.device === id)
      .map((s) => ({ file: s.id, state: s.state }));
    return parts.length > 0 ? mergeStates(parts) : null;
  };
  return configs.map((c) => {
    const switchStates: Record<string, DeviceState> = {};
    for (const sw of c.input.model.managedSwitches ?? []) {
      const state = stateOf(managedSwitchId(c.id, sw.serial));
      if (state) switchStates[sw.serial] = state;
    }
    return {
      ...c.input,
      state: stateOf(c.id),
      ...(Object.keys(switchStates).length > 0 ? { switchStates } : {}),
    };
  });
}

/** The model of a sample configuration, read as the app reads it. */
export function sampleModel(rel: string): DeviceModel {
  const text = readSampleText(rel);
  const analysis = analyzeText(text);
  return buildModel(splitLines(text), analysis.tree, modelHints(analysis.detection))!;
}

/**
 * Lines as a terminal of the given width cuts them in a copied session (#50): every piece but
 * the last is as wide as the terminal, without the spaces at its end.
 */
export function cutAtWidth(lines: readonly string[], width: number): string[] {
  const out: string[] = [];
  for (const line of lines) {
    let rest = line;
    while (rest.length > width) {
      out.push(rest.slice(0, width).replace(/ +$/, ''));
      rest = rest.slice(width);
    }
    out.push(rest);
  }
  return out;
}

/** Width of {@link WRAPPED_FORTIOS}. */
export const WRAP_WIDTH = 100;

const MEMBERS = Array.from({ length: 30 }, (_, i) => `srv-${String(i + 1).padStart(2, '0')}`);
const BUFFER_HEAD = '    set buffer "<table width=\\"100%\\" class=\\"list\\"';

/**
 * A FortiOS configuration copied from a terminal 100 columns wide: a replacement message cut
 * between a backslash and the quote it escapes, a group whose members go on in two more lines
 * (the first cut falls on a space, the second between a quote and a name), a long comment.
 */
export const WRAPPED_FORTIOS: string[] = cutAtWidth(
  [
    'fgt-a # show full-configuration',
    '#config-version=FG100F-7.4.4-FW-build2662-240514:opmode=0:vdom=0:user=admin',
    'config system global',
    '    set hostname "fgt-a"',
    'end',
    'config system replacemsg sslvpn "sslvpn-limit"',
    // The backslash of \"10\" falls on the last column.
    `${BUFFER_HEAD}${' '.repeat(WRAP_WIDTH - BUFFER_HEAD.length - 13)}cellpadding=\\"10\\"><tr><td>Already logged in</td></tr></table>"`,
    '    set header http',
    '    set format html',
    'end',
    'config firewall address',
    ...MEMBERS.flatMap((m, i) => [
      `    edit "${m}"`,
      ...(i === 0 ? [`        set comment "${'Server di prova '.repeat(8).trim()}"`] : []),
      `        set subnet 192.0.2.${i + 1} 255.255.255.255`,
      '    next',
    ]),
    'end',
    'config firewall addrgrp',
    '    edit "g-servers"',
    `        set member ${MEMBERS.map((m) => `"${m}"`).join(' ')}`,
    '    next',
    'end',
    'config vpn ipsec phase1-interface',
    '    edit "to-hub"',
    '        set interface "wan1"',
    '        set remote-gw 198.51.100.1',
    '    next',
    'end',
  ],
  WRAP_WIDTH,
);
