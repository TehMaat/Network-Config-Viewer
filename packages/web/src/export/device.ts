// The sheets of the Excel file of a device (#10): one for every view, with the same columns
// and the same words as the tables of the app. Values only: no formatting is needed to read
// them, and nothing is changed in the configuration.

import {
  isAbout,
  accessPointsOf,
  type Manager,
  aclHitsOf,
  configRoutes,
  hasMacTable,
  isFirewall,
  policyHitsOf,
  portLive,
  shortInterfaceName,
  ssidsOf,
  tunnelLive,
  vlanNameFromState,
  vlanUsage,
  type DeviceModel,
  type DeviceState,
  type FirewallPolicy,
  type Interface,
  type LogicalContext,
  type ModelWarningCode,
  type PolicyHits,
} from '@ncv/core';
import type { TFunction } from 'i18next';
import { mappingText, scopeText } from '../views/ManagerView';
import { natRows } from '../views/NatView';
import { OBJECT_KINDS, objectRows } from '../views/ObjectsView';
import {
  bindingText,
  formatAddress,
  formatPorts,
  formatRoutePrefix,
  shortList,
  vlanText,
} from '../views/values';
import { vlanSsids } from '../views/VlansView';
import { apStatusText, apUplinkText, ssidOptions, ssidTraffic, ssidVlanText } from '../views/wifi';
import type { Sheet } from './xlsx';

const ip = (i: Interface) => i.ipv4.map((a) => `${a.ip}/${a.prefix}`).join(' ');
const names = (list: readonly string[]) => list.map(shortInterfaceName).join(', ');

/** Every sheet of a device: those of a switch, or those of a FortiGate for every VDOM. */
export function deviceSheets(model: DeviceModel, state: DeviceState | null, t: TFunction): Sheet[] {
  if (model.manager) return managerSheets(model, model.manager, t);
  // A site of Aruba Central (#120) has only its access points.
  if (model.os === 'aruba-central') return clusterSheets(model, state, t);
  return isFirewall(model) ? firewallSheets(model, state, t) : switchSheets(model, state, t);
}

