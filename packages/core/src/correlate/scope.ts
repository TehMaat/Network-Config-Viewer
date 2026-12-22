// The map of a client by sites (#56): some sites hidden, some closed into one node, or a single
// site with one node for every other site it talks to. The links keep their id and everything
// else: only the side that falls in a closed site points to the node of that site, so that the
// detail of a link is the same as on the whole map.

import type { ExternalNode, Infrastructure, Link, Problem, Site } from './types';

/** What the map shows of the sites of a client. */
export interface MapScope {
  /** Sites not drawn, by id. */
  hidden?: readonly string[];
  /** Sites drawn as one node, by id. */
  closed?: readonly string[];
  /** Only this site, by id: every other site is closed. */
  site?: string;
}

/** A site drawn as one node. */
export interface SiteSummary {
  site: Site;
  /** Devices of the client in it, managed switches included. */
  devices: number;
  /** Nodes added by hand in it, and neighbours that were not loaded. */
  nodes: number;
  /** The problems of its devices. */
  problems: Problem[];
}

export interface ScopedMap {
  /** The map as it is drawn: devices, sites, nodes and links of what is shown. */
  infra: Infrastructure;
  /** The sites drawn as one node, by the id of their node. */
  summaries: Map<string, SiteSummary>;
  /** Links not drawn because one of their sides is in a hidden site, and the other is shown. */
  hiddenLinks: Link[];
}

/** Id of the node of a closed site: it cannot clash with the ids of the other nodes. */
export const siteSummaryId = (siteId: string) => `site:${siteId}`;

/** The nodes that are drawn inside a site: neighbours, nodes added by hand, segments, FortiAPs. */
const IN_SITE: ReadonlySet<ExternalNode['kind']> = new Set([
  'neighbor',
  'manual',
  'segment',
  'ap-group',
  'access-point',
]);

/** The site of an external node, when it is drawn inside one. */
export function externalSite(e: ExternalNode): string | undefined {
  return e.site && IN_SITE.has(e.kind) ? e.site : undefined;
}

/** True when the scope shows the whole map as it is. */
export function isWholeMap(scope: MapScope | null | undefined): boolean {
  return !scope?.site && !scope?.hidden?.length && !scope?.closed?.length;
}

export function scopeMap(infra: Infrastructure, scope: MapScope = {}): ScopedMap {
  const known = new Set(infra.sites.map((s) => s.id));
  const only = scope.site && known.has(scope.site) ? scope.site : undefined;
  const hidden = new Set(only ? [] : (scope.hidden ?? []).filter((id) => known.has(id)));
  const closed = new Set(
    only
      ? infra.sites.filter((s) => s.id !== only).map((s) => s.id)
      : (scope.closed ?? []).filter((id) => known.has(id) && !hidden.has(id)),
  );
  if (hidden.size === 0 && closed.size === 0) {
    return { infra, summaries: new Map(), hiddenLinks: [] };
  }

  // Where every node of the client is: its site, for the devices and the nodes drawn in one.
  const siteOf = new Map<string, string>();
  for (const d of infra.devices) siteOf.set(d.key, d.site);
  for (const e of infra.externals) {
    const site = externalSite(e);
    if (site) siteOf.set(e.id, site);
  }
  /** The node a side of a link is drawn on, or null when it is in a hidden site. */
  const drawnAs = (node: string): string | null => {
    const site = siteOf.get(node);
    if (site === undefined) return node;
    if (hidden.has(site)) return null;
    return closed.has(site) ? siteSummaryId(site) : node;
  };

  const links: Link[] = [];
  const hiddenLinks: Link[] = [];
  const reached = new Set<string>();
  for (const link of infra.links) {
    const a = drawnAs(link.a.node);
    const b = drawnAs(link.b.node);
    if (a === null || b === null) {
      if (a !== null || b !== null) hiddenLinks.push(link);
      continue;
    }
    // A link inside a closed site is part of it.
    if (a === b && a !== link.a.node) continue;
    // With a single site, only what touches it: not the links between two other sites.
    if (only && siteOf.get(link.a.node) !== only && siteOf.get(link.b.node) !== only) continue;
    reached.add(a);
    reached.add(b);
    links.push(
      a === link.a.node && b === link.b.node
        ? link
        : { ...link, a: { ...link.a, node: a }, b: { ...link.b, node: b } },
    );
  }

  const shown = (site: string) => !hidden.has(site) && !closed.has(site);
  const summaries = new Map<string, SiteSummary>();
  const summaryNodes: ExternalNode[] = [];
  for (const site of infra.sites) {
    if (!closed.has(site.id)) continue;
    const id = siteSummaryId(site.id);
    // With a single site, only the sites it talks to.
    if (only && !reached.has(id)) continue;
    const devices = new Set(site.devices);
    summaries.set(id, {
      site,
      devices: site.devices.length,
      nodes: infra.externals.filter((e) => externalSite(e) === site.id && e.kind !== 'segment')
        .length,
      problems: infra.problems.filter((p) => p.devices.some((d) => devices.has(d))),
    });
    summaryNodes.push({ id, kind: 'site', label: site.name });
  }

  const devices = infra.devices.filter((d) => shown(d.site));
  const externals = [
    ...infra.externals.filter((e) => {
      const site = externalSite(e);
      if (site !== undefined) return shown(site);
      // With a single site, the nodes outside every site only when the site talks to them.
      return !only || reached.has(e.id);
    }),
    ...summaryNodes,
  ];
  const problems = infra.problems
    .map((p) => {
      const on = [...new Set(p.devices.map(drawnAs).filter((n): n is string => n !== null))];
      return on.length === p.devices.length && on.every((n, i) => n === p.devices[i])
        ? p
        : { ...p, devices: on };
    })
    .filter((p) => p.devices.length > 0);
  return {
    infra: {
      ...infra,
      devices,
      sites: infra.sites.filter((s) => shown(s.id)),
      externals,
      links,
      problems,
    },
    summaries,
    hiddenLinks,
  };
}

/** The devices, nodes and links that touch a site: for its page. */
export function siteLinks(infra: Infrastructure, siteId: string): Link[] {
  const inside = new Set<string>(infra.devices.filter((d) => d.site === siteId).map((d) => d.key));
  for (const e of infra.externals) if (externalSite(e) === siteId) inside.add(e.id);
  return infra.links.filter((l) => inside.has(l.a.node) || inside.has(l.b.node));
}

/** The problems of the devices of a site, and of the links that touch it. */
export function siteProblems(infra: Infrastructure, siteId: string): Problem[] {
  const devices = new Set(infra.devices.filter((d) => d.site === siteId).map((d) => d.key));
  const links = new Set(siteLinks(infra, siteId).map((l) => l.id));
  return infra.problems.filter(
    (p) => p.devices.some((d) => devices.has(d)) || (p.link !== undefined && links.has(p.link)),
  );
}
