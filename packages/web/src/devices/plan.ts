// In which order the devices are read (#108): the wrong password must not lock the account on
// every device of the client.

/** A name or an address: the same rule of the server, which checks it again. */
export const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9.:-]*[a-z0-9])?$/i;

/** Errors after which nobody else should try the same credentials. */
const REFUSED = new Set(['login-refused', 'enable-refused']);
const TOGETHER = 4;

export interface Planned {
  id: string;
  /** The key of the host is confirmed: only then a password is sent. */
  known: boolean;
  /** Its credentials are of nobody else (the token of an API): they say nothing of the others. */
  own?: boolean;
}

/**
 * Reads the devices: those not known yet together, because they only show their key; the others
 * one at a time until one lets in, then a few together. After a refusal no other one is tried;
 * those with credentials of their own go with the first ones.
 * "read" gives back the error, or null.
 */
export async function readInOrder(
  devices: readonly Planned[],
  read: (id: string) => Promise<string | null>,
  skip: (id: string) => void,
): Promise<void> {
  let proven = false;
  let refused = false;
  const queue = devices.filter((d) => d.known && !d.own).map((d) => d.id);
  const fresh = devices.filter((d) => !d.known || d.own).map((d) => d.id);
  const one = async (id: string) => {
    if (refused) return skip(id);
    const error = await read(id);
    if (error === null) proven = true;
    else if (REFUSED.has(error)) refused = true;
  };
  const worker = async (list: string[], next: (id: string) => Promise<unknown>) => {
    for (let id = list.shift(); id !== undefined; id = list.shift()) await next(id);
  };
  const several = (list: string[], next: (id: string) => Promise<unknown>) =>
    Promise.all(Array.from({ length: TOGETHER }, () => worker(list, next)));
  const known = async () => {
    while (!proven && queue.length > 0) await one(queue.shift()!);
    await several(queue, one);
  };
  await Promise.all([several(fresh, read), known()]);
}
