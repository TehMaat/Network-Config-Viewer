// Reads, recognises and parses the files away from the page, so that large configurations
// never freeze the interface. Nothing here talks to the network.
import {
  analyzeLines,
  assignPolicyParts,
  buildModel,
  cleanupReport,
  combineCheckpoint,
  readCheckpointPart,
  type CheckpointPart,
  configDate,
  loadFile,
  findSecrets,
  maskLines,
  modelHints,
  isCentralApi,
  isMerakiApi,
  isOmadaApi,
  isUnifiApi,
  readShowFile,
  splitLines,
  structureOfLines,
  type ModelHints,
  type OsId,
  type Structure,
} from '@ncv/core';
import type { LoadInput, StructureData, WorkerMessage, WorkerRequest } from './protocol';

interface WorkerScope {
  postMessage(message: WorkerMessage, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
}

const scope = self as unknown as WorkerScope;
/** The lines of every file, to rebuild structure and model after a manual correction. */
const texts = new Map<string, string[]>();
/** The last structure and hints of every file: the model is rebuilt when its policy changes. */
const structures = new Map<string, { structure: Structure; hints: ModelHints; name: string }>();
/** The text as decoded of the files of a policy: its offsets are those of the editor. */
const policyTexts = new Map<string, string>();
/** The files of the Check Point policies, read once (#49). */
const policyParts = new Map<string, CheckpointPart>();
/** The files of the policy every gateway has now. */
const partsOf = new Map<string, string[]>();
let counter = 0;

const nextId = () => `f${++counter}`;

scope.onmessage = (event) => {
  const request = event.data;
  switch (request.type) {
    case 'load':
      load(request.batch, request.files);
      break;
    case 'structure':
      restructure(request.id, request.family, request.hints, request.os);
      break;
    case 'forget':
      for (const id of request.ids) {
        texts.delete(id);
        structures.delete(id);
        policyParts.delete(id);
        policyTexts.delete(id);
        partsOf.delete(id);
      }
      break;
    case 'policy':
      policy(request.devices, request.manual);
      break;
  }
};

function structureData(
  id: string,
  lines: string[],
  structure: Structure,
  hints: ModelHints,
): StructureData {
  const base = buildModel(lines, structure.tree, { ...hints, file: id });
  // A Check Point gateway: its configuration with the policy installed on it (#49).
  const parts = (partsOf.get(id) ?? []).flatMap((p) => {
    const part = policyPartOf(p);
    return part ? [part] : [];
  });
  const model = base && parts.length > 0 ? combineCheckpoint(base, parts) : base;
  // A session log with the configuration and other commands is both (#66), and so is
  // a UniFi (#114), Omada (#116) or Meraki (#118) network, or a site of Aruba Central (#120), read with
  // its API.
  const session =
    hints.kind === 'config' &&
    (hints.configLines !== undefined ||
      isUnifiApi(lines) ||
      isOmadaApi(lines) ||
      isMerakiApi(lines) ||
      isCentralApi(lines));
  return {
    family: structure.tree.family,
    folds: structure.folds,
    outline: structure.outline,
    diagnostics: structure.tree.diagnostics,
    model,
    show: hints.kind === 'show' || session ? readShowFile(lines) : null,
    // Comparing every rule with the ones before it can take a while: here, not in the page.
    cleanup: model ? cleanupReport(model, lines) : null,
  };
}

function load(batch: number, files: LoadInput[]) {
  for (const file of files) {
    try {
      loadFile(
        { name: file.name, bytes: new Uint8Array(file.buffer) },
        {
          text: (loaded) => {
            const id = nextId();
            const lines = splitLines(loaded.decoded.text);
            const analysis = analyzeLines(lines);
            texts.set(id, lines);
            const hints = modelHints(analysis.detection);
            structures.set(id, { structure: analysis, hints, name: loaded.name });
            if (hints.kind === 'policy') policyTexts.set(id, loaded.decoded.text);
            // A standalone copy: the bytes may be a view into a larger archive buffer.
            const bytes = loaded.bytes.slice().buffer;
            const date = configDate(lines);
            scope.postMessage(
              {
                type: 'text',
                batch,
                id,
                path: file.path ?? loaded.path,
                name: loaded.name,
                size: loaded.bytes.length,
                text: loaded.decoded.text,
                secrets: findSecrets(lines),
                bytes,
                encoding: loaded.decoded.encoding,
                bom: loaded.decoded.bom,
                eol: loaded.decoded.eol,
                ...(loaded.rendered ? { rendered: loaded.rendered } : {}),
                lineCount: analysis.lineCount,
                detection: analysis.detection,
                structure: structureData(id, lines, analysis, hints),
                ...(date ? { configDate: date } : {}),
                ...(file.archiveId ? { archiveId: file.archiveId } : {}),
                ...(file.lastModified ? { lastModified: file.lastModified } : {}),
                ...(file.proposedFor ? { proposedFor: file.proposedFor } : {}),
              },
              // The folds stay here too: the model is rebuilt with the policy of the gateway.
              [bytes],
            );
          },
          issue: (issue) => {
            scope.postMessage({
              type: 'issue',
              batch,
              id: nextId(),
              ...issue,
              ...(file.path ? { path: file.path } : {}),
              ...(file.archiveId ? { archiveId: file.archiveId } : {}),
            });
          },
        },
      );
    } catch (error) {
      scope.postMessage({ type: 'error', batch, message: String(error) });
    }
  }
  scope.postMessage({ type: 'done', batch });
}

function restructure(id: string, family: StructureData['family'], hints: ModelHints, os?: OsId) {
  const lines = texts.get(id);
  if (lines === undefined) return;
  try {
    // A session log: the structure of the configuration, on its lines (#66).
    const source =
      hints.kind === 'config' && hints.configLines ? maskLines(lines, hints.configLines) : lines;
    const structure = structureOfLines(source, family, os);
    const name = structures.get(id)?.name ?? id;
    structures.set(id, { structure, hints, name });
    policyParts.delete(id);
    scope.postMessage({
      type: 'structure',
      id,
      structure: structureData(id, lines, structure, hints),
    });
  } catch (error) {
    scope.postMessage({ type: 'error', message: String(error) });
  }
}

/** The file of a policy, read the first time it is needed; null when it is not one. */
function policyPartOf(id: string): CheckpointPart | null {
  const known = policyParts.get(id);
  if (known) return known;
  const entry = structures.get(id);
  const lines = texts.get(id);
  if (!entry || !lines || entry.hints.kind !== 'policy') return null;
  const text = policyTexts.get(id) ?? lines.join('\n');
  const part = readCheckpointPart({ file: id, name: entry.name, text });
  policyParts.set(id, part);
  return part;
}

/** Gives every file of a policy to its gateways and rebuilds the models that change. */
function policy(devices: { id: string; hostname: string }[], manual: [string, string][]) {
  try {
    const parts = [...structures.keys()].flatMap((id) => {
      const part = policyPartOf(id);
      return part ? [part] : [];
    });
    const assigned = assignPolicyParts(devices, parts, new Map(manual));
    const changed = new Set<string>();
    for (const id of new Set([...partsOf.keys(), ...assigned.keys()])) {
      const before = (partsOf.get(id) ?? []).join('|');
      const after = (assigned.get(id) ?? []).join('|');
      if (before !== after) changed.add(id);
      if (assigned.has(id)) partsOf.set(id, assigned.get(id)!);
      else partsOf.delete(id);
    }
    for (const id of changed) {
      const lines = texts.get(id);
      const entry = structures.get(id);
      if (!lines || !entry) continue;
      scope.postMessage({
        type: 'structure',
        id,
        structure: structureData(id, lines, entry.structure, entry.hints),
      });
    }
    scope.postMessage({
      type: 'policy',
      links: [...assigned.entries()],
      errors: parts.flatMap((p) => (p.error ? [[p.file, p.error] as [string, string]] : [])),
    });
  } catch (error) {
    scope.postMessage({ type: 'error', message: String(error) });
  }
}
