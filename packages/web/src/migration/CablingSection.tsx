// The new switch in its rack and the cables of the sockets (#98): where each member goes, how the
// ports are proposed, the racks as they are today and as they will be, with a cable from every
// socket to its port, and the list of the sockets with the length of their cables. A socket is
// moved by dragging it onto a port of the new switch, or from its panel. The racks of the client
// do not change here: "after" is a preview, until they are updated at the end of the work (#100).

import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Code,
  Group,
  SegmentedControl,
  Select,
  Stack,
  Text,
  Tooltip,
} from '@mantine/core';
import { IconAlertTriangle, IconArrowBackUp, IconInfoCircle } from '@tabler/icons-react';
import {
  CABLING_STRATEGIES,
  cableTotals,
  freePlaces,
  portId,
  racksAfter,
  type CablingStrategy,
  type MemberPlace,
  type PlannedCable,
  type RackFile,
  type SwitchConversion,
  type SwitchPlan,
  type SwitchSource,
} from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { portFill } from '../rack/Front';
import { vlanColors } from '../views/colors';
import { DataTable } from '../views/DataTable';
import { vlanText } from '../views/values';
import { assignPort, interfaceLines, withPort } from './assign';
import { CabledRack } from './CabledRack';
import { cableText, cableTotalsText, socketName } from './cabling';

type When = 'before' | 'after';

