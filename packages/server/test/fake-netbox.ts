// How NetBox answers (#129), with what is in samples/prese/netbox_api.json: the lists of NetBox 4.5,
// in pages and with its filters; the older versions write some of it in another way.

import type { Answer, Asked } from './fake-api.js';
import { sample } from './fake-fortinet.js';

type Json = Record<string, unknown>;
const answers = JSON.parse(sample('prese/netbox_api.json')) as Record<string, Json[]> & {
  status: Json;
};
export const NETBOX = answers;
export const TOKEN_V1 = '0123456789abcdef0123456789abcdef01234567';
export const TOKEN_V2 = 'nbt_ESEMPIO00001.gettone-inventato-di-quaranta-caratteri-01';

export const json = (value: unknown, status = 200) => ({ status, body: JSON.stringify(value) });
/** NetBox answers 403 also to a token it does not know. */
export const denied = (detail: string) => json({ detail }, 403);

const rearNames = new Map(answers['rear-ports']!.map((p) => [p.id, p.name]));
/** Up to 4.4 a front port is of one rear port only. */
const older = ({ rear_ports, ...port }: Json): Json => {
  const [mapping] = rear_ports as { rear_port: number }[];
  return {
    ...port,
    rear_port: { id: mapping!.rear_port, name: rearNames.get(mapping!.rear_port) },
  };
};
/** The rack of a port is the one of its device. */
const rackOf = new Map(answers.devices!.map((d) => [d.id, (d.rack as Json).id]));

export interface NetboxOptions {
  version?: '3.7' | '4.4' | '4.5';
  /** The most that a page has, whatever is asked. */
  most?: number;
  /** An answer of its own for a call. */
  more?(asked: Asked): Answer | undefined;
}

export function netbox({ version = '4.5', most = 1000, more }: NetboxOptions = {}) {
  const way =
    version === '4.5' ? [`Bearer ${TOKEN_V2}`, `Token ${TOKEN_V1}`] : [`Token ${TOKEN_V1}`];
  return (asked: Asked): Answer => {
    if (!way.includes(asked.authorization ?? '')) return denied('Invalid token');
    const own = more?.(asked);
    if (own) return own;
    const url = new URL(asked.path, 'https://netbox.example.org');
    if (url.pathname === '/api/status/') return json({ 'netbox-version': `${version}.2` });
    const name = /^\/api\/dcim\/([\w-]+)\/$/.exec(url.pathname)?.[1] ?? '';
    const all = answers[name];
    if (!all) return json({ detail: 'Not found.' }, 404);
    const wanted = (key: string) => url.searchParams.getAll(key).map(Number);
    const [racks, ids] = [wanted('rack_id'), wanted('id')];
    const right = all.filter((x) => {
      const rack = name === 'devices' ? (x.rack as Json).id : rackOf.get((x.device as Json)?.id);
      return (
        (racks.length === 0 || racks.includes(Number(rack))) &&
        (ids.length === 0 || ids.includes(Number(x.id)))
      );
    });
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Math.min(most, Number(url.searchParams.get('limit') ?? 50));
    const fields = url.searchParams.get('fields')?.split(',') ?? [];
    const results = right.slice(offset, offset + limit).map((x) => {
      const item = version === '4.5' || name !== 'front-ports' ? x : older(x);
      // Before 4.0 everything is there, whatever is asked.
      return version === '3.7'
        ? { ...item, custom_fields: { segreto: 'non serve' } }
        : Object.fromEntries(Object.entries(item).filter(([key]) => fields.includes(key)));
    });
    // Behind a proxy the address of the next page can be another one.
    const next = 'http://interno.example.org/api/';
    return json({ count: right.length, next, previous: null, results });
  };
}
