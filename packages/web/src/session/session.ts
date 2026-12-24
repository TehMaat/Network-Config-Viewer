// The access to the server of a team (#104): who is using the app, and what they may do. On
// one's own computer there are no users, and everything is allowed.

import { createContext, useContext } from 'react';

export const ROLES = ['viewer', 'editor', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface SessionUser {
  id: string;
  name: string;
  role: Role;
}

export type SessionInfo =
  | { mode: 'local' }
  | {
      mode: 'server';
      user: SessionUser | null;
      pending: ('password' | 'code')[];
      noUsers?: true;
    };

export interface UserSummary extends SessionUser {
  createdAt: string;
  lastLoginAt?: string;
  disabled?: true;
  pending?: true;
}

export interface SessionValue {
  /** Null on one's own computer. */
  user: SessionUser | null;
  /** The app is the server of a team. */
  team: boolean;
  /** May change the clients. */
  canEdit: boolean;
  /** Manages the users, deletes the clients and chooses who sees them. */
  isAdmin: boolean;
}

export const LOCAL_SESSION: SessionValue = {
  user: null,
  team: false,
  canEdit: true,
  isAdmin: true,
};

export const sessionValue = (user: SessionUser): SessionValue => ({
  user,
  team: true,
  canEdit: user.role !== 'viewer',
  isAdmin: user.role === 'admin',
});

export const SessionContext = createContext<SessionValue>(LOCAL_SESSION);
export const useSession = () => useContext(SessionContext);

// A session can end while someone works: the call that finds out waits here for a new access,
// and is then made again. The page, with what is on it, stays as it is.
let askLogin: (() => Promise<void>) | null = null;
let asking: Promise<void> | null = null;

export function onLoginNeeded(ask: () => Promise<void>): () => void {
  askLogin = ask;
  return () => {
    askLogin = null;
  };
}

/** Waits for a new access; false when nobody can ask for it. */
export async function loginAgain(): Promise<boolean> {
  if (!askLogin) return false;
  asking ??= askLogin().finally(() => {
    asking = null;
  });
  await asking;
  return true;
}

// What is still to be written, before the session is closed.
const writers = new Set<() => Promise<unknown>>();

export function onBeforeLogout(write: () => Promise<unknown>): () => void {
  writers.add(write);
  return () => {
    writers.delete(write);
  };
}

export const writeEverything = () => Promise.allSettled([...writers].map((write) => write()));