export function CablingSection({
  result,
  sources,
  racks,
  plan,
  onChange,
}: {
  result: SwitchConversion;
  sources: SwitchSource[];
  racks: RackFile;
  plan: SwitchPlan;
  onChange(next: Partial<SwitchPlan>): void;
}) {
  const { t, i18n } = useTranslation();
  const locked = plan.done !== undefined;
  const [view, setWhen] = useState<When>('after');
  const when: When = locked ? 'after' : view;
  const [selected, setSelected] = useState<string | null>(null);
  const cabling = result.cabling;
  const strategy = plan.cabling ?? 'number';
  const chosen = plan.ports;

  const looks = useMemo(() => {
    const colors = vlanColors([...new Set(sources.flatMap((s) => s.model.vlans.map((v) => v.id)))]);
    const models = new Map(sources.map((s) => [s.key, s.model]));
    return new Map(
      result.ports.map((p) => {
        const model = models.get(p.device)!;
        const i = model.interfaces.find((x) => x.name === p.port)!;
        return [
          portId(p.device, p.port),
          { port: p, fill: portFill(model, p.port, colors), vlans: vlanText(i, t) },
        ] as const;
      }),
    );
  }, [result, sources, t]);
  const shown = useMemo(() => {
    if (!cabling) return [];
    const file =
      when === 'after' && !locked ? racksAfter(racks, sources, result.target, cabling) : racks;
    return (file.racks ?? []).filter((r) => cabling.racks.includes(r.id));
  }, [when, locked, racks, sources, result, cabling]);
  const assign = useCallback(
    (id: string, target: string) => onChange({ ports: assignPort(result, chosen, id, target) }),
    [result, chosen, onChange],
  );
  const names = useMemo(
    () => result.target.ports.filter((p) => !p.mgmt).map((p) => p.name),
    [result],
  );
  const hostnames = useMemo(
    () => new Map(result.sources.map((s) => [s.key, s.hostname])),
    [result],
  );
  const several = (cabling?.racks.length ?? 0) > 1;
  const rackNames = useMemo(() => new Map((racks.racks ?? []).map((r) => [r.id, r.name])), [racks]);
  const columns = useMemo<ColumnDef<PlannedCable, unknown>[]>(
    () => [
      ...(several
        ? [
            {
              id: 'rack',
              header: t('switchMigration.cabling.rack'),
              accessorFn: (c: PlannedCable) => rackNames.get(c.rack) ?? c.rack,
            },
          ]
        : []),
      {
        id: 'socket',
        header: t('switchMigration.cabling.socket'),
        accessorFn: (c) => socketName(c, t),
      },
      {
        id: 'label',
        header: t('switchMigration.cabling.label'),
        accessorFn: (c) => c.label ?? '',
      },
      {
        id: 'vlans',
        header: t('switchMigration.port.vlans'),
        accessorFn: (c) => looks.get(c.id)?.vlans ?? '',
      },
      {
        id: 'before',
        header: t('switchMigration.cabling.today'),
        accessorFn: (c) => `${hostnames.get(c.device) ?? c.device} ${c.port}`,
      },
      {
        id: 'cableBefore',
        header: t('switchMigration.cabling.cable'),
        accessorFn: (c) => cableText(c.before, t, i18n.language),
      },
      {
        id: 'after',
        header: t('switchMigration.port.target'),
        accessorFn: (c) => c.target ?? '',
        cell: ({ row: { original: c } }) => (
          <Text size="sm" fw={600} c={c.target ? undefined : 'dimmed'}>
            {c.target ?? '—'}
          </Text>
        ),
      },
      {
        id: 'cableAfter',
        header: t('switchMigration.cabling.cableNew'),
        accessorFn: (c) => cableText(c.after, t, i18n.language),
      },
    ],
    [t, i18n.language, several, rackNames, looks, hostnames],
  );

  if (!cabling || cabling.cables.length === 0) {
    return (
      <Alert color="blue" variant="light" icon={<IconInfoCircle />} data-testid="cabling-none">
        {t('switchMigration.cabling.none')}
      </Alert>
    );
  }

  const setPlace = (member: number, place: { rack: string; unit: number } | null) =>
    onChange({
      target: {
        ...plan.target,
        members: plan.target.members.map((m, i) => {
          if (i + 1 !== member) return m;
          const { rack: _rack, unit: _unit, ...rest } = m;
          return place ? { ...rest, ...place } : rest;
        }),
      },
    });
  const cable = cabling.cables.find((c) => c.id === selected);
  const changed = cabling.cables.filter((c) => chosen[c.device]?.[c.port]).length;
  return (
    <Stack gap="sm" data-testid="cabling-section">
      {!locked && (
        <>
          <Group gap="sm" align="flex-end">
            <Box>
              <Text size="xs" fw={500} mb={4}>
                {t('switchMigration.cabling.strategy')}
              </Text>
              <SegmentedControl
                size="xs"
                value={strategy}
                onChange={(v) => onChange({ cabling: v as CablingStrategy })}
                data={CABLING_STRATEGIES.map((s) => ({
                  value: s,
                  label: t(`switchMigration.cabling.by.${s}`),
                }))}
                data-testid="cabling-strategy"
              />
            </Box>
            {cabling.places.map((p) => (
              <Place
                key={p.member}
                place={p}
                alone={cabling.places.length === 1}
                options={freePlaces(racks, sources, cabling.places, p.member)}
                onChange={(place) => setPlace(p.member, place)}
              />
            ))}
          </Group>
          <Text size="xs" c="dimmed">
            {t(`switchMigration.cabling.help.${strategy}`)}
          </Text>
        </>
      )}
      <Group gap="xs">
        {!locked && (
          <SegmentedControl
            size="xs"
            value={when}
            onChange={(v) => setWhen(v as When)}
            data={[
              { value: 'before', label: t('switchMigration.cabling.today') },
              { value: 'after', label: t('switchMigration.cabling.afterwards') },
            ]}
            data-testid="cabling-when"
          />
        )}
        <Badge variant="light" color="gray" tt="none">
          {t('switchMigration.cabling.sockets', { count: cabling.cables.length })}
        </Badge>
        {!locked && (
          <Badge
            variant="light"
            color={cabling.crossings.after < cabling.crossings.before ? 'teal' : 'gray'}
            tt="none"
            data-testid="cabling-crossings"
          >
            {t('switchMigration.cabling.crossings', cabling.crossings)}
          </Badge>
        )}
        {cabling.cables.some((c) => c[when]?.length) && (
          <Tooltip label={t('switchMigration.cabling.estimate')} multiline w={280}>
            <Badge variant="light" color="gray" tt="none" data-testid="cabling-lengths">
              {cableTotalsText(cableTotals(cabling.cables, when), i18n.language)}
            </Badge>
          </Tooltip>
        )}
        {changed > 0 && !locked && (
          <Button
            size="compact-xs"
            variant="subtle"
            leftSection={<IconArrowBackUp size={14} />}
            onClick={() =>
              onChange({
                ports: cabling.cables.reduce(
                  (ports, c) => withPort(ports, c.device, c.port, null),
                  chosen,
                ),
              })
            }
            data-testid="cabling-reset"
          >
            {t('switchMigration.port.reset')}
          </Button>
        )}
      </Group>
      <div className="ncv-cabling">
        <div className="ncv-cabling-racks">
          <Text size="xs" c="dimmed" mb={6} data-testid="cabling-help">
            {locked
              ? t('switchMigration.arrival.lockedHelp')
              : when === 'before'
                ? t('switchMigration.cabling.todayHelp')
                : cable
                  ? t('switchMigration.cabling.selected', { socket: socketName(cable, t) })
                  : t('switchMigration.cabling.dragHelp')}
          </Text>
          <Stack gap="md">
            {shown.map((rack) => (
              <CabledRack
                key={rack.id}
                rack={rack}
                when={when}
                result={result}
                sources={sources}
                looks={looks}
                selected={selected}
                onSelect={setSelected}
                onAssign={assign}
              />
            ))}
          </Stack>
        </div>
        {cable && (
          <SocketDetail
            cable={cable}
            result={result}
            vlans={looks.get(cable.id)?.vlans ?? ''}
            description={looks.get(cable.id)?.port.description}
            hostname={hostnames.get(cable.device) ?? cable.device}
            names={names}
            chosen={!locked && Boolean(chosen[cable.device]?.[cable.port])}
            locked={locked}
            onAssign={(target) => assign(cable.id, target)}
            onReset={() => onChange({ ports: withPort(chosen, cable.device, cable.port, null) })}
          />
        )}
      </div>
      <DataTable
        name="switch-cabling"
        data={cabling.cables}
        columns={columns}
        getRowId={(c) => c.id}
        selectedId={selected}
        onRowClick={(c) => setSelected((s) => (s === c.id ? null : c.id))}
        height={360}
      />
    </Stack>
  );
}

