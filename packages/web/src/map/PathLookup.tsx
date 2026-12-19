// The policy lookup across the sites (#30): the form of the flow, and the ways it takes from
// one device to the next, there and back, grouped by outcome. A way chosen is lit on the map.
// The answers come from the core (lookupPath).

import { Badge, Box, Button, Group, Paper, Select, Stack, Text, Tooltip } from '@mantine/core';
import { IconRoute } from '@tabler/icons-react';
import {
  isCertain,
  lookupPath,
  type FirewallLookup,
  type Flow,
  type FlowPath,
  type Infrastructure,
  type PathDeviceOf,
  type PathEnd,
  type PathHop,
  type PathLookup,
  type PathNote,
  type PathOutcome,
  type PathRoute,
  type Src,
  type SwitchLookup,
  type Tri,
} from '@ncv/core';
import type { TFunction } from 'i18next';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FirewallResult,
  FlowForm,
  policyLabel,
  securityLevelText,
  SwitchResult,
} from '../views/FlowLookup';
import type { MapTrace } from '../state/infra';
import {
  DeviceViewContext,
  openSource,
  sourceRange,
  useDeviceView,
  type DeviceViewApi,
} from '../views/source';

/** What a way lights on the map: its devices and its links, there and back. */
export function traceOf(route: PathRoute): MapTrace {
  const devices = new Set<string>();
  const links = new Set<string>();
  for (const way of [route.forward, ...route.back]) {
    for (const h of way.hops) {
      devices.add(h.device);
      for (const id of h.link?.ids ?? []) links.add(id);
    }
  }
  return { kind: 'path', devices: [...devices], links: [...links] };
}

export const OUTCOME_COLOR: Record<PathOutcome, string> = {
  'both-ways': 'teal',
  'one-way': 'orange',
  blocked: 'red',
  leaves: 'blue',
  stopped: 'gray',
};

const RESULT_COLOR: Record<Tri, string> = { yes: 'teal', no: 'red', maybe: 'orange' };

const START_SEPARATOR = '\u0000';

/** The button that opens the form. */
export function PathButton({ onClick }: { onClick(): void }) {
  const { t } = useTranslation();
  return (
    <Button
      size="xs"
      variant="light"
      leftSection={<IconRoute size={14} />}
      onClick={onClick}
      data-testid="path-open"
    >
      {t('pathLookup.open')}
    </Button>
  );
}

/** The form of the flow, and the ways it takes once tried. */
export function PathPanel({
  infra,
  deviceOf,
  onOpenFile,
  onClose,
  onTrace,
  traceLabel,
  lights = false,
}: {
  infra: Infrastructure;
  deviceOf: PathDeviceOf;
  onOpenFile(id: string, line?: number, at?: readonly [number, number]): void;
  onClose(): void;
  /** A way chosen: lit on the map, or the map opened on it. Null when nothing is chosen. */
  onTrace(route: PathRoute | null): void;
  /** The text of the button that shows a way. */
  traceLabel: string;
  /**
   * The map is next to the form: a way stays chosen, and the first one is lit at once. Without
   * it the button only opens the map on the way.
   */
  lights?: boolean;
}) {
  const { t } = useTranslation();
  const [start, setStart] = useState<string | null>(null);
  const [result, setResult] = useState<PathLookup | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  // The devices that route, with their VDOMs: where the flow may start.
  const starts = useMemo(
    () =>
      infra.devices
        .filter((d) => !d.managedBy)
        .flatMap((d) =>
          (d.contexts.length > 0 ? d.contexts : ['']).map((c) => ({
            value: `${d.key}${START_SEPARATOR}${c}`,
            label: c ? `${d.hostname} · ${c}` : d.hostname,
          })),
        ),
    [infra.devices],
  );
  const choose = (index: number | null, r: PathLookup | null = result) => {
    if (!lights) {
      if (index !== null && r) onTrace(r.routes[index]!);
      return;
    }
    setChosen(index);
    onTrace(index === null || !r ? null : r.routes[index]!);
  };
  const run = (flow: Flow) => {
    const [device, context] = start ? start.split(START_SEPARATOR) : [];
    const r = lookupPath(
      infra,
      deviceOf,
      flow,
      device ? { start: { device, ...(context ? { context } : {}) } } : {},
    );
    setResult(r);
    // Next to the map, the first way of the first group is lit at once.
    if (lights) choose(r.groups[0]?.routes[0] ?? null, r);
  };
  const close = () => {
    if (lights) onTrace(null);
    onClose();
  };
  return (
    <Box data-testid="path-panel">
      <Text fw={600} size="sm">
        {t('pathLookup.title')}
      </Text>
      <Text size="xs" c="dimmed" mb="xs">
        {t('pathLookup.help')}
      </Text>
      <FlowForm
        onLookup={run}
        onClose={close}
        extra={
          <Select
            w={240}
            size="xs"
            label={t('pathLookup.start')}
            placeholder={t('pathLookup.startAuto')}
            data={starts}
            value={start}
            onChange={setStart}
            searchable
            clearable
            data-testid="path-start"
          />
        }
      />
      {result && (
        <PathResult
          result={result}
          infra={infra}
          chosen={chosen}
          onChoose={choose}
          onOpenFile={onOpenFile}
          traceLabel={traceLabel}
          lights={lights}
        />
      )}
    </Box>
  );
}

