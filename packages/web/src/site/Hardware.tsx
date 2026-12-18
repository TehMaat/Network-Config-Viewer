// The hardware of a site (#56): its devices, the FortiSwitches and FortiAPs they manage, the
// nodes added by hand and the generic items of its racks, in a table that goes to Excel. The
// hardware is assigned here by hand: devices moved to another site, nodes added in the site,
// devices without a site put in it. Everything goes in map.json, as the changes of the map.

import {
  Alert,
  Autocomplete,
  Badge,
  Box,
  Button,
  Checkbox,
  Group,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { IconAlertTriangle, IconBox, IconMapPin } from '@tabler/icons-react';
import {
  devicesInOtherSites,
  externalSite,
  hostKey,
  itemTop,
  placementsOf,
  withoutItem,
  type ExternalNode,
  type InfraDevice,
  type Infrastructure,
  type MapEdits,
  type Problem,
  type RackFile,
  type RackItem,
  type Site,
} from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ModelOf } from '../map/details';
import { ExternalForm, type EditMap } from '../map/editing';
import { NO_SITE } from '../rack/RackView';
import { withDeviceSite } from '../state/mapEdits';
import { DataTable } from '../views/DataTable';
import { problemsSummary, SEVERITY_COLOR } from '../views/problems';

interface Row {
  id: string;
  kind: 'device' | 'node' | 'item';
  name: string;
  type: string;
  model: string;
  system: string;
  managedBy: string;
  rack: string;
  note: string;
  problems: Problem[];
  device?: InfraDevice;
  external?: ExternalNode;
}

