// The answers of a UniFi Network application read with its API (#114), as the server writes them: a
// log with the call after a prompt that has the name of the gateway and the one of the site, and
// the answer as it arrived, on one line.
//
//   UCG-BR11 (Filiale 11) # GET /proxy/network/api/s/default/rest/networkconf
//   {"meta":{"rc":"ok"},"data":[{"_id":"…","name":"Default",…
//
// The answers have the documents of the backup, with the same names (input/unifi.ts), so the app
// shows them in the same form. The devices also say how they are now: that goes apart, in "state",
// with the clients, so that "collections" is only configuration.

type Doc = Record<string, unknown>;

const CALL =
  /^([\w.-]+) \((.*)\) # GET \S*?\/(?:api\/s|v2\/api\/site)\/([\w-]+)\/([a-z]+\/?[a-z]*(?:-[a-z]+)*)$/;

/** The answers whose name is not the one of the collection. */
const COLLECTIONS: Record<string, string> = {
  'stat/device': 'device',
  'firewall/zone': 'firewall_zone',
  'firewall-policies': 'firewall_policy',
};

/**
 * What the answer for a device has of its configuration; the rest is its state. The names are those
 * of the backup and of the public libraries, to be checked on real controllers.
 */
const CONFIG = new Set(
  `_id site_id mac serial type model name version ip adopted disabled config_network mgmt_network_id
  last_uplink port_overrides ethernet_overrides outlet_overrides radio_table wlan_overrides
  dot1x_portctrl_enabled dot1x_fallback_networkconf_id flowctrl_enabled jumboframe_enabled
  stp_priority stp_version switch_vlan_enabled gateway_vrrp_mode gateway_vrrp_priority led_override
  led_override_color led_override_color_brightness bandsteering_mode radiusprofile_id poe_mode
  snmp_contact snmp_location mesh_sta_vap_enabled outdoor_mode_override loopback_override
  lowpfmode_override`.split(/\s+/),
);
/** Which device a state is of. */
const IDENTITY = ['site_id', 'mac', 'serial', 'name', 'ip'];

const record = (value: unknown): Doc | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Doc) : null;

export const looksLikeUnifiApi = (text: string): boolean => {
  const end = text.indexOf('\n');
  return end > 0 && end < 1000 && CALL.test(text.slice(0, end).trimEnd());
};

/** The text the app shows for the answers, or null when there is nothing to read in them. */
export function renderUnifiApi(text: string): string | null {
  const answers: { site: string; path: string; docs: Doc[] }[] = [];
  const sites = new Map<string, string>();
  let name = '';
  let call: RegExpExecArray | null = null;
  let body: string[] = [];
  const end = () => {
    if (!call) return;
    const docs = documents(body.join('\n'));
    if (docs) {
      name ||= call[1]!;
      sites.set(call[3]!, call[2]!);
      answers.push({ site: call[3]!, path: call[4]!, docs });
    }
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
  if (answers.length === 0) return null;

  // The site of an answer is in its call: not every document has it.
  const ids = new Map<string, string>();
  for (const { site, docs } of answers) {
    const id = docs.find((d) => typeof d['site_id'] === 'string')?.['site_id'];
    if (typeof id === 'string' && !ids.has(site)) ids.set(site, id);
  }
  const idOf = (site: string) => ids.get(site) ?? site;
  let version: unknown;
  const collections: Record<string, Doc[]> = {
    site: [...sites].map(([site, desc]) => ({ _id: idOf(site), name: site, desc })),
  };
  const devices: Doc[] = [];
  const clients: Doc[] = [];
  for (const { site, path, docs } of answers) {
    const own = docs.map((d) => ('site_id' in d ? d : { ...d, site_id: idOf(site) }));
    if (path === 'stat/sysinfo') version ??= docs[0]?.['version'];
    else if (path === 'stat/sta') clients.push(...own);
    else {
      const collection = COLLECTIONS[path] ?? path.replace(/^rest\//, '');
      const configured =
        path === 'stat/device' ? own.map((d) => pick(d, (key) => CONFIG.has(key))) : own;
      (collections[collection] ??= []).push(...configured);
    }
    if (path === 'stat/device') {
      for (const d of own) {
        devices.push({
          ...pick(d, (key) => IDENTITY.includes(key)),
          ...pick(d, (key) => !CONFIG.has(key)),
        });
      }
    }
  }
  const head = { ...(typeof version === 'string' ? { version } : {}), name };
  const state = { device: devices, client: clients };
  return `${JSON.stringify({ unifiApi: head, collections, state }, null, 2)}\n`;
}

const pick = (doc: Doc, keep: (key: string) => boolean): Doc =>
  Object.fromEntries(Object.entries(doc).filter(([key]) => keep(key)));

/** The documents of an answer: in "data", or the list itself. */
function documents(text: string): Doc[] | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const list: unknown = Array.isArray(value) ? value : record(value)?.['data'];
  if (!Array.isArray(list)) return null;
  return (list as unknown[]).map(record).filter((d) => d !== null);
}
