// Reads the devices of HPE Aruba Networking Central (#120) with the API of the new Central, official
// and with a specification. As with the other devices, the calls are these and no others: a GET each,
// plus the one that gives a token for two hours and the one that has a device run its show commands,
// which are those typed over SSH (commands.ts).
//
// A switch and a cluster of Instant access points are a log of their own, as if somebody had typed
// the commands. The access points with AOS 10 have no configuration of their own to read: those of a
// site are a log together, with every answer as it arrived.

import { recipeOf, namesOf, stepsOf, type SshKind, type Step } from './commands.js';
import { CENTRAL_CLOUD, type Device } from './devices.js';
import { Api, type ApiAnswer } from './https.js';
import { freeName, Log, pacer, parse, parseAny, plain, record, string, type Json } from './log.js';
import type { Keep } from './read.js';
import { chosenSites, type Site } from './sites.js';
import { LiveError, REFUSED, TIMES, type Credentials, type LiveOptions } from './ssh.js';

const MONITORING = '/network-monitoring/v1';
const TROUBLESHOOTING = '/network-troubleshooting/v1';

/** What a call is of, "{site}" or "{device}", comes from the answers before it. */
export const CENTRAL_CALLS = {
  /** On its own host: the secret goes there and nowhere else. */
  token: '/as/token.oauth2',
  /** Of the whole account, to know what there is: they are not kept. */
  devices: `${MONITORING}/devices?limit=1000`,
  switches: `${MONITORING}/switches?limit=1000`,
  clusters: `${MONITORING}/swarms?limit=1000`,
  /** Of a site with access points with AOS 10, and in its log. */
  site: [
    `${MONITORING}/aps?limit=1000&filter=siteId%20eq%20%27{site}%27`,
    `${MONITORING}/topology/{site}`,
    `${MONITORING}/clients?limit=1000&site-id={site}`,
  ],
  accessPoint: `${MONITORING}/aps/{device}/wlans?limit=1000`,
  /** What a CX lets run: a closed list. */
  allowed: `${TROUBLESHOOTING}/{family}/{device}/show-commands`,
  run: `${TROUBLESHOOTING}/{family}/{device}/showCommands`,
  result: `${TROUBLESHOOTING}/{family}/{device}/showCommands/async-operations/{task}`,
} as const;

/** The recipe of each family of the paths. */
const FAMILIES = { cx: 'aos-cx', 'aos-s': 'arubaos-switch', aps: 'aruba-instant' } as const;
type Family = keyof typeof FAMILIES;

/** The most commands that a call takes. */
const COMMANDS = 20;
const PAGES = 200;
/** The devices that are read together. */
const TOGETHER = 4;
/** An account can have hundreds of devices, and each one takes a while. */
const LONGEST = 60 * 60_000;

/** The pieces of the paths: the IDs come from the answers. */
const PIECE = /^\w[\w-]{0,99}$/;

interface Answer {
  path: string;
  body: Buffer;
}

