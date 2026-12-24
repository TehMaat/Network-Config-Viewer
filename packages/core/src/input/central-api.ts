// The answers about a site of Aruba Central (#120), as the server writes them: a log with the call
// after a prompt that has the name of the site, and the answer as it arrived. The access points with
// AOS 10 have no controller: only Central knows them all.
//
//   Stabilimento # GET /network-monitoring/v1/aps?limit=1000&filter=siteId%20eq%20%27500%27
//   {"items":[{"serialNumber":"…","deviceName":"AP-ST-01","model":"AP-635",…
//
// The app shows them in order: in "collections" the networks of each access point, and in "state" how
// the access points are now, what they are connected to and who is on them.

type Doc = Record<string, unknown>;

const CALL =
  /^([\w.-]+) # GET \/network-monitoring\/v1\/(aps(?:\/([\w-]+)\/wlans)?|topology(?=\/)|clients(?=\?))(?:[/?]\S*)?$/;

/** What says how things are now, in this order. */
export const CENTRAL_STATE = ['site/aps', 'site/topology', 'site/clients'] as const;

const record = (value: unknown): Doc | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Doc) : null;

export const looksLikeCentralApi = (text: string): boolean => {
  const end = text.indexOf('\n');
  return end > 0 && end < 1000 && CALL.test(text.slice(0, end).trimEnd());
};

/** The text the app shows for the answers, or null when there is nothing to read in them. */
export function renderCentralApi(text: string): string | null {
  const wlans: Doc[] = [];
  const state: Record<string, Doc[]> = Object.fromEntries(CENTRAL_STATE.map((k) => [k, []]));
  let name = '';
  let call: RegExpExecArray | null = null;
  let body: string[] = [];
  const end = () => {
    if (!call) return;
    const [, prompt, path, serial] = call;
    const docs = documents(body.join('\n'));
    if (!docs) return;
    name ||= prompt!;
    if (serial) wlans.push(...docs.map((d) => ({ serial, ...d })));
    else state[`site/${path!}`]!.push(...docs);
  };
  for (const line of text.split(/\r?\n/)) {
    const next = CALL.exec(line);
    if (next) {
      end();
      call = next;
      body = [];
    } else body.push(line);
  }
  end();
  if (!name) return null;
  return `${JSON.stringify({ centralApi: { name }, collections: { wlans }, state }, null, 2)}\n`;
}

/** The documents of an answer: a page in "items", or one thing alone. */
function documents(text: string): Doc[] | null {
  let own: Doc | null;
  try {
    own = record(JSON.parse(text));
  } catch {
    return null;
  }
  if (!own) return null;
  const { items } = own;
  if (Array.isArray(items)) return (items as unknown[]).map(record).filter((d) => d !== null);
  return Object.keys(own).length > 0 ? [own] : null;
}