function PathResult({
  result,
  infra,
  chosen,
  onChoose,
  onOpenFile,
  traceLabel,
  lights,
}: {
  result: PathLookup;
  infra: Infrastructure;
  chosen: number | null;
  onChoose(index: number | null): void;
  onOpenFile(id: string, line?: number, at?: readonly [number, number]): void;
  traceLabel: string;
  lights: boolean;
}) {
  const { t } = useTranslation();
  const host = (key: string) => infra.devices.find((d) => d.key === key)?.hostname ?? key;
  return (
    <Stack gap="sm" mt="sm" data-testid="path-result">
      <Text size="sm" data-testid="path-summary">
        {result.starts.length > 0
          ? t('pathLookup.summary', {
              ways: t('pathLookup.ways', { count: result.routes.length }),
              starts: result.starts
                .map(
                  (s) =>
                    `${host(s.device)}${s.context && hasContexts(infra, s.device) ? ` · ${s.context}` : ''}`,
                )
                .join(', '),
            })
          : t('pathLookup.noStart')}
      </Text>
      {result.truncated && (
        <Text size="sm" c="orange" data-testid="path-truncated">
          {t('pathLookup.truncated', { count: result.routes.length })}
        </Text>
      )}
      {result.groups.map((g) => (
        <Stack
          key={`${g.outcome}-${g.certain}`}
          gap={6}
          data-testid="path-group"
          data-outcome={g.outcome}
          data-certain={g.certain}
        >
          <Group gap="xs" wrap="nowrap" align="flex-start">
            <Badge
              color={OUTCOME_COLOR[g.outcome]}
              variant="filled"
              tt="none"
              style={{ flexShrink: 0 }}
            >
              {t(`pathLookup.outcome.${g.outcome}`)}
            </Badge>
            {!g.certain && (
              <Tooltip label={t('lookup.toVerifyHelp')} multiline w={280}>
                <Badge color="orange" variant="light" tt="none" style={{ flexShrink: 0 }}>
                  {t('lookup.toVerify')}
                </Badge>
              </Tooltip>
            )}
            <Text size="sm">
              {t(`pathLookup.outcomeHelp.${g.outcome}`)}{' '}
              <Text span c="dimmed" size="sm">
                ({t('pathLookup.ways', { count: g.routes.length })})
              </Text>
            </Text>
          </Group>
          {g.routes.map((i) => (
            <RouteCard
              key={i}
              index={i}
              route={result.routes[i]!}
              selected={chosen === i}
              onChoose={() => onChoose(chosen === i ? null : i)}
              lights={lights}
              onOpenFile={onOpenFile}
              infra={infra}
              traceLabel={traceLabel}
            />
          ))}
        </Stack>
      ))}
    </Stack>
  );
}

function hasContexts(infra: Infrastructure, key: string): boolean {
  return (infra.devices.find((d) => d.key === key)?.contexts.length ?? 0) > 1;
}

/** "FGT-BR1 → FGT-HQ → …": the devices of the way there. */
function wayTitle(way: FlowPath, infra: Infrastructure): string {
  return way.hops
    .map((h) => (hasContexts(infra, h.device) ? `${h.hostname} · ${h.context}` : h.hostname))
    .join(' → ');
}