export function Hardware({
  infra,
  site,
  modelOf,
  edits,
  onEdit,
  racks,
  onRacksChange,
  onOpenDevice,
  onOpenRack,
}: {
  infra: Infrastructure;
  site: Site;
  modelOf: ModelOf;
  edits: MapEdits;
  onEdit: EditMap;
  racks: RackFile;
  onRacksChange(change: (file: RackFile) => RackFile): void;
  onOpenDevice(key: string): void;
  onOpenRack(): void;
}) {
  const { t } = useTranslation();
  const rackSite = site.name || NO_SITE;
  const siteNameOf = (id: string) => infra.sites.find((s) => s.id === id)?.name || NO_SITE;
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [target, setTarget] = useState('');
  const [adding, setAdding] = useState<ExternalNode | 'new' | null>(null);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const byKey = new Map(infra.devices.map((d) => [d.key, d]));
    const where = (hostname: string) =>
      placementsOf(racks, hostname)
        .map(({ rack, item }) =>
          [
            rack.site === rackSite ? rack.name : `${rack.name} (${rack.site})`,
            positionOf(item),
          ].join(' · '),
        )
        .join(', ');
    for (const d of infra.devices.filter((x) => x.site === site.id)) {
      const model = modelOf(d.key);
      out.push({
        id: `device:${d.key}`,
        kind: 'device',
        name: d.hostname,
        type: d.managedBy ? t('site.hw.managed') : t(`map.typeName.${d.type}`),
        model: d.model ?? model?.model ?? '',
        system: [t(`os.${d.os}`), d.version].filter(Boolean).join(' '),
        managedBy: d.managedBy ? (byKey.get(d.managedBy)?.hostname ?? d.managedBy) : '',
        rack: where(d.hostname),
        note: [d.serial ?? '', d.managementIp ?? ''].filter(Boolean).join(' · '),
        problems: infra.problems.filter((p) => p.devices.includes(d.key)),
        device: d,
      });
    }
    for (const e of infra.externals.filter(
      (x) => externalSite(x) === site.id && x.kind !== 'segment',
    )) {
      out.push({
        id: `node:${e.id}`,
        kind: 'node',
        name: e.label,
        type: t(`map.external.${e.kind}`),
        model: '',
        system: '',
        managedBy: '',
        rack: '',
        note: e.detail ?? '',
        problems: [],
        external: e,
      });
    }
    for (const rack of (racks.racks ?? []).filter((r) => r.site === rackSite)) {
      for (const item of rack.items.filter((i) => i.kind !== 'device')) {
        out.push({
          id: `item:${rack.id}:${item.id}`,
          kind: 'item',
          name: item.label ?? t(`rack.kind.${item.kind}`),
          type: t(`rack.kind.${item.kind}`),
          model: item.kind === 'patch-panel' ? t('rack.sockets', { count: item.ports ?? 24 }) : '',
          system: '',
          managedBy: '',
          rack: `${rack.name} · ${positionOf(item)}`,
          note: item.note ?? '',
          problems: [],
        });
      }
    }
    return out;
  }, [infra, site, racks, rackSite, modelOf, t]);

  const deviceRows = rows.filter((r) => r.device);
  const chosen = deviceRows.filter((r) => selected.has(r.id));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };
  const columns = useMemo<ColumnDef<Row, unknown>[]>(
    () => [
      {
        id: 'select',
        header: '',
        enableSorting: false,
        accessorFn: () => '',
        cell: (c) =>
          c.row.original.device ? (
            <Checkbox
              size="xs"
              aria-label={t('site.hw.select', { name: c.row.original.name })}
              checked={selected.has(c.row.original.id)}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => toggle(c.row.original.id, e.currentTarget.checked)}
              data-testid="hw-select"
              data-name={c.row.original.name}
            />
          ) : null,
      },
      { id: 'name', header: t('site.hw.col.name'), accessorFn: (r) => r.name },
      { id: 'type', header: t('site.hw.col.type'), accessorFn: (r) => r.type },
      { id: 'model', header: t('site.hw.col.model'), accessorFn: (r) => r.model },
      { id: 'system', header: t('site.hw.col.system'), accessorFn: (r) => r.system },
      { id: 'managedBy', header: t('site.hw.col.managedBy'), accessorFn: (r) => r.managedBy },
      { id: 'rack', header: t('site.hw.col.rack'), accessorFn: (r) => r.rack },
      { id: 'note', header: t('site.hw.col.note'), accessorFn: (r) => r.note },
      {
        id: 'problems',
        header: t('site.hw.col.problems'),
        accessorFn: (r) => problemsSummary(r.problems, t),
        cell: (c) =>
          c.row.original.problems.length === 0 ? null : (
            <Text span size="sm" fw={600} c={SEVERITY_COLOR[c.row.original.problems[0]!.severity]}>
              {c.getValue<string>()}
            </Text>
          ),
      },
    ],
    // toggle changes with the selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, selected],
  );

  // The devices without a site: they can be put in this one.
  const unassigned = site.name ? infra.devices.filter((d) => siteNameOf(d.site) === NO_SITE) : [];
  // The devices in a rack of a site they are not in (#56): in a rack of this site but in
  // another site now, or in this site but still in a rack of the site they were in.
  const misplaced = devicesInOtherSites(racks, (host) => {
    const d = infra.devices.find((x) => x.key === hostKey(host));
    return d ? siteNameOf(d.site) : undefined;
  }).filter((m) => m.rack.site === rackSite || m.site === rackSite);
  const names = [...new Set(infra.sites.map((s) => s.name).filter(Boolean))].sort();
  const move = (hosts: readonly string[], to: string) =>
    onEdit((e) => hosts.reduce((next, host) => withDeviceSite(next, host, to), e));

  return (
    <Stack gap="sm" data-testid="site-hardware">
      {unassigned.length > 0 && (
        <Alert
          color="orange"
          variant="light"
          icon={<IconMapPin size={16} />}
          title={t('site.hw.unassignedTitle', { count: unassigned.length })}
          data-testid="hw-unassigned"
        >
          <Stack gap={4}>
            <Text size="sm">{t('site.hw.unassignedText', { site: site.name })}</Text>
            {unassigned.map((d) => (
              <Group
                key={d.key}
                gap="xs"
                data-testid="hw-unassigned-device"
                data-device={d.hostname}
              >
                <Text size="sm" fw={600}>
                  {d.hostname}
                </Text>
                {d.model && (
                  <Text size="xs" c="dimmed">
                    {d.model}
                  </Text>
                )}
                <Button
                  size="compact-xs"
                  variant="light"
                  onClick={() => move([d.hostname], site.name)}
                  data-testid="btn-hw-assign"
                >
                  {t('site.hw.assign', { site: site.name })}
                </Button>
              </Group>
            ))}
            {unassigned.length > 1 && (
              <Group>
                <Button
                  size="xs"
                  variant="light"
                  onClick={() =>
                    move(
                      unassigned.map((d) => d.hostname),
                      site.name,
                    )
                  }
                  data-testid="btn-hw-assign-all"
                >
                  {t('site.hw.assignAll', { site: site.name })}
                </Button>
              </Group>
            )}
          </Stack>
        </Alert>
      )}
      {misplaced.map(({ rack, item, site: now }) => {
        const host = item.device ?? '';
        const ours = rack.site === rackSite;
        const label = (name: string) => (name === NO_SITE ? t('map.noSite') : name);
        return (
          <Alert
            key={`${rack.id}-${item.id}`}
            color="orange"
            variant="light"
            icon={<IconAlertTriangle size={16} />}
            data-testid="hw-other-site"
            data-device={host}
          >
            <Stack gap={6}>
              <Text size="sm">
                {ours
                  ? t('site.hw.inOurRack', { device: host, rack: rack.name, site: label(now) })
                  : t('site.hw.inOtherRack', {
                      device: host,
                      rack: rack.name,
                      site: label(rack.site),
                    })}
              </Text>
              <Group gap={6}>
                <Button
                  size="compact-xs"
                  variant="light"
                  color="red"
                  onClick={() => onRacksChange((f) => withoutItem(f, rack.id, item.id))}
                  data-testid="btn-hw-unrack"
                >
                  {t('site.hw.unrack', { rack: rack.name })}
                </Button>
                {rack.site !== NO_SITE && (
                  <Button
                    size="compact-xs"
                    variant="light"
                    onClick={() => move([host], rack.site)}
                    data-testid="btn-hw-back"
                  >
                    {t('site.hw.backTo', { site: rack.site })}
                  </Button>
                )}
              </Group>
            </Stack>
          </Alert>
        );
      })}
      <Group justify="space-between" align="flex-end" gap="xs">
        <Box>
          <Title order={5}>{t('site.hw.title')}</Title>
          <Text size="xs" c="dimmed">
            {t('site.hw.help')}
          </Text>
        </Box>
        <Button
          size="xs"
          variant="light"
          leftSection={<IconBox size={14} />}
          onClick={() => setAdding('new')}
          data-testid="btn-hw-add"
        >
          {t('site.hw.add')}
        </Button>
      </Group>
      <Group gap="xs" align="flex-end" data-testid="hw-move">
        <Badge variant="light" color={chosen.length > 0 ? 'indigo' : 'gray'} tt="none">
          {t('site.hw.selected', { count: chosen.length })}
        </Badge>
        <Autocomplete
          size="xs"
          placeholder={t('mapEdit.device.sitePlaceholder')}
          aria-label={t('site.hw.moveTo')}
          data={names.filter((n) => n !== site.name)}
          value={target}
          onChange={setTarget}
          w={220}
          data-testid="input-hw-move"
        />
        <Button
          size="xs"
          variant="light"
          disabled={chosen.length === 0 || !target.trim() || target.trim() === site.name}
          onClick={() => {
            move(
              chosen.map((r) => r.device!.hostname),
              target.trim(),
            );
            setSelected(new Set());
            setTarget('');
          }}
          data-testid="btn-hw-move"
        >
          {t('site.hw.move')}
        </Button>
        {chosen.length > 0 && (
          <Button size="xs" variant="subtle" onClick={() => setSelected(new Set())}>
            {t('site.hw.clear')}
          </Button>
        )}
      </Group>
      <DataTable
        name="site-hardware"
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        onRowClick={(r) => {
          if (r.device) onOpenDevice(r.device.key);
          else if (r.kind === 'item') onOpenRack();
          else if (r.external?.kind === 'manual') {
            const own = edits.externals?.find((x) => `manual:${x.id}` === r.external!.id);
            if (own) setAdding(r.external);
          }
        }}
        height={480}
        empty={t('site.hw.empty')}
      />
      {adding && (
        <ExternalForm
          {...(adding === 'new'
            ? site.name
              ? { site: site.name }
              : {}
            : {
                external: edits.externals!.find((x) => `manual:${x.id}` === adding.id)!,
              })}
          infra={infra}
          onClose={() => setAdding(null)}
          onEdit={onEdit}
        />
      )}
    </Stack>
  );
}

function positionOf(item: RackItem): string {
  return item.height === 1 ? `U${item.unit}` : `U${item.unit}–${itemTop(item)}`;
}
