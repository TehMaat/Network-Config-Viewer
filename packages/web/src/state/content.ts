import type { CleanupReport, DeviceModel, Outline, ShowFile } from '@ncv/core';

/** The heavy data of a file, kept outside React state to avoid copying it around. */
export interface FileContent {
  text: string;
  bytes: Uint8Array;
  folds: Int32Array;
  outline: Outline;
  /** Neutral model of the device, when its operating system has a driver. */
  model: DeviceModel | null;
  /** A system without a reader (#64): only for the map, the sites and the shows. */
  placeholder?: DeviceModel | null;
  /** Commands and real state of a file of show outputs. */
  show: ShowFile | null;
  /** Cleanup report of the rules and objects of the device (#20, part 2). */
  cleanup: CleanupReport | null;
}

const contents = new Map<string, FileContent>();

export const contentStore = {
  get: (id: string) => contents.get(id),
  set: (id: string, content: FileContent) => contents.set(id, content),
  update: (id: string, change: Partial<FileContent>) => {
    const current = contents.get(id);
    if (current) contents.set(id, { ...current, ...change });
  },
  delete: (id: string) => contents.delete(id),
  clear: () => contents.clear(),
};