function switchSheets(model: DeviceModel, state: DeviceState | null, t: TFunction): Sheet[] {
  const context = model.contexts[0]!;
  const live = state !== null && state.ports.length > 0;
  const macs = hasMacTable(state);
  const sheets: Sheet[] = [
    {
      name: t('export.sheet.ports'),
      columns: [
        t('ports.col.port'),
        t('ports.col.description'),
        t('ports.col.state'),
        t('ports.col.mode'),
        t('ports.col.vlan'),
        t('ports.col.voice'),
        t('ports.col.lag'),
        t('ports.col.poe'),
        t('ports.col.dot1x'),
        t('ports.col.ip'),
        ...(live ? [t('ports.col.live')] : []),
        ...(macs ? [t('ports.col.macs')] : []),
      ],
      rows: model.interfaces.map((i) => {
        const l = portLive(i, state);
        return [
          shortInterfaceName(i.name),
          i.description,
          i.shutdown ? t('ports.state.down') : t('ports.state.up'),
          i.switchport ? t(`ports.mode.${i.switchport.mode}`) : t(`ports.kind.${i.kind}`),
          vlanText(i, t),
          i.switchport?.voiceVlan,
          i.lag ? shortInterfaceName(i.lag.group) : names(i.members ?? []),
          i.poe?.mode,
          i.dot1x
            ? [i.dot1x.dot1x ? '802.1X' : '', i.dot1x.mab ? 'MAB' : ''].filter(Boolean).join(' + ')
            : '',
          ip(i) || (i.dhcpClient ? 'DHCP' : ''),
          ...(live ? [l.status?.statusText] : []),
          ...(macs ? [l.noMac ? t('ports.live.noMacShort') : l.macs.length || ''] : []),
        ];
      }),
    },
    {
      name: t('export.sheet.vlans'),
      columns: [
        t('vlans.col.id'),
        t('vlans.col.name'),
        t('vlans.col.gateway'),
        t('vlans.role.access'),
        t('vlans.role.voice'),
        t('vlans.role.untagged'),
        t('vlans.role.tagged'),
        ...(model.wireless ? [t('wifi.col.ssids')] : []),
      ],
      rows: vlanUsage(model).map((u) => [
        u.vlan.id,
        u.vlan.name ?? vlanNameFromState(u.vlan.id, state),
        [...u.gateways.map((g) => `${g.ip}/${g.prefix}`), ...u.virtual.map((v) => `VIP ${v}`)].join(
          ' ',
        ),
        shortList(u.ports.access, Infinity),
        shortList(u.ports.voice, Infinity),
        shortList(u.ports.untagged, Infinity),
        shortList(u.ports.tagged, Infinity),
        ...(model.wireless ? [vlanSsids(model, u.vlan.id)] : []),
      ]),
    },
  ];
  if (model.pair) {
    // The LAGs across the two switches of a pair (#77), with what the shows say of them.
    const lags = state?.pair?.lags;
    sheets.push({
      name: t('export.sheet.pair', { context: model.pair.kind }),
      columns: [
        t('pair.col.id', { context: model.pair.kind }),
        t('ports.col.port'),
        t('ports.col.description'),
        t('ports.detail.members'),
        t('ports.col.vlan'),
        ...(lags ? [t('ports.col.live')] : []),
      ],
      rows: model.interfaces
        .filter((i) => i.mclag || i.trunkRole === 'icl')
        .map((i) => [
          i.mclag?.id ?? t('ports.detail.peerLink', { context: model.pair!.kind }),
          shortInterfaceName(i.name),
          i.description,
          names(i.members ?? []),
          vlanText(i, t),
          ...(lags ? [lags.find((l) => l.id === i.mclag?.id)?.statusText ?? ''] : []),
        ]),
    });
  }
  if (model.wireless) sheets.push(...clusterSheets(model, state, t));
  if (context.acls.length > 0) {
    // The matches of the entries, when "show ip access-lists" is loaded (#44).
    const counted = (state?.aclHits.length ?? 0) > 0;
    sheets.push({
      name: t('export.sheet.acls'),
      about: 'rules',
      columns: [
        t('acls.col.name'),
        t('acls.col.type'),
        t('acls.col.applied'),
        t('acls.col.seq'),
        t('acls.col.action'),
        t('acls.col.protocol'),
        t('acls.col.source'),
        t('acls.col.sourcePort'),
        t('acls.col.destination'),
        t('acls.col.destinationPort'),
        t('acls.col.options'),
        ...(counted ? [t('hits.colMatches')] : []),
      ],
      rows: context.acls.flatMap((acl) => {
        const hits = aclHitsOf(state, acl);
        const head = [
          acl.name,
          t(`acls.type.${acl.type}`),
          acl.bindings.map((b) => bindingText(b, t)).join(', ') || t('acls.notApplied'),
        ];
        if (acl.entries.length === 0) return [head];
        return acl.entries.map((e) => [
          ...head,
          e.seq,
          e.action,
          e.protocol?.replace(/^object-group:/, ''),
          formatAddress(e.source),
          formatPorts(e.sourcePort),
          formatAddress(e.destination),
          formatPorts(e.destinationPort),
          [...(e.services ?? []), ...e.options].join(' '),
          ...(counted ? [hits.get(e)?.matches ?? ''] : []),
        ]);
      }),
    });
  }
  sheets.push(routesSheet(model, context, t, ''));
  const liveRoutes = liveRoutesSheet(state, context, t, '');
  if (liveRoutes) sheets.push(liveRoutes);
  if (macs) {
    sheets.push({
      name: t('export.sheet.macs'),
      about: 'live',
      columns: [
        t('ports.col.port'),
        t('ports.col.description'),
        'MAC',
        'VLAN',
        t('export.col.macType'),
        'IP',
      ],
      rows: model.interfaces.flatMap((i) =>
        portLive(i, state).macs.map((m) => [
          shortInterfaceName(i.name),
          i.description,
          m.mac,
          m.vlan,
          t(`ports.macType.${m.type}`),
          m.arp.map((a) => a.ip).join(', '),
        ]),
      ),
    });
  }
  return sheets;
}

