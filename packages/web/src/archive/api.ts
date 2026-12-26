// The archive of the clients, kept by the server of the app on the user's computer (#10).
// The server answers only to its own names, and refuses changes without the header below, which
// pages of other sites cannot send. On a server for a team (#104) every call needs an access.

import type { DeviceFile, MapEdits, MigrationFile, NetboxAnswers, RackFile } from '@ncv/core';
import { openAgain, type EncryptionInfo } from '../encryption/encryption';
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
  /** The device it was read from over SSH (#108). */
  device?: string;
}

/** How a reading over SSH is going (#108). */
export interface ReadingState {
  id: string;
  device: string;
  state: 'running' | 'done' | 'failed';
  command?: string;
  done: number;
  total: number;
  error?: string;
  hostKey?: { type: string; fingerprint: string };
  /** The consoles or the sites there are, when the one to read is not among them (#114). */
  choices?: string[];
  /** What has been saved, also by a reading that then failed. */
  files?: FileRecord[];
  /** The commands this device does not have, or does not allow. */
  refused?: string[];
  /** What was read is not in the client: it is asked for apart (#129). */
  data?: true;
}

/** The ports of a device, followed while the sockets are surveyed (#127). */
export interface WatchState {
  id: string;
  device: string;
  state: 'starting' | 'watching' | 'failed';
  error?: string;
  hostKey?: { type: string; fingerprint: string };
  choices?: string[];
  /** How many times the ports were seen different from before. */
  seq: number;
  /** The ports now, when they are not those already seen. */
  ports?: unknown;
}

export interface DeviceCredentials {
  /** Empty with the token of an API, which goes in the password. */
  user: string;
  password: string;
  enable?: string;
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
    /** Who has changed the document meanwhile (#106). */
    readonly by?: string,
  ) {
    super(code);
  }
}

/** The documents of a client next to its files. */
export type DocumentKind = 'map' | 'rack' | 'migration' | 'device';

/** A document with its version (#106): a change says which one it starts from. */
export interface Tagged<T> {
  doc: T;
  tag: string;
}

/** A client as it is now, for the page that has it open (#106). */
export interface ClientState {
  tags: Record<DocumentKind, string>;
  /** Who wrote the last version of each. */
  by: Partial<Record<DocumentKind, string>>;
  /** The last change to the files made by someone else. */
  files?: { at: string; by: string };
  /** Who else has it open. */
  others: string[];
}

export interface HistoryEntry {
  at: string;
  by: string;
  action: string;
  what?: string[];
}

export interface RestoreResult {
  restored: string[];
  kept: string[];
  damaged: string[];
}

const CHANGE = { 'x-ncv-request': '1' };

/** Relative URLs: the app works also behind a path of a reverse proxy. */
const url = (path: string) => `api/${path}`;

async function request(path: string, init: RequestInit = {}, ask = true): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url(path), { ...init, cache: 'no-store' });
  } catch {
    throw new ArchiveRequestError(0, 'unreachable');
  }
  if (response.ok) return response;
  let code = 'error';
  let by: string | undefined;
  try {
    const body = (await response.json()) as { error?: string; by?: string };
    code = body.error ?? code;
    by = body.by;
  } catch {
    // Not JSON: a refusal of the protections, or a server that is not ours.
  }
  // The session has ended: the call is made again after a new access.
  if (ask && code === 'login-needed' && (await loginAgain())) return request(path, init);
  // The server has started again, and its archive is encrypted (#139).
  if (ask && code === 'archive-closed' && (await openAgain())) return request(path, init);
  throw new ArchiveRequestError(response.status, code, by);
}

