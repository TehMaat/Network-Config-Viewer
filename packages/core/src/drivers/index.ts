import type { Detection, FileKind, OsId } from '../detect/types';
import type { DeviceModel } from '../model/types';
import type { SyntaxTree } from '../syntax/types';
import { buildAsaModel } from './asa';
import { buildCiscoModel } from './cisco';
import { buildEdgeosModel } from './edgeos';
import { buildFortiosModel } from './fortios';
import { buildFortiswitchModel } from './fortiswitch';
import { buildGaiaModel } from './gaia';
import { buildJunosModel } from './junos';
import { buildPfsenseModel } from './pfsense';
import { buildUnifiModel } from './unifi';
import { buildSophosModel } from './sophos';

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
  'asa',
  'gaia',
  'sfos',
  'junos',
  'pfsense',
  'opnsense',
  'edgeos',
  'unifi',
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
}

export function modelHints(detection: Detection): ModelHints {
  return {
    kind: detection.kind.value,
    ...(detection.os ? { os: detection.os.value } : {}),
    ...(detection.version ? { version: detection.version.value } : {}),
    ...(detection.model ? { model: detection.model.value } : {}),
    ...(detection.hostname ? { hostname: detection.hostname.value } : {}),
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
    lines,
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
    default:
      return null;
  }
}