function RouteCard({
  index,
  route,
  selected,
  onChoose,
  onOpenFile,
  infra,
  traceLabel,
  lights,
}: {
  index: number;
  route: PathRoute;
  selected: boolean;
  onChoose(): void;
  onOpenFile(id: string, line?: number, at?: readonly [number, number]): void;
  infra: Infrastructure;
  traceLabel: string;
  lights: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Paper
      withBorder
      p="xs"
      data-testid="path-route"
      data-index={index}
      data-outcome={route.outcome}
      data-selected={selected}
      style={selected ? { borderColor: 'var(--mantine-color-blue-filled)' } : undefined}
    >
      <Group justify="space-between" gap="xs" wrap="nowrap" align="flex-start">
        <Text size="sm" fw={600} data-testid="path-route-title">
          {t('pathLookup.way', { n: index + 1 })}: {wayTitle(route.forward, infra) || '—'}
        </Text>
        <Button
          size="compact-xs"
          variant={lights && selected ? 'filled' : 'light'}
          onClick={onChoose}
          data-testid="path-route-show"
          style={{ flexShrink: 0 }}
        >
          {traceLabel}
        </Button>
      </Group>
      <Way
        title={t('pathLookup.there')}
        way={route.forward}
        onOpenFile={onOpenFile}
        infra={infra}
        testId="path-forward"
      />
      {route.back.map((b, i) => (
        <Way
          key={i}
          title={route.back.length > 1 ? t('pathLookup.backN', { n: i + 1 }) : t('pathLookup.back')}
          way={b}
          onOpenFile={onOpenFile}
          infra={infra}
          testId="path-back"
        />
      ))}
      {route.back.length === 0 && route.forward.end.kind !== 'blocked' && (
        <Text size="xs" c="dimmed" mt={4} data-testid="path-no-back">
          {t('pathLookup.noBack')}
        </Text>
      )}
    </Paper>
  );
}

function Way({
  title,
  way,
  onOpenFile,
  infra,
  testId,
}: {
  title: string;
  way: FlowPath;
  onOpenFile(id: string, line?: number, at?: readonly [number, number]): void;
  infra: Infrastructure;
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <Box mt={6} data-testid={testId} data-end={way.end.kind} data-result={way.result}>
      <Text size="xs" fw={700} c="dimmed" tt="uppercase">
        {title}
      </Text>
      <Stack gap={2} mt={2}>
        {way.hops.map((h, i) => (
          <Hop key={i} hop={h} onOpenFile={onOpenFile} infra={infra} />
        ))}
        <Text size="sm" data-testid="path-end" data-end={way.end.kind}>
          {endText(way.end, t, (key) => infra.devices.find((d) => d.key === key)?.hostname ?? key)}
        </Text>
      </Stack>
    </Box>
  );
}

function decisionText(hop: PathHop, t: TFunction): string {
  const f = hop.firewall;
  if (f) {
    const d = f.decision;
    switch (d.kind) {
      case 'policy':
        return t('pathLookup.decision.policy', { policy: policyLabel(d.policy) });
      case 'intrazone':
        return t('pathLookup.decision.intrazone', { zone: d.zone });
      case 'local-in':
      case 'local-out':
        return t(
          `pathLookup.decision.${d.kind}${d.kind === 'local-in' && d.noRuleset ? '-no-ruleset' : ''}`,
          { interface: d.interface },
        );
      case 'implicit-accept':
        return t(`pathLookup.decision.implicit-accept${d.noRuleset ? '-no-ruleset' : ''}`);
      case 'security-level':
        return securityLevelText(d, t);
      case 'layer-cleanup':
        return t(`lookup.decision.layer-cleanup-${d.action}`, { layer: d.layer });
      default:
        return t(`pathLookup.decision.${d.kind}`);
    }
  }
  const s = hop.switch;
  if (s) {
    const d = s.decision;
    if (d.kind === 'acl') {
      return t('lookup.switchDecision.acl', {
        name: d.point.name,
        direction: t(`acls.direction.${d.point.direction}`),
        interface: d.point.interface,
      });
    }
    if (d.kind === 'local-in')
      return t('lookup.switchDecision.local-in', { interface: d.interface });
    return t(`lookup.switchDecision.${d.kind}`);
  }
  return '';
}

function noteText(note: PathNote, t: TFunction): string {
  const names = note.names ?? [];
  return t(`pathLookup.note.${note.code}`, {
    name: names[0] ?? '',
    other: names[1] ?? '',
    list: names.join(', '),
  });
}

function linkText(hop: PathHop, t: TFunction): string | null {
  const l = hop.link;
  if (!l) return null;
  const kind =
    l.kind === 'next-hop' || l.kind === 'vdom-link'
      ? t(`pathLookup.link.${l.kind}`)
      : t(`map.kind.${l.kind}`);
  const how = l.manual ? t('map.manual') : l.verified ? t('map.verified') : t('map.inferred');
  return t('pathLookup.link.text', {
    from: l.from,
    to: l.to,
    kind,
    how,
    ...(l.gateway ? { gateway: l.gateway } : {}),
  });
}