/** The SSIDs, the access points and the clients of an Aruba Instant cluster (#85) or of a site (#120). */
function clusterSheets(model: DeviceModel, state: DeviceState | null, t: TFunction): Sheet[] {
  const central = model.os === 'aruba-central';
  const aps = accessPointsOf(model, state);
  const seen = (state?.accessPoints.length ?? 0) > 0;
  const sheets: Sheet[] = [
    {
      name: t('export.sheet.ssids'),
      columns: [
        t('wifi.col.ssid'),
        t('wifi.col.name'),
        t('wifi.col.enabled'),
        t('wifi.col.usage'),
        t('wifi.col.security'),
        t('wifi.col.radius'),
        t('wifi.col.vlan'),
        t('wifi.col.band'),
        central ? t('wifi.col.bridging') : t('wifi.col.zone'),
        t('wifi.col.options'),
      ],
      rows: (model.wireless?.ssids ?? []).map((s) => [
        s.ssid,
        s.name,
        s.disabled ? t('map.value.no') : t('map.value.yes'),
        s.usage,
        s.security,
        s.radiusServer,
        ssidVlanText(s, t),
        s.band,
        central ? ssidTraffic(s, t) : s.zones?.join(', '),
        ssidOptions(s, t),
      ]),
    },
    {
      name: t('export.sheet.accessPoints'),
      columns: [
        t('wifi.col.ap'),
        'MAC',
        t('managed.col.model'),
        t('managed.col.serial'),
        t('managed.col.address'),
        central ? t('wifi.col.uplink') : t('wifi.col.zone'),
        t('wifi.col.ssids'),
        ...(seen ? [t('managed.col.status'), t('wifi.col.clients'), t('wifi.col.channels')] : []),
      ],
      rows: aps.map((ap) => [
        ap.name,
        ap.mac,
        ap.model,
        ap.serial,
        ap.ip,
        central ? apUplinkText(ap) : ap.zone,
        ssidsOf(model, ap)
          .map((s) => s.ssid)
          .join(', '),
        ...(seen
          ? [
              central && !ap.live ? t('wifi.status.absentUnifi') : apStatusText(ap, t),
              ap.live?.clients,
              ap.live?.channels.join(', '),
            ]
          : []),
      ]),
    },
  ];
  if (state && state.wifiClients.length > 0)
    sheets.push({
      name: t('export.sheet.wifiClients'),
      about: 'live',
      columns: [
        'MAC',
        t('wifi.col.client'),
        'IP',
        t('wifi.col.system'),
        t('wifi.col.ssid'),
        t('wifi.col.ap'),
        t('wifi.col.channel'),
        t('wifi.col.role'),
        t('wifi.col.signal'),
      ],
      rows: state.wifiClients.map((c) => [
        c.mac,
        c.name,
        c.ip,
        c.system,
        c.network,
        c.accessPoint,
        c.channel,
        c.role,
        c.signal,
      ]),
    });
  return sheets;
}

/** A FortiManager (#112): what it manages, then the policies and the objects of its packages. */
function managerSheets(model: DeviceModel, manager: Manager, t: TFunction): Sheet[] {
  const sheets: Sheet[] = [
    {
      name: t('manager.devices'),
      columns: [
        t('manager.col.name'),
        t('manager.col.model'),
        t('manager.col.version'),
        t('manager.col.serial'),
        t('manager.col.address'),
        t('manager.col.connection'),
        t('manager.col.config'),
      ],
      rows: manager.devices.map((d) => [
        d.name,
        d.platform,
        d.version,
        d.serial,
        d.ip,
        d.connected === undefined ? '' : t(d.connected ? 'manager.up' : 'manager.down'),
        d.configStatus && t(`manager.config.${d.configStatus}`, { defaultValue: d.configStatus }),
      ]),
    },
    {
      name: t('manager.packages'),
      columns: [
        t('manager.col.package'),
        t('manager.col.installedOn'),
        t('manager.centralNat'),
        t('manager.policyBased'),
      ],
      rows: manager.packages.map((p) => [
        p.name,
        scopeText(p.installedOn),
        p.centralNat ? 'x' : '',
        p.policyBased ? 'x' : '',
      ]),
    },
    {
      name: t('manager.templates'),
      columns: [
        t('manager.col.name'),
        t('manager.col.kind'),
        t('manager.col.installedOn'),
        t('manager.col.members'),
        t('manager.col.description'),
      ],
      rows: manager.templates.map((x) => [
        x.name,
        t(`manager.template.${x.kind}`),
        scopeText(x.installedOn),
        (x.members ?? []).join(', '),
        x.description,
      ]),
    },
    {
      name: t('manager.interfaces'),
      columns: [t('manager.col.name'), t('manager.col.default'), t('manager.col.perDevice')],
      rows: manager.interfaces.map((i) => [i.name, i.default, mappingText(i)]),
    },
    {
      name: t('manager.values'),
      columns: [t('manager.col.object'), t('manager.col.device'), t('manager.col.value')],
      rows: manager.values.map((v) => [v.name, scopeText([v]), v.value]),
    },
  ].filter((sheet) => sheet.rows.length > 0);
  for (const context of model.contexts) {
    const suffix = model.contexts.length > 1 ? ` ${context.name}` : '';
    sheets.push(policiesSheet(model, context, t, suffix, new Map()));
    if (context.natRules?.length) sheets.push(natSheet(context, t, suffix));
  }
  // The same objects in every package.
  sheets.push(objectsSheet(model.contexts[0]!, t, ''));
  return sheets;
}