export async function readCentral(
  target: Device,
  { user, password }: Credentials,
  options: LiveOptions,
  keep: Keep,
): Promise<string[]> {
  const central = new Central(target, options);
  await central.login(user, password);

  const devices = await central.must(CENTRAL_CALLS.devices);
  const sites = new Map<string, Site>();
  for (const d of devices) {
    const name = string(d.siteId);
    if (PIECE.test(name)) sites.set(name, { name, label: plain(string(d.siteName)) || name });
  }
  const chosen = new Set(
    target.site ? chosenSites([...sites.values()], target.site).map((s) => s.name) : [],
  );
  // Without a site to read, also what is in none.
  const wanted = (d: Json) => !target.site || chosen.has(string(d.siteId));
  const mine = devices.filter(wanted);
  const ofType = (type: string) => mine.filter((d) => string(d.deviceType) === type);
  const labelOf = (d: Json) =>
    plain(string(d.deviceName) || string(d.clusterName)) || string(d.serialNumber);

  const refused: string[] = [];
  // Central has no commands for what is off, and the app no reader for the gateways.
  for (const d of mine) {
    if (string(d.deviceType) === 'GATEWAY') refused.push(`${labelOf(d)}: GATEWAY`);
    else if (!online(d)) refused.push(`${labelOf(d)}: ${string(d.status) || 'OFFLINE'}`);
  }

  const names = new Set<string>();
  const jobs: (() => Promise<void>)[] = [];
  const shows = (family: Family, id: string, label: string) =>
    jobs.push(async () => {
      const log = await central.shows(family, id, label, names, refused);
      if (log) await keep(log.file());
    });

  if (ofType('SWITCH').length > 0) {
    const once = new Set<string>();
    for (const d of (await central.must(CENTRAL_CALLS.switches)).filter(wanted)) {
      // A stack is one switch, and its commands run with its own ID.
      const id = string(d.stackId) || string(d.serialNumber);
      if (!online(d) || once.has(id)) continue;
      once.add(id);
      shows(isCx(d) ? 'cx' : 'aos-s', id, labelOf(d));
    }
  }
  const points = ofType('ACCESS_POINT').filter(online);
  if (points.some((d) => !isAos10(d))) {
    for (const cluster of (await central.must(CENTRAL_CALLS.clusters)).filter(wanted)) {
      if (isAos10(cluster)) continue;
      const conductor = string(cluster.conductorSerialNumber);
      if (!points.some((d) => string(d.serialNumber) === conductor)) continue;
      const label = plain(string(cluster.clusterName) || string(cluster.conductorDeviceName));
      shows('aps', conductor, label || conductor);
    }
  }
  for (const [id, { label }] of sites) {
    const own = points.filter((d) => string(d.siteId) === id && isAos10(d));
    if (own.length === 0) continue;
    jobs.push(async () => {
      const log = await central.site(id, label, own, names, refused);
      if (log) await keep(log.file());
    });
  }
  // Only a site has the calls that say how they are connected.
  for (const d of points) if (isAos10(d) && !sites.has(string(d.siteId))) refused.push(labelOf(d));

  if (jobs.length === 0) throw new LiveError('api-refused');
  central.expect(jobs.length * 4);
  const one = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await job();
  };
  // What fails stops the others too: what is already read is kept.
  await Promise.all(
    Array.from({ length: TOGETHER }, () =>
      one().catch((error: unknown) => {
        jobs.length = 0;
        central.stop();
        throw error;
      }),
    ),
  );
  if (names.size === 0) throw new LiveError('api-refused');
  return refused;
}

const online = (d: Json) => string(d.status).toUpperCase() === 'ONLINE';
/** "10.7.2.0_91234", and not the "8.10.0.6_…" of Instant. */
const isAos10 = (d: Json) => /^\D*10\./.test(string(d.firmwareVersion));
/** "FL.10.13.1000" and not "WC.16.11.0021", when nothing says it. */
const isCx = (d: Json) => {
  const type = string(d.switchType).toLowerCase();
  return type === 'cx' || (type !== 'pvos' && /^\D*10\./.test(string(d.firmwareVersion)));
};

/** The API, with its token and its pace. */
class Central {
  private api!: Api;
  private headers: Record<string, string> = {};
  private readonly stopping = new AbortController();
  private readonly options: LiveOptions;
  private readonly turn: () => Promise<void>;
  /** Between a question and the next, while a device runs its commands. */
  private readonly poll: number;
  /** How long a device can take. */
  private readonly patience: number;
  private done = 0;
  private total = 3;

  constructor(
    private readonly target: Device,
    options: LiveOptions,
  ) {
    const times = { ...TIMES, total: LONGEST, ...options.times };
    const signal = options.signal
      ? AbortSignal.any([options.signal, this.stopping.signal])
      : this.stopping.signal;
    this.options = { ...options, times, signal };
    this.turn = pacer(times.pace);
    this.poll = times.settle * 5;
    this.patience = times.silence * 3;
  }