/** The rack and the unit of a member of the new switch. */
function Place({
  place,
  alone,
  options,
  onChange,
}: {
  place: MemberPlace;
  alone: boolean;
  options: ReturnType<typeof freePlaces>;
  onChange(place: { rack: string; unit: number } | null): void;
}) {
  const { t } = useTranslation();
  const own = options.find((o) => o.rack.id === place.rack);
  const units = own?.units ?? [];
  const withOwn =
    place.unit !== undefined && !units.includes(place.unit)
      ? [...units, place.unit].sort((a, b) => b - a)
      : units;
  const error = place.problem && t(`switchMigration.cabling.problem.${place.problem}`);
  return (
    <Group gap={4} align="flex-end" wrap="nowrap" data-testid="cabling-place">
      <Select
        size="xs"
        w={170}
        label={
          alone
            ? t('switchMigration.cabling.place')
            : t('switchMigration.cabling.placeOf', { n: place.member })
        }
        placeholder={t('switchMigration.cabling.noRack')}
        data={options
          .filter((o) => o.units.length > 0 || o.rack.id === place.rack)
          .map((o) => ({ value: o.rack.id, label: `${o.rack.site} · ${o.rack.name}` }))}
        value={own ? place.rack! : null}
        allowDeselect={false}
        onChange={(v) => {
          const unit = options.find((o) => o.rack.id === v)?.units[0];
          if (v && unit && v !== place.rack) onChange({ rack: v, unit });
        }}
        data-testid="cabling-rack"
      />
      <Select
        size="xs"
        w={76}
        aria-label={t('switchMigration.cabling.unit')}
        data={withOwn.map((u) => ({
          value: String(u),
          label: t('switchMigration.cabling.unitName', { unit: u }),
        }))}
        value={place.unit === undefined ? null : String(place.unit)}
        disabled={!own}
        allowDeselect={false}
        onChange={(v) => v && place.rack && onChange({ rack: place.rack, unit: Number(v) })}
        data-testid="cabling-unit"
      />
      {place.chosen && (
        <Tooltip label={t('switchMigration.cabling.oldPlace')}>
          <ActionIcon
            size="sm"
            mb={5}
            variant="subtle"
            onClick={() => onChange(null)}
            aria-label={t('switchMigration.cabling.oldPlace')}
            data-testid="cabling-place-reset"
          >
            <IconArrowBackUp size={14} />
          </ActionIcon>
        </Tooltip>
      )}
      {error && (
        <Tooltip label={error}>
          <Box mb={5} role="img" aria-label={error} data-testid="cabling-place-problem">
            <IconAlertTriangle size={16} color="var(--mantine-color-orange-6)" />
          </Box>
        </Tooltip>
      )}
    </Group>
  );
}

