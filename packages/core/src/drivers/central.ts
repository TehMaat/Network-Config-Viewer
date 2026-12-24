// The access points with AOS 10 of a site of Aruba Central (#120), from the answers of its API. They
// have no controller and no virtual one: the site itself is what holds them, with the networks each
// one sends and the port of the switch it is on. The JSON is the one the app writes from the answers
// (input/central-api.ts).

import { normalizeMac } from '../model/names';
import type {
  AccessPoint,
  DeviceModel,
  Uplink,
  WifiSsid,
  WirelessController,
} from '../model/types';
import { emptyContext } from '../model/types';
import type { DriverInput } from './cisco';
import { JsonReader, type Doc } from './json-reader';

export function buildCentralModel(input: DriverInput): DeviceModel {
  return new CentralReader(input).read();
}

class CentralReader extends JsonReader {
  private readonly wireless: WirelessController = {
    platform: 'aruba-central',
    ssids: [],
    profiles: [],
    accessPoints: [],
  };
  private state: Doc | undefined;

  read(): DeviceModel {
    const root = this.parse();
    if (root) {
      this.used(root, 'centralApi');
      const [first, last] = this.linesOf(root);
      this.ctx.understood(first);
      this.ctx.understood(last);
      this.state = this.object(root['state']) ?? undefined;
      if (this.state) {
        const [from, to] = this.linesOf(this.state);
        for (let l = from; l <= to; l++) this.sectionOfLine.set(l, 'state');
        this.ignoredAll(this.state);
      }
      this.readCollections(root, new Set(), /^(?:id|type|clientCount)$/);
    }
    const points = this.array(this.state, 'site/aps');
    for (const d of points) this.readAccessPoint(d);
    this.readNetworks();
    const place = points.find((d) => this.str(d, 'siteName'));
    const hostname = this.input.hostname ?? this.str(place, 'siteName');
    return {
      vendor: 'hpe',
      os: 'aruba-central',
      ...(hostname ? { hostname } : {}),
      stack: [],
      interfaces: [],
      vlans: [],
      contexts: [emptyContext('default')],
      ...(place
        ? {
            location: { text: this.str(place, 'siteName')!, src: this.fieldSrc(place, 'siteName') },
          }
        : {}),
      wireless: this.wireless,
      features: this.wireless.accessPoints.length > 0 ? ['central-ap'] : [],
      references: this.ctx.references(),
      coverage: this.ctx.coverage((line) => this.sectionOfLine.get(line) ?? 'other'),
      warnings: [],
    };
  }

  private mac(d: Doc | undefined, key: string): string | undefined {
    const text = this.str(d, key);
    return text ? (normalizeMac(text) ?? undefined) : undefined;
  }

  private readAccessPoint(d: Doc) {
    this.used(d, 'serialNumber', 'macAddress', 'deviceName', 'model', 'firmwareVersion', 'ipv4');
    this.used(d, 'status', 'siteId', 'siteName');
    const mac = this.mac(d, 'macAddress');
    const serial = this.str(d, 'serialNumber') ?? mac ?? '';
    const [model, ip] = [this.str(d, 'model'), this.str(d, 'ipv4')];
    // "10.7.2.0_91234": the version and its build.
    const version = this.str(d, 'firmwareVersion')?.replace(/_.*/, '');
    const uplink = this.uplinkOf(serial);
    // What is off does not say its networks.
    const networks = this.networksOf(serial).map((w) => this.str(w, 'wlanName') ?? '');
    const ap: AccessPoint = {
      serial,
      name: this.str(d, 'deviceName') ?? mac ?? serial,
      ...(model ? { model } : {}),
      enabled: true,
      ...(mac ? { mac } : {}),
      ...(ip ? { ip } : {}),
      ...(version ? { version } : {}),
      ...(uplink ? { uplink } : {}),
      ssids: networks.filter(Boolean),
      src: this.docSrc(d),
    };
    this.wireless.accessPoints.push(ap);
  }

  /** The switch an access point is on, from the links of the topology: they go either way. */
  private uplinkOf(serial: string): Uplink | undefined {
    for (const site of this.array(this.state, 'site/topology')) {
      const devices = this.array(site, 'devices');
      for (const link of this.array(site, 'links')) {
        const [from, to] = [this.str(link, 'from'), this.str(link, 'to')];
        const above = from === serial ? to : to === serial ? from : undefined;
        const device = above && devices.find((x) => this.str(x, 'serial') === above);
        // Between two access points it is a mesh, and not a cable.
        if (!device || /access.?point|^ap$/i.test(this.str(device, 'type') ?? '')) continue;
        const [own] = this.array(link, from === serial ? 'fromPortList' : 'toPortList');
        const [there] = this.array(link, from === serial ? 'toPortList' : 'fromPortList');
        const [port, localPort] = [this.str(there, 'name'), this.str(own, 'name')];
        const name = this.str(device, 'name');
        this.used(link, 'from', 'to', 'fromPortList', 'toPortList');
        return {
          mac: this.mac(device, 'mac') ?? '',
          ...(name ? { device: name } : {}),
          ...(port ? { port } : {}),
          ...(localPort ? { localPort } : {}),
          src: this.docSrc(link),
        };
      }
    }
    return undefined;
  }

  private networksOf(serial: string): Doc[] {
    return (this.collections.get('wlans') ?? []).filter((d) => this.str(d, 'serial') === serial);
  }

  /** The networks, once each: every access point says its own. */
  private readNetworks() {
    const bySsid = new Map<string, Doc[]>();
    for (const d of this.collections.get('wlans') ?? []) {
      this.used(d, 'serial', 'wlanName', 'securityLevel', 'security', 'band', 'status', 'vlan');
      this.used(d, 'forwardMode');
      const name = this.str(d, 'wlanName');
      if (name) bySsid.set(name, [...(bySsid.get(name) ?? []), d]);
    }
    for (const [name, docs] of bySsid) {
      const [d] = docs;
      const level = this.str(d, 'securityLevel');
      const portal = level === 'Captive Portal';
      const security = portal
        ? 'captive'
        : level === 'Open'
          ? 'open'
          : (this.str(d, 'security') ?? level)?.toLowerCase();
      const vlans = [
        ...new Set(docs.flatMap((x) => (this.str(x, 'vlan') ?? '').match(/\d+/g) ?? [])),
      ].map(Number);
      const bands = (this.str(d, 'band') ?? '').split(/,\s*/).filter(Boolean);
      const ssid: WifiSsid = {
        name,
        ssid: name,
        ...(security ? { security } : {}),
        ...(vlans[0] ? { vlanId: vlans[0] } : {}),
        ...(vlans.length > 1 ? { otherVlans: vlans.slice(1) } : {}),
        // "OVERLAY": in a tunnel to a gateway, and not on the switch.
        localBridging: docs.some((x) => this.str(x, 'forwardMode') !== 'OVERLAY'),
        ...(docs.every((x) => this.str(x, 'status') === 'DISABLED') ? { disabled: true } : {}),
        ...(bands.length > 0 ? { band: bands.map((b) => b.replace(' ', '')).join(', ') } : {}),
        src: docs.flatMap((x) => this.docSrc(x)),
      };
      this.wireless.ssids.push(ssid);
    }
  }
}