function firewallSheets(model: DeviceModel, state: DeviceState | null, t: TFunction): Sheet[] {
  const live = state !== null && state.ports.length > 0;
  const zoneOf = new Map<string, string>();
  for (const c of model.contexts) {
    for (const z of c.zones) for (const i of z.interfaces) zoneOf.set(i, z.name);
    for (const m of c.sdwan?.members ?? []) if (m.zone) zoneOf.set(m.interface, `SD-WAN ${m.zone}`);
  }
  const nameif = model.interfaces.some((i) => i.nameif !== undefined);
  const sheets: Sheet[] = [
    {
      name: t('export.sheet.interfaces'),
      columns: [
        t('ports.col.port'),
        t('interfaces.col.alias'),
        ...(nameif ? [t('interfaces.col.nameif'), t('interfaces.col.securityLevel')] : []),
        t('interfaces.col.kind'),
        t('ports.col.ip'),
        t('interfaces.col.role'),
        t('interfaces.col.parent'),
        t('interfaces.col.zone'),
        'VDOM',
        t('interfaces.col.access'),
        t('ports.col.state'),
        ...(live ? [t('ports.col.live')] : []),
        t('ports.col.description'),
      ],
      rows: model.interfaces.map((i) => [
        i.name,
        i.alias,
        ...(nameif ? [i.nameif, i.securityLevel] : []),
        t(`ports.kind.${i.kind}`),
        ip(i) || (i.dhcpClient ? (i.addressingMode ?? 'dhcp').toUpperCase() : ''),
        i.role,
        i.parent
          ? `${i.parent}${i.vlanId !== undefined ? ` · VLAN ${i.vlanId}` : ''}`
          : (i.members ?? []).join(' '),
        zoneOf.get(i.name),
        i.context,
        (i.allowAccess ?? []).join(' '),
        i.shutdown ? t('ports.state.down') : t('ports.state.up'),
        ...(live ? [state.ports.find((p) => p.name === i.name)?.statusText] : []),
        i.description,
      ]),
    },
    {
      name: t('export.sheet.vlans'),
      columns: [
        t('vlans.col.id'),
        t('vlans.col.interface'),
        t('interfaces.col.parent'),
        t('vlans.col.gateway'),
        t('interfaces.col.role'),
        'VDOM',
        t('ports.col.description'),
      ],
      rows: model.interfaces
        .filter((i) => i.vlanId !== undefined)
        .map((i) => [
          i.vlanId,
          i.name,
          i.parent,
          ip(i),
          i.role,
          i.context,
          i.description ?? i.alias,
        ]),
    },
  ];
  for (const context of model.contexts) {
    // With several VDOMs every sheet of a VDOM has its name.
    const suffix = model.contexts.length > 1 ? ` ${context.name}` : '';
    sheets.push(policiesSheet(model, context, t, suffix, policyHitsOf(state, model, context.name)));
    if (context.natRules?.length) sheets.push(natSheet(context, t, suffix));
    sheets.push(objectsSheet(context, t, suffix));
    sheets.push(routesSheet(model, context, t, suffix));
    const liveRoutes = liveRoutesSheet(state, context, t, suffix);
    if (liveRoutes) sheets.push(liveRoutes);
    if (context.ipsec.length > 0) sheets.push(vpnSheet(context, state, t, suffix));
    if (context.sdwan) sheets.push(...sdwanSheets(context, state, t, suffix));
  }
  return sheets;
}