/** A socket: its port today and after the change, and what the new port has. */
function SocketDetail({
  cable,
  result,
  vlans,
  description,
  hostname,
  names,
  chosen,
  locked,
  onAssign,
  onReset,
}: {
  cable: PlannedCable;
  result: SwitchConversion;
  vlans: string;
  description: string | undefined;
  hostname: string;
  names: string[];
  chosen: boolean;
  locked: boolean;
  onAssign(target: string): void;
  onReset(): void;
}) {
  const { t, i18n } = useTranslation();
  const field = (label: string, value: string) => (
    <div>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
        {value || '—'}
      </Text>
    </div>
  );
  const lines = cable.target ? interfaceLines(result.config, cable.target) : '';
  return (
    <Stack gap="xs" className="ncv-cabling-detail" data-testid="cabling-detail">
      <Text fw={700}>{[socketName(cable, t), cable.label].filter(Boolean).join(' · ')}</Text>
      {field(t('switchMigration.port.vlans'), vlans)}
      {description && field(t('switchMigration.port.description'), description)}
      {field(
        t('switchMigration.cabling.today'),
        [`${hostname} ${cable.port}`, cableText(cable.before, t, i18n.language)]
          .filter(Boolean)
          .join(' · '),
      )}
      <Group gap={4} align="flex-end" wrap="nowrap">
        <Select
          size="xs"
          style={{ flex: 1 }}
          label={t('switchMigration.port.target')}
          description={cableText(cable.after, t, i18n.language)}
          data={names}
          value={cable.target ?? null}
          placeholder={t('switchMigration.port.none')}
          searchable
          allowDeselect={false}
          disabled={locked}
          onChange={(v) => v && onAssign(v)}
          data-testid="cabling-target"
        />
        {chosen && (
          <Tooltip label={t('switchMigration.port.auto')}>
            <ActionIcon
              size="sm"
              mb={5}
              variant="subtle"
              onClick={onReset}
              aria-label={t('switchMigration.port.auto')}
              data-testid="cabling-auto"
            >
              <IconArrowBackUp size={14} />
            </ActionIcon>
          </Tooltip>
        )}
      </Group>
      {lines && (
        <div>
          <Text size="xs" c="dimmed" mb={4}>
            {t('switchMigration.cabling.newConfig')}
          </Text>
          <Code block fz={11} data-testid="cabling-config">
            {lines}
          </Code>
        </div>
      )}
    </Stack>
  );
}
