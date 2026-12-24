// How a FortiGate and a FortiManager answer to their API (#112), with what is in the samples.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { answersOf, type Answer, type Asked } from './fake-api.js';

export const sample = (path: string) =>
  readFileSync(join(import.meta.dirname, '../../../samples', path), 'utf8');
export const TOKEN = 'gettone-inventato-0123456789';
export const PASSWORD = 'segreta-del-manager';

// ---- FortiGate ----

export const STATE = answersOf(sample('show/fgt-br2_api.txt'));
export const CONFIG = sample('fortigate/fgt-br2-60f-fortios-7.4.conf');
export const BACKUP = '/api/v2/monitor/system/config/backup';
export const envelope = (path: string, results: unknown) =>
  JSON.stringify({ http_method: 'GET', results, path, status: 'success', version: 'v7.4.4' });

export function fortigate(more: (asked: Asked) => Answer | undefined = () => undefined) {
  return (asked: Asked): Answer => {
    if (asked.authorization !== `Bearer ${TOKEN}`) return { status: 401, body: '' };
    const own = more(asked);
    if (own) return own;
    if (asked.path.startsWith(BACKUP)) {
      return asked.method === 'GET' ? { body: CONFIG } : { status: 405, body: '' };
    }
    const path = asked.path.split('?')[0]!;
    return { body: STATE.get(`GET ${path}`) ?? envelope(path, []) };
  };
}

// ---- FortiManager ----

export const MANAGER = answersOf(sample('fortimanager/fmg-hq_root.txt'));
export const admin = { user: 'lettura', password: PASSWORD };
export interface Rpc {
  method: string;
  session?: string;
  params: [{ url: string; data?: Record<string, unknown>; fields?: string[] }];
}
export const rpc = (asked: Asked) => JSON.parse(asked.body) as Rpc;
export const result = (code: number, data?: unknown, session?: string) => ({
  body: JSON.stringify({
    id: 1,
    result: [{ status: { code, message: '' }, ...(data === undefined ? {} : { data }) }],
    ...(session ? { session } : {}),
  }),
});

export const revisionOf = (name: string) => CONFIG.replaceAll('FGT-BR2', name);

export function fortimanager(more: (call: Rpc) => Answer | undefined = () => undefined) {
  return (asked: Asked): Answer => {
    const call = rpc(asked);
    const [{ url, data }] = call.params;
    if (url === '/sys/login/user') {
      const { user, passwd } = (data ?? {}) as { user?: string; passwd?: string };
      const good = user === admin.user && passwd === PASSWORD;
      return good ? result(0, undefined, 'sessione-1') : result(-22);
    }
    if (call.session !== 'sessione-1' && asked.authorization !== `Bearer ${TOKEN}`) {
      return result(-11);
    }
    const own = more(call);
    if (own) return own;
    if (url === '/sys/logout') return result(0);
    if (url === '/deployment/checkout/revision') {
      const name = String(data?.device);
      return name === 'FGT-HQ' ? result(-3) : result(0, { content: revisionOf(name) });
    }
    const body = MANAGER.get(`get ${url}`);
    return body ? { body } : result(-3);
  };
}