function policiesSheet(
  model: DeviceModel,
  context: LogicalContext,
  t: TFunction,
  suffix: string,
  hits: Map<number, PolicyHits>,
): Sheet {
  const warnings = new Map<FirewallPolicy, ModelWarningCode[]>();
  // The hit counters of the shows (#44): hits, last and first hit.
  const counted = hits.size > 0;
  const hitColumns = counted ? [t('hits.col'), t('hits.lastHit'), t('hits.firstHit')] : [];
  const hitValues = (p: FirewallPolicy) => {
    if (!counted) return [];
    const h = hits.get(p.id);
    return h ? [h.hits, h.lastHit ?? '', h.firstHit ?? ''] : ['', '', ''];
  };
  for (const w of model.warnings) {
    if (w.context !== context.name || w.line === undefined) continue;
    const policy = context.policies.find((p) => isAbout(w, p));
    if (policy) warnings.set(policy, [...(warnings.get(policy) ?? []), w.code]);
  }
  // Check Point (#49): layers and sections, no interfaces, the rules opening an inline layer.
  if (context.layers?.length) {
    return {
      name: t('export.sheet.policies') + suffix,
      about: 'rules',
      columns: [
        t('policies.col.order'),
        t('policies.col.number'),
        t('policies.col.layer'),
        t('policies.col.section'),
        t('policies.col.name'),
        t('policies.col.srcaddr'),
        t('policies.col.dstaddr'),
        t('policies.col.service'),
        t('policies.col.action'),
        t('policies.vpn'),
        t('policies.col.log'),
        t('policies.col.status'),
        'UID',
        ...hitColumns,
      ],
      rows: context.policies.map((p) => [
        p.order,
        p.label ?? String(p.id),
        p.ruleset ?? '',
        p.section ?? '',
        p.name ?? '',
        `${p.srcaddrNegate ? '!' : ''}${p.srcaddr.join(', ')}`,
        `${p.dstaddrNegate ? '!' : ''}${p.dstaddr.join(', ')}`,
        `${p.serviceNegate ? '!' : ''}${p.service.join(', ')}`,
        p.action === 'layer' && p.inlineLayer
          ? t('policies.applyLayer', { layer: p.inlineLayer })
          : p.action,
        (p.vpn ?? []).join(', '),
        p.logtraffic,
        p.enabled ? '' : t('policies.disabled'),
        p.uuid ?? '',
        ...hitValues(p),
      ]),
    };
  }
  // Rules written as lines (ASA): the access list, where it applies and the line itself.
  const lines = context.policies.some((p) => p.ruleset);
  // The rule groups of Sophos (#54).
  const sections = context.policies.some((p) => p.section);
  return {
    name: t('export.sheet.policies') + suffix,
    about: 'rules',
    columns: [
      t('policies.col.order'),
      'ID',
      ...(lines ? [t('policies.col.ruleset'), t('policies.stage')] : [t('policies.col.name')]),
      ...(sections ? [t('policies.col.section')] : []),
      t('policies.col.srcintf'),
      t('policies.col.dstintf'),
      t('policies.col.srcaddr'),
      t('policies.col.dstaddr'),
      t('policies.col.service'),
      t('policies.col.action'),
      t('policies.nat'),
      t('policies.col.log'),
      t('policies.col.status'),
      t('policies.col.warnings'),
      ...(lines ? [t('policies.text')] : []),
      ...hitColumns,
    ],
    rows: context.policies.map((p) => [
      p.order,
      p.id,
      ...(lines
        ? [
            `${p.ruleset ?? ''}${p.binding ? ` (${p.binding})` : ''}`,
            p.stage ? t(`policies.stages.${p.stage}`) : '',
          ]
        : [p.name]),
      ...(sections ? [p.section ?? ''] : []),
      p.srcintf.join(', ') || 'any',
      p.dstintf.join(', ') || 'any',
      `${p.srcaddrNegate ? '!' : ''}${p.srcaddr.join(', ')}`,
      `${p.dstaddrNegate ? '!' : ''}${p.dstaddr.join(', ')}`,
      p.service.join(', '),
      p.action,
      p.nat ? t('routing.yes') : t('routing.no'),
      p.logtraffic,
      p.enabled ? '' : t('policies.disabled'),
      (warnings.get(p) ?? []).map((w) => t(`policies.warning.${w}`)).join(', '),
      ...(lines ? [p.text] : []),
      ...hitValues(p),
    ]),
  };
}