function Hop({
  hop,
  onOpenFile,
  infra,
}: {
  hop: PathHop;
  onOpenFile(id: string, line?: number, at?: readonly [number, number]): void;
  infra: Infrastructure;
}) {
  const { t } = useTranslation();
  const outer = useDeviceView();
  const [detail, setDetail] = useState(false);
  const link = linkText(hop, t);
  const where = hasContexts(infra, hop.device) ? ` · ${hop.context}` : '';
  const lookup: FirewallLookup | SwitchLookup | undefined = hop.firewall ?? hop.switch;
  // The details of the device open its own file at the lines of its rules.
  const api = useMemo<DeviceViewApi>(
    () => ({
      ...outer,
      showSource: (src: Src) => openSource(onOpenFile, hop.file, src),
    }),
    [outer, onOpenFile, hop.file],
  );
  const certain = hop.firewall
    ? isCertain(hop.firewall)
    : hop.switch
      ? hop.switch.certain
      : hop.result !== 'maybe';
  return (
    <Box data-testid="path-hop" data-device={hop.device} data-result={hop.result}>
      {link && (
        <Text size="xs" c="dimmed" pl={4} data-testid="path-link" data-kind={hop.link!.kind}>
          ↓ {link}
        </Text>
      )}
      <Group gap={6} wrap="nowrap" align="flex-start">
        <Badge
          size="xs"
          variant="light"
          tt="none"
          color={RESULT_COLOR[hop.result]}
          style={{ flexShrink: 0, overflow: 'visible' }}
        >
          {t(`pathLookup.result.${hop.result}`)}
        </Badge>
        <Text size="sm" style={{ minWidth: 0 }}>
          <Text
            span
            fw={600}
            c="blue"
            style={{ cursor: 'pointer' }}
            onClick={() => onOpenFile(hop.file)}
            data-testid="path-hop-device"
          >
            {hop.hostname}
            {where}
          </Text>{' '}
          <Text span c="dimmed" size="xs">
            {hop.flow.ingress ?? '—'} → {hop.egress ?? '—'}
          </Text>{' '}
          {decisionText(hop, t)}
          {!certain && hop.result === 'yes' && (
            <Text span c="orange" size="xs">
              {' '}
              ({t('lookup.toVerify')})
            </Text>
          )}
        </Text>
        {lookup && (
          <Button
            size="compact-xs"
            variant="subtle"
            onClick={() => setDetail((d) => !d)}
            data-testid="path-hop-detail"
            style={{ flexShrink: 0, marginLeft: 'auto' }}
          >
            {detail ? t('pathLookup.hideDetail') : t('pathLookup.detail')}
          </Button>
        )}
      </Group>
      {hop.notes.map((n, i) => (
        <Text key={i} size="xs" pl={4} c={noteColor(n)} data-testid="path-note" data-code={n.code}>
          {noteText(n, t)}
        </Text>
      ))}
      {lookup && detail && (
        <DeviceViewContext.Provider value={api}>
          <Box pl="md">
            {hop.firewall ? (
              <FirewallResult
                lookup={hop.firewall}
                onShowPolicy={(id) => {
                  const p = hop.firewall!.steps.find((s) => s.policy.id === id)?.policy;
                  openSource(onOpenFile, hop.file, p?.src);
                }}
              />
            ) : (
              <SwitchResult
                lookup={hop.switch!}
                onShowAcl={(name) => {
                  const acl = hop.switch!.points.find((p) => p.name === name)?.lookup?.acl;
                  onOpenFile(hop.file, acl ? sourceRange(acl.src)?.[0] : undefined);
                }}
              />
            )}
          </Box>
        </DeviceViewContext.Provider>
      )}
    </Box>
  );
}

function noteColor(note: PathNote): string | undefined {
  switch (note.code) {
    case 'rpf-fails':
    case 'no-session':
    case 'asymmetric':
    case 'reply-blocked':
      return 'red';
    case 'rpf-maybe':
    case 'start-several':
      return 'orange';
    default:
      return 'dimmed';
  }
}

export function endText(end: PathEnd, t: TFunction, host: (key: string) => string): string {
  switch (end.kind) {
    case 'delivered':
    case 'device':
    case 'internet':
      return t(`pathLookup.end.${end.kind}`, { interface: end.interface });
    case 'outside':
      return end.gateway
        ? t('pathLookup.end.outsideGateway', { interface: end.interface, gateway: end.gateway })
        : t('pathLookup.end.outside', { interface: end.interface });
    case 'unknown-next':
      return t('pathLookup.end.unknown-next', {
        interface: end.interface,
        list: end.candidates.map(host).join(', '),
      });
    case 'dynamic-route':
      return t('pathLookup.end.dynamic-route', { list: end.interfaces.join(', ') });
    default:
      return t(`pathLookup.end.${end.kind}`);
  }
}
