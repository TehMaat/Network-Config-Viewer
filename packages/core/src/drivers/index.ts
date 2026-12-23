import { vendorOf, type Detection, type FileKind, type OsId } from '../detect/types';
import type { DeviceModel } from '../model/types';
import type { SyntaxTree } from '../syntax/types';
import { maskLines } from '../detect/util';
import { buildAoscxModel } from './aoscx';
import { buildArubaosModel } from './arubaos';
import { buildAsaModel } from './asa';
import { buildCiscoModel } from './cisco';
import { buildEdgeosModel } from './edgeos';
import { buildFortiosModel } from './fortios';
import { buildFortiswitchModel } from './fortiswitch';
import { buildGaiaModel } from './gaia';
import { buildJunosModel } from './junos';
import { buildNxosModel } from './nxos';
import { buildPfsenseModel } from './pfsense';
import { buildUnifiModel } from './unifi';
import { buildSophosModel } from './sophos';

export { buildAoscxModel, parseAoscxEntry } from './aoscx';
export { buildArubaosModel, expandPorts, parseArubaosEntry } from './arubaos';
export { buildAsaModel } from './asa';
export {
  assignPolicyParts,
  checkpointPorts,
  combineCheckpoint,
  groupCheckpointParts,
  readCheckpointPart,
  type CheckpointGroup,
  type CheckpointPart,
  type PolicyPartInput,
} from './checkpoint';
export { buildGaiaModel, clishWords } from './gaia';
export { buildSophosModel } from './sophos';
export { buildJunosModel } from './junos';
export { buildPfsenseModel } from './pfsense';
export { buildEdgeosModel, edgeosStatements } from './edgeos';
export { buildUnifiModel } from './unifi';
export { parseXml, XmlError, type XmlElement } from './xml';
export { JsonError, parseJson, type JsonDocument, type JsonValue } from './json';
export { buildNxosModel } from './nxos';
export { buildCiscoModel, parseAclEntry, poeCapable, type DriverInput } from './cisco';
export { DriverContext, findWord, type SymbolKind } from './context';
export { buildFortiosModel, parsePortRanges, tokenize, type Token } from './fortios';
export { buildFortiswitchModel, fortiswitchDownlinks } from './fortiswitch';
export { builtinAddresses, builtinServices } from './fortios-builtins';
export * from './defaults';

/** Operating systems that have a driver: the others are only shown as text. */
export const MODEL_OS: readonly OsId[] = [
  'fortios',
  'fortiswitchos',
  'ios',
  'ios-xe',
  'cisco-sb',
  'nx-os',
  'asa',
  'gaia',
  'sfos',
  'junos',
  'pfsense',
  'opnsense',
  'edgeos',
  'unifi',
  'aos-cx',
  'arubaos-switch',
];

export function hasDriver(os: OsId | undefined): os is OsId {
  return os !== undefined && MODEL_OS.includes(os);
}

/** What the driver needs to know about a file: recognised, or corrected by the user. */
export interface ModelHints {
  kind?: FileKind;
  os?: OsId;
  version?: string;
  model?: string;
  hostname?: string;
  /** The id of the file, for drivers that point to characters of it (Sophos). */
  file?: string;
  /** The lines of the configuration in a session log with other commands (#66). */
  configLines?: [number, number];
}

export function modelHints(detection: Detection): ModelHints {
  return {
    kind: detection.kind.value,
    ...(detection.os ? { os: detection.os.value } : {}),
    ...(detection.version ? { version: detection.version.value } : {}),
    ...(detection.model ? { model: detection.model.value } : {}),
    ...(detection.hostname ? { hostname: detection.hostname.value } : {}),
    ...(detection.configLines ? { configLines: detection.configLines } : {}),
  };
}

/**
 * Neutral model of a configuration, or null when the file is not a configuration or its
 * operating system has no driver yet.
 */
export function buildModel(
  lines: string[],
  tree: SyntaxTree,
  hints: ModelHints,
): DeviceModel | null {
  const os = hints.os;
  if (hints.kind !== 'config' || !hasDriver(os)) return null;
  const input = {
    // In a session log, the driver sees only the lines of the configuration (#66).
    lines: hints.configLines ? maskLines(lines, hints.configLines) : lines,
    tree,
    os,
    ...(hints.version ? { version: hints.version } : {}),
    ...(hints.model ? { model: hints.model } : {}),
    ...(hints.hostname ? { hostname: hints.hostname } : {}),
    ...(hints.file ? { file: hints.file } : {}),
  };
  switch (os) {
    case 'ios':
    case 'ios-xe':
    case 'cisco-sb':
      return buildCiscoModel(input);
    case 'nx-os':
      return buildNxosModel(input);
    case 'fortios':
      return buildFortiosModel(input);
    case 'fortiswitchos':
      return buildFortiswitchModel(input);
    case 'asa':
      return buildAsaModel(input);
    case 'gaia':
      return buildGaiaModel(input);
    case 'sfos':
      return buildSophosModel(input);
    case 'junos':
      return buildJunosModel(input);
    case 'pfsense':
    case 'opnsense':
      return buildPfsenseModel(input);
    case 'edgeos':
      return buildEdgeosModel(input);
    case 'unifi':
      return buildUnifiModel(input);
    case 'aos-cx':
      return buildAoscxModel(input);
    case 'arubaos-switch':
      return buildArubaosModel(input);
    default:
      return null;
  }
}

/** The SNMP location as every system without a reader writes it (#64). */
const LOCATION: Partial<Record<OsId, RegExp>> = {
  comware: /^\s*snmp-agent sys-info location\s+(.+?)\s*$/,
};

/**
 * A device whose operating system is recognised but has no reader yet (#64): its name and its
 * SNMP location. It is not shown as a model: it only puts the device on the map, in a site and
 * in the racks, with its shows. Null when the system has a reader, is not known, or the device
 * has no name.
 */
export function buildPlaceholderModel(lines: string[], hints: ModelHints): DeviceModel | null {
  const os = hints.os;
  if (hints.kind !== 'config' || !os || MODEL_OS.includes(os) || !hints.hostname?.trim())
    return null;
  const source = hints.configLines ? maskLines(lines, hints.configLines) : lines;
  const total = source.reduce((n, line) => (line.trim() ? n + 1 : n), 0);
  const model: DeviceModel = {
    vendor: vendorOf(os),
    os,
    ...(hints.version ? { version: hints.version } : {}),
    ...(hints.model ? { model: hints.model } : {}),
    hostname: hints.hostname.trim(),
    stack: [],
    interfaces: [],
    vlans: [],
    contexts: [],
    features: [],
    references: [],
    coverage: { total, understood: 0, ignored: 0, unknown: total, sections: [], unknownLines: [] },
    warnings: [],
    unread: true,
  };
  const location = LOCATION[os];
  if (location) {
    for (let i = 0; i < source.length; i++) {
      const m = location.exec(source[i]!);
      if (!m) continue;
      model.location = { text: m[1]!, src: [[i + 1, i + 1]] };
      break;
    }
  }
  return model;
}