function natSheet(context: LogicalContext, t: TFunction, suffix: string): Sheet {
  const named = (context.natRules ?? []).some((r) => r.name);
  const oneList = context.natOneRule === true;
  return {
    name: t('export.sheet.nat') + suffix,
    about: 'rules',
    columns: [
      t('nat.col.order'),
      ...(named ? [t('nat.col.name')] : []),
      ...(oneList ? [] : [t('nat.col.section'), t('nat.col.type')]),
      t('nat.col.interfaces'),
      t('nat.col.originalSource'),
      t('nat.col.translatedSource'),
      t('nat.col.originalDestination'),
      t('nat.col.translatedDestination'),
      t('nat.col.service'),
      t('nat.col.description'),
      t('nat.col.text'),
    ],
    rows: natRows(context, t).map((r) => [
      r.order,
      ...(named ? [r.name] : []),
      ...(oneList ? [] : [r.section, r.type]),
      r.interfaces,
      r.originalSource,
      r.translatedSource,
      r.originalDestination,
      r.translatedDestination,
      r.service,
      r.description,
      r.rule.text,
    ]),
  };
}

function objectsSheet(context: LogicalContext, t: TFunction, suffix: string): Sheet {
  return {
    name: t('export.sheet.objects') + suffix,
    about: 'rules',
    columns: [
      t('export.col.category'),
      t('objects.col.name'),
      t('objects.col.type'),
      t('objects.col.value'),
      t('objects.col.comment'),
    ],
    rows: OBJECT_KINDS.flatMap((kind) =>
      objectRows(kind, context, t).map((r) => [
        t(`export.objectKind.${kind}`),
        r.name,
        r.type,
        r.value,
        r.comment,
      ]),
    ),
  };
}

function routesSheet(
  model: DeviceModel,
  context: LogicalContext,
  t: TFunction,
  suffix: string,
): Sheet {
  return {
    name: t('export.sheet.routes') + suffix,
    columns: [
      t('routing.col.prefix'),
      t('routing.col.type'),
      t('routing.col.gateway'),
      t('routing.col.interface'),
      t('routing.col.distance'),
      'VRF',
      t('routing.col.name'),
    ],
    rows: configRoutes(model, context.name).map((r) => [
      formatRoutePrefix(r.prefix),
      t(`routing.type.${r.type}`),
      r.gateway ?? (r.sdwanZones ? t('routing.sdwan', { zones: r.sdwanZones.join(', ') }) : ''),
      r.interface ? shortInterfaceName(r.interface) : '',
      r.distance,
      r.vrf,
      r.name,
    ]),
  };
}

function liveRoutesSheet(
  state: DeviceState | null,
  context: LogicalContext,
  t: TFunction,
  suffix: string,
): Sheet | null {
  const routes = (state?.routes ?? []).filter((r) => !r.context || r.context === context.name);
  if (routes.length === 0) return null;
  return {
    name: t('export.sheet.liveRoutes') + suffix,
    about: 'live',
    columns: [
      t('routing.col.code'),
      t('routing.col.prefix'),
      t('routing.col.gateway'),
      t('routing.col.interface'),
      t('routing.col.distanceMetric'),
      t('routing.col.age'),
    ],
    rows: routes.map((r) => [
      r.code,
      r.prefix,
      r.gateway,
      r.interface,
      r.distance !== undefined ? `${r.distance}/${r.metric ?? 0}` : '',
      r.age,
    ]),
  };
}