  /** The secret goes to the host of the tokens, and the token to the one of Central. */
  async login(id: string, secret: string): Promise<void> {
    const { token: host, port } = CENTRAL_CLOUD;
    const sso = await Api.open({ host, port, cloud: true }, this.options);
    this.api = await Api.open({ host: this.target.host, port, cloud: true }, this.options);
    const { status, body } = await sso.send({
      method: 'POST',
      path: CENTRAL_CALLS.token,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: id,
        client_secret: secret,
      }).toString(),
    });
    if (status === 429) throw new LiveError('too-many-requests');
    const token = string(parse(body)?.access_token);
    if (status !== 200 || !token) {
      const refused = [400, 401, 403].includes(status);
      throw new LiveError(refused ? 'application-refused' : 'no-api');
    }
    this.headers = { Authorization: `Bearer ${token}` };
  }

  stop(): void {
    this.stopping.abort();
  }

  /** More calls than were known of. */
  expect(calls: number): void {
    this.total = Math.max(this.total, this.done) + calls;
  }

  /** A list that has to be there: without it there is nothing to read. */
  async must(path: string): Promise<Json[]> {
    const got = await this.all(path);
    if (!got) throw new LiveError('api-refused');
    return got.items;
  }

  /** All the pages of a call, or null when it is refused. */
  private async all(path: string): Promise<{ answers: Answer[]; items: Json[] } | null> {
    const answers: Answer[] = [];
    const items: Json[] = [];
    let page = path;
    for (let n = 0; n < PAGES; n++) {
      const { status, body } = await this.get(page);
      // The token has gone while it was reading: the rest would be refused as well.
      if (status === 401 && this.done > 1) throw new LiveError('closed');
      const value = status === 200 ? parse(body) : null;
      if (!value) return null;
      answers.push({ path: page, body });
      const rows = Array.isArray(value.items) ? value.items : [];
      items.push(...rows.map(record));
      const next = String(value.next ?? '');
      if (rows.length === 0 || !/^\d{1,9}$/.test(next)) break;
      page = `${path}&next=${next}`;
    }
    return { answers, items };
  }

  private async get(path: string, shown = path): Promise<ApiAnswer> {
    await this.turn();
    this.options.progress?.(`GET ${shown}`, this.done, Math.max(this.total, this.done + 1));
    const answer = await this.api.get(path, this.headers);
    this.done++;
    return answer;
  }

  /** The access points of a site that have no configuration of their own. */
  async site(
    site: string,
    label: string,
    points: readonly Json[],
    names: Set<string>,
    refused: string[],
  ): Promise<Log | null> {
    const answers: Answer[] = [];
    const ask = async (path: string, about = label) => {
      const got = await this.all(path);
      if (got) answers.push(...got.answers);
      else refused.push(`${about}: ${path.replace(/\?.*/, '').slice(MONITORING.length + 1)}`);
    };
    this.expect(points.length);
    for (const call of CENTRAL_CALLS.site) await ask(call.replace('{site}', site));
    if (answers.length === 0) return null;
    for (const d of points) {
      const serial = string(d.serialNumber);
      if (PIECE.test(serial)) await ask(CENTRAL_CALLS.accessPoint.replace('{device}', serial));
    }
    const log = new Log(freeName(label, names));
    for (const { path, body } of answers) log.add(null, `GET ${path}`, body);
    return log;
  }

  /** Has a device run the commands of its recipe, and writes them as they would be typed. */
  async shows(
    family: Family,
    device: string,
    label: string,
    names: Set<string>,
    refused: string[],
  ): Promise<Log | null> {
    if (!PIECE.test(device)) return null;
    const kind: SshKind = FAMILIES[family];
    const of = (call: string) => call.replace('{family}', family).replace('{device}', device);
    const allowed = family === 'cx' ? await this.allowed(of(CENTRAL_CALLS.allowed)) : null;
    const steps: { step: Step; names: readonly string[] }[] = [];
    for (const step of stepsOf(kind)) {
      const own = namesOf(step).filter((name) => !allowed || allowed.has(name));
      if (own.length > 0) steps.push({ step, names: own });
      else refused.push(`${label}: ${namesOf(step)[0]!}`);
    }
    const commands = steps.flatMap((s) => s.names);
    const outputs = new Map<string, string>();
    for (let n = 0; n < commands.length; n += COMMANDS) {
      const got = await this.run(of, commands.slice(n, n + COMMANDS));
      for (const [command, output] of got ?? []) outputs.set(command, output);
    }
    if (outputs.size === 0) {
      refused.push(`${label}: show`);
      return null;
    }
    const log = new Log(freeName(label, names));
    for (const { step, names: own } of steps) {
      // With more than one name, the first that the device knows.
      const command = own.find((c) => outputs.has(c) && !isRefused(outputs.get(c)!));
      if (!command) refused.push(`${label}: ${own[0]!}`);
      else if (outputs.get(command)!.trim()) log.typed(command, outputs.get(command)!);
      // An empty configuration is one that was not given.
      else if (step === recipeOf(kind).config) refused.push(`${label}: ${command}`);
    }
    return log;
  }

  /** The commands of the closed list, or null when it is not given: then all are tried. */
  private async allowed(path: string): Promise<Set<string> | null> {
    const { status, body } = await this.get(path);
    const value = status === 200 ? parseAny(body) : null;
    // A list of categories; also inside "items", as the other lists.
    const inside = record(value).items;
    const list = Array.isArray(value) ? value : Array.isArray(inside) ? inside : [];
    const commands = list.flatMap((category) => {
      const own = record(category).commands;
      return Array.isArray(own) ? own.map((c) => string(record(c).command)) : [];
    });
    return commands.length > 0
      ? new Set(commands.map((c) => c.trim().replace(/\s+/g, ' ').toLowerCase()))
      : null;
  }

  /** What each command wrote, or null when the device did not run them. */
  private async run(
    of: (call: string) => string,
    commands: readonly string[],
  ): Promise<[string, string][] | null> {
    await this.turn();
    const path = of(CENTRAL_CALLS.run);
    this.options.progress?.(commands[0]!, this.done, Math.max(this.total, this.done + 1));
    const started = await this.api.send({
      method: 'POST',
      path,
      headers: this.headers,
      body: JSON.stringify({ commands }),
    });
    this.done++;
    if (started.status === 401) throw new LiveError('closed');
    if (started.status === 429) throw new LiveError('too-many-requests');
    // The place of the answer is made again here: only its ID is taken.
    const task = string(parse(started.body)?.location).split('/').at(-1) ?? '';
    if (started.status !== 202 || !PIECE.test(task)) return null;
    const result = of(CENTRAL_CALLS.result).replace('{task}', task);
    for (const until = Date.now() + this.patience; Date.now() < until;) {
      await this.pause(this.poll);
      const { status, body } = await this.get(result, `${path} (${commands.length})`);
      if (status === 401) throw new LiveError('closed');
      const answer = status === 200 ? parse(body) : null;
      if (!answer || answer.status === 'FAILED') return null;
      if (answer.status !== 'COMPLETED') {
        // A question more is not a step more.
        this.done--;
        continue;
      }
      const { results } = record(answer.output);
      return (Array.isArray(results) ? results : []).map((r, n) => [
        string(record(r).command) || commands[n]!,
        string(record(r).output),
      ]);
    }
    return null;
  }

  private pause(ms: number): Promise<void> {
    const { signal } = this.options;
    return new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(new LiveError('stopped'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', stop);
        resolve();
      }, ms);
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop, { once: true });
    });
  }
}

/** The answer of a device to a command it does not have, after what an access point writes above. */
const isRefused = (output: string) =>
  REFUSED.test(
    output
      .trimStart()
      .replace(/^## Command:.*\r?\n=+\r?\n/, '')
      .slice(0, 400),
  );