/** The version in the ETag; a reverse proxy that compresses the answers marks it as weak. */
const tagOf = (response: Response) =>
  (response.headers.get('etag') ?? '').replace(/^W\//, '').replace(/"/g, '');

async function readTagged<T>(path: string): Promise<Tagged<T>> {
  const response = await request(path);
  return { doc: (await response.json()) as T, tag: tagOf(response) };
}

async function writeTagged<T>(path: string, doc: T, tag: string): Promise<Tagged<T>> {
  const init = json('PUT', doc);
  const response = await request(path, {
    ...init,
    headers: { ...init.headers, 'if-match': `"${tag}"` },
  });
  return { doc: (await response.json()) as T, tag: tagOf(response) };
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
  getMap: (id: string) => readTagged<MapEdits>(`clients/${id}/map`),

  putMap: (id: string, map: MapEdits, tag: string) => writeTagged(`clients/${id}/map`, map, tag),

  /** The racks of the client (#31): none when there are none. */
  getRacks: (id: string) => readTagged<RackFile>(`clients/${id}/racks`),

  putRacks: (id: string, racks: RackFile, tag: string) =>
    writeTagged(`clients/${id}/racks`, racks, tag),

  /** The choices of the conversions to FortiGate (#69): none when there are none. */
  getMigrations: (id: string) => readTagged<MigrationFile>(`clients/${id}/migrations`),

  putMigrations: (id: string, file: MigrationFile, tag: string) =>
    writeTagged(`clients/${id}/migrations`, file, tag),

  /** The devices of the client read over SSH (#108): where they are, never the passwords. */
  getDevices: (id: string) => readTagged<DeviceFile>(`clients/${id}/devices`),

  putDevices: (id: string, file: DeviceFile, tag: string) =>
    writeTagged(`clients/${id}/devices`, file, tag),

  /** If passwords can be saved, and the user of the devices that have one saved. */
  credentials: (id: string) =>
    call<{ available: boolean; saved: Record<string, string> }>(`clients/${id}/credentials`),

  forgetCredentials: (id: string, device: string) =>
    call<void>(`clients/${id}/credentials/${device}`, { method: 'DELETE', headers: CHANGE }),

  /** Starts a reading; without credentials, with those saved. */
  readDevice: (id: string, device: string, credentials: DeviceCredentials | null, save: boolean) =>
    call<ReadingState>(
      `clients/${id}/devices/${device}/read`,
      json('POST', {
        ...credentials,
        ...(credentials && save ? { save } : {}),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    ),

  reading: (id: string, reading: string) => call<ReadingState>(`clients/${id}/readings/${reading}`),

  /** What NetBox has, that is not in the client (#129). */
  readingData: (id: string, reading: string) =>
    call<NetboxAnswers>(`clients/${id}/readings/${reading}/data`),

  stopReading: (id: string, reading: string) =>
    call<void>(`clients/${id}/readings/${reading}`, { method: 'DELETE', headers: CHANGE }),

  /** Starts to follow the ports of a device; without credentials, with those saved. */
  watchPorts: (id: string, device: string, credentials: DeviceCredentials | null, save: boolean) =>
    call<WatchState>(
      `clients/${id}/devices/${device}/watch`,
      json('POST', { ...credentials, ...(credentials && save ? { save } : {}) }),
    ),

  /** How it is going, with the ports when they are not those of "after". */
  watchedPorts: (id: string, watch: string, after: number) =>
    call<WatchState>(`clients/${id}/watches/${watch}?after=${after}`),

  stopWatching: (id: string, watch: string) =>
    call<void>(`clients/${id}/watches/${watch}`, { method: 'DELETE', headers: CHANGE }),

  /** What the others are doing on the client (#106); it never asks for a new access. */
  state: async (id: string) =>
    (await (await request(`clients/${id}/state`, {}, false)).json()) as ClientState,

  /** Who changed what (#106), from the most recent. */
  history: async (id: string) =>
    (await call<{ entries: HistoryEntry[] }>(`clients/${id}/history`)).entries,

  /** The same for the whole archive: clients deleted, backups. */
  activity: async () => (await call<{ entries: HistoryEntry[] }>('activity')).entries,

  backupUrl: () => url('backup'),

  /** An encrypted backup of another archive needs its password, or its recovery key (#139). */
  restore: (backup: Blob, secret?: string) =>
    call<RestoreResult>('restore', {
      method: 'POST',
      headers: {
        ...CHANGE,
        'content-type': 'application/gzip',
        ...(secret ? { 'x-ncv-secret': encodeURIComponent(secret) } : {}),
      },
      body: backup,
    }),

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

/** The encryption of the archive (#139). */
export const encryptionApi = {
  /** It is asked while waiting: it never asks for a new access. */
  info: async () => (await (await request('encryption', {}, false)).json()) as EncryptionInfo,

  open: (secret: string) => call<EncryptionInfo>('encryption/open', json('POST', { secret })),

  /** The recovery key is given only here. */
  turnOn: (password: string) =>
    call<EncryptionInfo & { recovery: string }>('encryption', json('POST', { password })),

  changePassword: (secret: string, password: string) =>
    call<EncryptionInfo>('encryption/password', json('PUT', { secret, password })),

  newRecovery: (secret: string) =>
    call<{ recovery: string }>('encryption/recovery', json('POST', { secret })),

  turnOff: (secret: string) => call<EncryptionInfo>('encryption/off', json('POST', { secret })),

  resume: () => call<EncryptionInfo>('encryption/resume', json('POST', {})),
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
