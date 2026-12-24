// Who has a client open (#106): the page asks for its state every few seconds, and who has asked
// a moment ago is there. Only in memory.

import type { User } from './users.js';

/** Three times the interval of the page: a call lost on the way is not someone who left. */
const THERE = 45 * 1000;

export class Presence {
  private readonly clients = new Map<string, Map<string, { name: string; at: number }>>();

  constructor(private readonly now: () => number = Date.now) {}

  /** This user has the client open: gives the names of the others who have it too. */
  seen(client: string, user: Pick<User, 'id' | 'name'>): string[] {
    const time = this.now();
    for (const [id, people] of this.clients) {
      for (const [key, person] of people) if (time - person.at > THERE) people.delete(key);
      if (people.size === 0) this.clients.delete(id);
    }
    const people = this.clients.get(client) ?? new Map<string, { name: string; at: number }>();
    people.set(user.id, { name: user.name, at: time });
    this.clients.set(client, people);
    return [...people]
      .filter(([id]) => id !== user.id)
      .map(([, person]) => person.name)
      .sort();
  }
}
