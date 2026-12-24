// The example client of the samples, samples/cliente-esempio.zip, made again from the samples
// after a change to them (#15): the same names, dates and corrections, the bytes of the samples
// the map of samples/mappa-esempio.json, the racks of samples/rack-esempio.json and the choices
// of the conversion to FortiGate of samples/migrazione-esempio.json, each with its size and
// sha256 as the app exports them.
//   node scripts/example-client.mjs
// @ts-check

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const SAMPLES = fileURLToPath(new URL('../samples/', import.meta.url));
export const EXAMPLE_ZIP = join(SAMPLES, 'cliente-esempio.zip');
export const EXAMPLE_MAP = join(SAMPLES, 'mappa-esempio.json');
export const EXAMPLE_RACKS = join(SAMPLES, 'rack-esempio.json');
export const EXAMPLE_MIGRATIONS = join(SAMPLES, 'migrazione-esempio.json');

const sha256 = (/** @type {Uint8Array} */ bytes) =>
  createHash('sha256').update(bytes).digest('hex');

/** Every sample file by its name: configurations, policies, shows and previous versions. */
export function sampleFilesByName() {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const dir of [
    'fortigate',
    'fortiswitch',
    'fortimanager',
    'cisco-ios',
    'cisco-sb',
    'cisco-asa',
    'cisco-nxos',
    'aruba-cx',
    'aruba-switch',
    'hpe-comware',
    'aruba-instant',
    'aruba-central',
    'tplink',
    'omada',
    'meraki',
    'checkpoint',
    'sophos',
    'juniper',
    'pfsense',
    'opnsense',
    'ubiquiti',
    'show',
    'versioni',
  ]) {
    // The policy of Check Point is a folder of JSON files, as ShowPolicyPackage writes it.
    for (const file of readdirSync(join(SAMPLES, dir), { recursive: true, withFileTypes: true }))
      if (file.isFile()) out.set(file.name, join(file.parentPath, file.name));
  }
  return out;
}

/** The date of the samples in the example client: a previous version has it in its name. */
const SAMPLE_DATE = '2025-11-03T09:00:00.000Z';

/**
 * The example client with the samples as they are now. A sample that is not in it yet is added
 * after the others, as the app adds a file to a client.
 * @param {Uint8Array} zip the example client as it is
 * @returns {Uint8Array}
 */
export function rebuildExampleClient(zip) {
  const entries = unzipSync(zip);
  const manifest = JSON.parse(strFromU8(entries['client.json']));
  const files = sampleFilesByName();
  const listed = new Set(manifest.files.map((/** @type {any} */ item) => item.path.at(-1)));
  for (const [name, path] of files) {
    if (listed.has(name)) continue;
    const number = String(manifest.files.length + 1).padStart(4, '0');
    manifest.files.push({
      entry: `files/${number}-${name}`,
      path: [name],
      size: 0,
      sha256: '',
      addedAt: manifest.exportedAt,
      ...(path === join(SAMPLES, 'versioni', name) ? {} : { modifiedAt: SAMPLE_DATE }),
      overrides: {},
    });
  }
  /** @type {import('fflate').Zippable} */
  const out = {};
  for (const item of manifest.files) {
    const name = item.path[item.path.length - 1];
    const path = files.get(name);
    if (!path) throw new Error(`No sample for ${name}`);
    const bytes = new Uint8Array(readFileSync(path));
    item.size = bytes.length;
    item.sha256 = sha256(bytes);
    out[item.entry] = [bytes, { mtime: new Date(item.modifiedAt ?? item.addedAt) }];
  }
  const map = new Uint8Array(readFileSync(EXAMPLE_MAP));
  out['map.json'] = [map, { mtime: new Date(manifest.exportedAt) }];
  manifest.map = { entry: 'map.json', size: map.length, sha256: sha256(map) };
  const racks = new Uint8Array(readFileSync(EXAMPLE_RACKS));
  out['rack.json'] = [racks, { mtime: new Date(manifest.exportedAt) }];
  manifest.rack = { entry: 'rack.json', size: racks.length, sha256: sha256(racks) };
  const migrations = new Uint8Array(readFileSync(EXAMPLE_MIGRATIONS));
  out['migration.json'] = [migrations, { mtime: new Date(manifest.exportedAt) }];
  manifest.migration = {
    entry: 'migration.json',
    size: migrations.length,
    sha256: sha256(migrations),
  };
  out['client.json'] = strToU8(`${JSON.stringify(manifest, null, 2)}\n`);
  return zipSync(out, { level: 6 });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(EXAMPLE_ZIP, rebuildExampleClient(new Uint8Array(readFileSync(EXAMPLE_ZIP))));
  console.log(`Written ${EXAMPLE_ZIP}`);
}