function vpnSheet(
  context: LogicalContext,
  state: DeviceState | null,
  t: TFunction,
  suffix: string,
): Sheet {
  const live = (state?.tunnels.length ?? 0) > 0;
  return {
    name: t('export.sheet.vpn') + suffix,
    columns: [
      t('vpn.col.name'),
      t('vpn.col.type'),
      t('vpn.col.interface'),
      t('vpn.col.remote'),
      'IKE',
      t('vpn.col.proposals'),
      t('vpn.dhgrp'),
      'ADVPN',
      t('vpn.col.phase2'),
      ...(live ? [t('vpn.col.live')] : []),
    ],
    rows: context.ipsec.map((x) => {
      const l = tunnelLive(x, state, context.name);
      return [
        x.name,
        t(`vpn.type.${x.type}`, { defaultValue: x.type }),
        x.interface,
        x.autoVpn?.peerName ??
          x.remoteGw ??
          x.remoteGwDdns ??
          (x.type === 'dynamic' ? t('vpn.dialup') : ''),
        x.autoVpn ? '' : `v${x.ikeVersion}`,
        x.proposals.join(' '),
        x.dhgrp.join(' '),
        x.advpn ? t(`vpn.advpn.${x.advpn}`) : '',
        x.phase2
          .map((p) => `${p.name}: ${p.srcSubnet ?? '0.0.0.0/0'} → ${p.dstSubnet ?? '0.0.0.0/0'}`)
          .join('; '),
        ...(live
          ? [l.instances.length > 0 ? t('vpn.liveCount', { up: l.up, down: l.down }) : '']
          : []),
      ];
    }),
  };
}

function sdwanSheets(
  context: LogicalContext,
  state: DeviceState | null,
  t: TFunction,
  suffix: string,
): Sheet[] {
  const sdwan = context.sdwan!;
  const memberName = (seq: number) =>
    sdwan.members.find((m) => m.seq === seq)?.interface ?? String(seq);
  const services = (state?.sdwanServices ?? []).filter(
    (x) => !x.context || x.context === context.name,
  );
  return [
    {
      name: t('export.sheet.sdwanMembers') + suffix,
      columns: [
        t('sdwan.col.seq'),
        t('sdwan.col.interface'),
        t('sdwan.col.zone'),
        t('sdwan.col.gateway'),
        t('sdwan.col.cost'),
        t('sdwan.col.priority'),
        t('ports.col.state'),
      ],
      rows: sdwan.members.map((m) => [
        m.seq,
        m.interface,
        m.zone,
        m.gateway,
        m.cost ?? 0,
        m.priority,
        m.enabled ? t('ports.state.up') : t('policies.disabled'),
      ]),
    },
    {
      name: t('export.sheet.sdwanHealth') + suffix,
      columns: [
        t('sdwan.col.name'),
        t('sdwan.col.servers'),
        t('sdwan.col.protocol'),
        t('sdwan.members'),
        'SLA',
      ],
      rows: sdwan.healthChecks.map((h) => [
        h.name,
        h.servers.join(' '),
        h.protocol,
        h.members.map(memberName).join(', '),
        h.sla
          .map((s) =>
            t('sdwan.sla', {
              id: s.id,
              latency: s.latency ?? '',
              jitter: s.jitter ?? '',
              packetloss: s.packetloss ?? '',
            }),
          )
          .join('; '),
      ]),
    },
    {
      name: t('export.sheet.sdwanRules') + suffix,
      columns: [
        t('sdwan.col.seq'),
        t('sdwan.col.name'),
        t('sdwan.col.mode'),
        t('sdwan.col.match'),
        t('sdwan.col.quality'),
        t('sdwan.col.preferred'),
        ...(services.length > 0 ? [t('export.col.used')] : []),
      ],
      rows: sdwan.rules.map((r) => {
        const used = services
          .find((x) => x.id === r.id)
          ?.members.find((m) => m.selected && m.alive)?.interface;
        return [
          r.id,
          r.name,
          t(`sdwan.mode.${r.mode}`, { defaultValue: r.mode }),
          [
            r.srcaddr.length > 0 && t('sdwan.from', { names: r.srcaddr.join(', ') }),
            r.dstaddr.length > 0 && t('sdwan.to', { names: r.dstaddr.join(', ') }),
            r.internetService.join(', '),
            r.application.join(', '),
          ]
            .filter(Boolean)
            .join(' · '),
          [
            r.healthCheck,
            ...r.sla.map((s) => (s.id !== undefined ? `${s.healthCheck} #${s.id}` : s.healthCheck)),
          ]
            .filter(Boolean)
            .join(', '),
          [...r.priorityMembers.map(memberName), ...r.priorityZones].join(' › '),
          ...(services.length > 0 ? [used] : []),
        ];
      }),
    },
  ];
}
