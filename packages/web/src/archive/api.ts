// The archive of the clients, kept by the server of the app on the user's computer (#10).
// The server answers only to its own names, and refuses changes without the header below, which
// pages of other sites cannot send. On a server for a team (#104) every call needs an access.

import type { MapEdits, MigrationFile, RackFile } from '@ncv/core';
import { loginAgain, type Role, type SessionInfo, type UserSummary } from '../session/session';

export interface ClientSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  files: number;
  size: number;
  /** Only some users see it (#104). */
  restricted?: true;
}

export interface FileRecord {
  id: string;
  path: string[];
  size: number;
  sha256: string;
  addedAt: string;
  modifiedAt?: string;
  overrides: Record<string, string>;
  pinnedAt?: string;
  /** A configuration made by the app (#69): never the current one unless chosen. */
  proposed?: true;
}

export interface ClientIndex {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  files: FileRecord[];
  /** Who sees it besides the administrators, for them only (#104); without it, everyone. */
  access?: string[];
}

export class ArchiveRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const CHANGE = { 'x-ncv-request': '1' };

/** Relative URLs: the app works also behind a path of a reverse proxy. */
const url = (path: string) => `api/${path}`;

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url(path), { ...init, cache: 'no-store' });
  } catch {
    throw new ArchiveRequestError(0, 'unreachable');
  }
  if (response.ok) return response;
  let code = 'error';
  try {
    code = ((await response.json()) as { error?: string }).error ?? code;
  } catch {
    // Not JSON: a refusal of the protections, or a server that is not ours.
  }
  // The session has ended: the call is made again after a new access.
  if (code === 'login-needed' && (await loginAgain())) return request(path, init);
  throw new ArchiveRequestError(response.status, code);
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await request(path, init);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { ...CHANGE, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const archiveApi = {
  /** True when the app is served by its server: false with "vite dev" and similar. */
  async available(): Promise<boolean> {
    try {
      const response = await fetch(url('health'), { cache: 'no-store' });
      if (!response.ok) return false;
      return ((await response.json()) as { ok?: boolean }).ok === true;
    } catch {
      return false;
    }
  },

  list: async () => (await call<{ clients: ClientSummary[] }>('clients')).clients,

  create: (name: string) => call<ClientSummary>('clients', json('POST', { name })),

  rename: (id: string, name: string) =>
    call<ClientSummary>(`clients/${id}`, json('PATCH', { name })),

  remove: (id: string) => call<void>(`clients/${id}`, { method: 'DELETE', headers: CHANGE }),

  index: (id: string) => call<ClientIndex>(`clients/${id}`),

  fileBytes: async (id: string, fileId: string): Promise<ArrayBuffer> =>
    (await request(`clients/${id}/files/${fileId}`)).arrayBuffer(),

  /** Saves the original bytes of a file; the same bytes already in the client are not saved twice. */
  upload: (id: string, bytes: Uint8Array, path: string[], modifiedAt?: string) =>
    call<{ record: FileRecord; duplicate: boolean }>(`clients/${id}/files`, {
      method: 'POST',
      headers: {
        ...CHANGE,
        'content-type': 'application/octet-stream',
        'x-ncv-path': encodeURIComponent(JSON.stringify(path)),
        ...(modifiedAt ? { 'x-ncv-modified': modifiedAt } : {}),
      },
      body: bytes as BodyInit,
    }),

  updateFile: (
    id: string,
    fileId: string,
    changes: {
      overrides?: Record<string, string>;
      pinnedAt?: string | null;
      proposed?: true | null;
    },
  ) => call<FileRecord>(`clients/${id}/files/${fileId}`, json('PATCH', changes)),

  removeFile: (id: string, fileId: string) =>
    call<void>(`clients/${id}/files/${fileId}`, { method: 'DELETE', headers: CHANGE }),

  /** The map of the client changed by hand (#15, part 3): an empty one when there is none. */
  getMap: (id: string) => call<MapEdits>(`clients/${id}/map`),

  putMap: (id: string, map: MapEdits) => call<MapEdits>(`clients/${id}/map`, json('PUT', map)),

  /** The racks of the client (#31): none when there are none. */
  getRacks: (id: string) => call<RackFile>(`clients/${id}/racks`),

  putRacks: (id: string, racks: RackFile) =>
    call<RackFile>(`clients/${id}/racks`, json('PUT', racks)),

  /** The choices of the conversions to FortiGate (#69): none when there are none. */
  getMigrations: (id: string) => call<MigrationFile>(`clients/${id}/migrations`),

  putMigrations: (id: string, file: MigrationFile) =>
    call<MigrationFile>(`clients/${id}/migrations`, json('PUT', file)),

  /** Who sees the client besides the administrators, or everyone with null (#104). */
  setAccess: (id: string, users: string[] | null) =>
    call<ClientSummary>(`clients/${id}/access`, json('PUT', { users })),

  exportUrl: (id: string) => url(`clients/${id}/export`),

  importZip: (zip: Blob) =>
    call<ClientSummary>('import', {
      method: 'POST',
      headers: { ...CHANGE, 'content-type': 'application/zip' },
      body: zip,
    }),
};

/** The access of the user and, for the administrators, the users (#104). */
export const sessionApi = {
  /** Without the server of the app (for example "vite dev") there are no users. */
  async info(): Promise<SessionInfo> {
    try {
      return await call<SessionInfo>('session');
    } catch {
      return { mode: 'local' };
    }
  },

  login: (name: string, password: string, code?: string) =>
    call<SessionInfo>('session', json('POST', { name, password, ...(code ? { code } : {}) })),

  logout: () => call<void>('session', { method: 'DELETE', headers: CHANGE }),

  changePassword: (current: string, password: string) =>
    call<SessionInfo>('session/password', json('POST', { current, password })),

  newCode: () => call<{ secret: string; uri: string }>('session/code', json('POST', {})),

  confirmCode: (code: string) => call<SessionInfo>('session/code', json('PUT', { code })),

  users: async () => (await call<{ users: UserSummary[] }>('users')).users,

  addUser: (name: string, role: Role) =>
    call<{ user: UserSummary; password: string }>('users', json('POST', { name, role })),

  editUser: (id: string, changes: { role?: Role; disabled?: boolean }) =>
    call<UserSummary>(`users/${id}`, json('PATCH', changes)),

  resetUser: (id: string) =>
    call<{ user: UserSummary; password: string }>(`users/${id}/reset`, json('POST', {})),

  removeUser: (id: string) => call<void>(`users/${id}`, { method: 'DELETE', headers: CHANGE }),
};
