// A document changed here and by someone else (#106), without a browser and without a server.

import { mergeMaps, type MapEdits } from '@ncv/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveRequestError, type Tagged } from './api';
import { DocumentSync, type DocumentView } from './documentSync';

/** An archive in memory, with the versions of the server. */
function archive(sites: Record<string, string> = {}) {
  let version = 0;
  let doc: MapEdits = { sites };
  let by: string | undefined;
  const now = (): Tagged<MapEdits> => ({ doc, tag: `v${version}` });
  const store = {
    read: vi.fn(async () => now()),
    write: vi.fn(async (_id: string, next: MapEdits, tag: string) => {
      if (tag !== `v${version}`) throw new ArchiveRequestError(409, 'changed', by);
      version++;
      doc = next;
      return now();
    }),
    merge: mergeMaps,
  };
  return {
    store,
    now,
    /** Someone else writes. */
    other(next: Record<string, string>, name = 'elio') {
      version++;
      doc = { sites: next };
      by = name;
    },
  };
}

async function opened(canEdit = true, sites: Record<string, string> = { a: 'A', b: 'B' }) {
  const server = archive(sites);
  let view: DocumentView<MapEdits> | undefined;
  const sync = new DocumentSync('client', server.store, canEdit, (v) => (view = v));
  await sync.load();
  const change = (key: string, value: string) =>
    sync.update((d) => ({ ...d, sites: { ...d.sites, [key]: value } }));
  return { server, sync, change, view: () => view! };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('a document of the client open', () => {
  it('is written once, a moment after the last change', async () => {
    const { server, change, view } = await opened();
    change('a', '1');
    change('a', '2');
    expect(view().state).toBe('saving');
    await vi.advanceTimersByTimeAsync(500);
    expect(server.store.write).toHaveBeenCalledTimes(1);
    expect(server.now().doc.sites).toEqual({ a: '2', b: 'B' });
    expect(view().state).toBe('saved');
  });

  it('never takes its own slow write for the change of someone else', async () => {
    const { server, change, view } = await opened();
    const write = server.store.write.getMockImplementation()!;
    server.store.write.mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return write(...args);
    });
    change('a', '1');
    await vi.advanceTimersByTimeAsync(500);
    change('b', '2');
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.store.write).toHaveBeenCalledTimes(2);
    expect(server.now().doc.sites).toEqual({ a: '1', b: '2' });
    expect(view()).toMatchObject({ state: 'saved', news: null, conflict: null });
  });

  it('puts together the changes of two people', async () => {
    const { server, change, view } = await opened();
    server.other({ a: 'A', b: 'sua' });
    change('a', 'mia');
    await vi.advanceTimersByTimeAsync(500);
    expect(server.now().doc.sites).toEqual({ a: 'mia', b: 'sua' });
    expect(view()).toMatchObject({ state: 'saved', news: { by: 'elio' }, conflict: null });
    expect(view().doc?.sites).toEqual({ a: 'mia', b: 'sua' });
  });

  it.each([
    ['mine', 'mia'],
    ['theirs', 'sua'],
  ] as const)('asks about the same thing, and keeps %s', async (side, name) => {
    const { server, sync, change, view } = await opened();
    server.other({ a: 'sua', b: 'nuova' });
    change('a', 'mia');
    await vi.advanceTimersByTimeAsync(500);
    expect(view().state).toBe('conflict');
    expect(view().conflict).toEqual({ by: 'elio', items: [{ section: 'sites', name: 'a' }] });
    // Nothing is written while it waits, and nothing is lost.
    change('c', 'dopo');
    await vi.advanceTimersByTimeAsync(500);
    expect(server.now().doc.sites).toEqual({ a: 'sua', b: 'nuova' });
    await sync.resolve(side);
    expect(server.now().doc.sites).toEqual({ a: name, b: 'nuova', c: 'dopo' });
    expect(view()).toMatchObject({ state: 'saved', conflict: null });
  });

  it('takes in the changes of the others when nothing is being written', async () => {
    const { server, sync, change, view } = await opened();
    await sync.refresh('v0');
    expect(server.store.read).toHaveBeenCalledTimes(1);
    server.other({ a: 'sua', b: 'B' });
    change('b', 'mia');
    await sync.refresh('v1', 'elio');
    // A change is about to go: it will find the other one by itself.
    expect(server.store.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    server.other({ a: 'ancora', b: 'mia' });
    await sync.refresh('v3', 'elio');
    expect(view().doc?.sites).toEqual({ a: 'ancora', b: 'mia' });
    expect(view().news).toEqual({ by: 'elio' });
    expect(server.store.write).toHaveBeenCalledTimes(1 + 1);
  });

  it('sends again what could not be written, with the changes of the others', async () => {
    const { server, sync, change, view } = await opened();
    server.store.write.mockRejectedValueOnce(new ArchiveRequestError(0, 'unreachable'));
    change('a', 'mia');
    await vi.advanceTimersByTimeAsync(500);
    expect(view().state).toBe('error');
    server.other({ a: 'A', b: 'sua' });
    await sync.refresh('v1', 'elio');
    expect(server.now().doc.sites).toEqual({ a: 'mia', b: 'sua' });
    expect(view().state).toBe('saved');
  });

  it('keeps what a viewer is trying, and never writes it', async () => {
    const { server, sync, change, view } = await opened(false);
    change('a', 'prova');
    server.other({ a: 'sua', b: 'sua' });
    await sync.refresh('v1', 'elio');
    await vi.advanceTimersByTimeAsync(500);
    expect(view().doc?.sites).toEqual({ a: 'prova', b: 'sua' });
    expect(view().state).toBe('readonly');
    expect(server.store.write).not.toHaveBeenCalled();
  });

  it('writes what is left when the client is closed', async () => {
    const { server, sync, change, view } = await opened();
    change('a', 'ultima');
    const before = view();
    await sync.close();
    expect(server.now().doc.sites?.a).toBe('ultima');
    expect(view()).toBe(before);
  });
});
