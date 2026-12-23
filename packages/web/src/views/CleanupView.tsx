// The cleanup report of a device (#20, part 2): rules never used or that can go, objects not
// used or duplicated, broken groups. The report comes from the core, through the worker.

import {
  Alert,
  Badge,
  Box,
  Button,
  Code,
  CopyButton,
  Group,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import {
  hitsCommands,
  hitsSummary,
  isFirewall,
  isWirelessCluster,
  NO_TRAFFIC_DAYS,
  type CleanupCode,
  type CleanupFinding,
  type CleanupRef,
  type CleanupReport,
  type DeviceModel,
  type Severity,
} from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import type { TFunction } from 'i18next';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTable } from './DataTable';
import { SEVERITIES, SEVERITY_COLOR } from './problems';
import { SourceButton, useDeviceView } from './source';

/** "4 · Filiali-verso-Sede", "MGMT-ACCESS 20", "LAN-HQ": a rule or an object in a few words. */
export function refLabel(ref: CleanupRef): string {
  switch (ref.kind) {
    case 'policy':
      return ref.name ? `${ref.label ?? ref.id} · ${ref.name}` : (ref.label ?? ref.id ?? '');
    case 'acl-entry':
      return `${ref.acl ?? ref.name} ${ref.id ?? ref.text ?? ''}`.trim();
    default:
      return ref.name;
  }
}

/** The texts of a finding: title, why and what to do, in the language of the page. */
export function findingText(f: CleanupFinding, t: TFunction) {
  const values = {
    subject: refLabel(f.subject),
    related: f.related.map(refLabel).join(', '),
    names: (f.names ?? []).join(', '),
    kind: t(`cleanup.kind.${f.subject.kind}`),
    count: f.hits?.count ?? 0,
    lastHit: f.hits?.lastHit ?? '',
    idle: f.hits?.idle ?? 0,
    period: f.hits?.period ?? 0,
    days: NO_TRAFFIC_DAYS,
  };
  const key = `cleanup.code.${f.code}`;
  // The counters say more or less: since when they run, the last hit, a short period.
  const variant = f.sameAction
    ? 'whySame'
    : f.hits?.weak
      ? 'whyWeak'
      : f.hits && f.hits.count > 0 && f.hits.lastHit
        ? 'whyLast'
        : f.hits && f.hits.period === undefined
          ? 'whyNoPeriod'
          : 'why';
  return {
    title: t(`${key}.title`),
    why: t([`${key}.${variant}`, `${key}.why`], values),
    fix: t(f.sameAction ? `${key}.fixSame` : `${key}.fix`, values),
  };
}

/** The marks of the cleanup on a rule: shadowed, redundant, partly covered. */
export const RULE_MARKS: CleanupCode[] = [
  'policy-shadowed',
  'policy-redundant',
  'policy-partly-covered',
  'policy-unknown-object',
  'acl-entry-shadowed',
  'acl-entry-partly-covered',
];

export function CleanupMark({ finding }: { finding: CleanupFinding }) {
  const { t } = useTranslation();
  const mark = t(`cleanup.mark.${finding.code}`);
  const label =
    finding.related.length > 0
      ? t('cleanup.markBy', { mark, related: finding.related.map(refLabel).join(', ') })
      : mark;
  return (
    <Badge
      size="xs"
      variant="light"
      color={SEVERITY_COLOR[finding.severity]}
      tt="none"
      title={findingText(finding, t).why}
      data-cleanup={finding.code}
    >
      {label}
    </Badge>
  );
}

type Filter = 'all' | Severity;

export function CleanupView({
  model,
  report,
  onOpenPolicy,
  onOpenAcl,
}: {
  model: DeviceModel;
  report: CleanupReport | null;
  onOpenPolicy(context: string, id: string): void;
  onOpenAcl(name: string): void;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<Filter>('all');
  const [code, setCode] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const findings = useMemo(() => report?.findings ?? [], [report]);
  const rows = useMemo(() => findings.map((f, i) => ({ id: String(i), finding: f })), [findings]);
  const counts = useMemo(() => {
    const out: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
    for (const f of findings) out[f.severity]++;
    return out;
  }, [findings]);
  const codes = useMemo(() => [...new Set(findings.map((f) => f.code))], [findings]);
  const data = rows.filter(
    (r) =>
      (filter === 'all' || r.finding.severity === filter) && (!code || r.finding.code === code),
  );
  const multi = model.contexts.length > 1;

  type Row = (typeof rows)[number];
  const columns = useMemo<ColumnDef<Row, unknown>[]>(
    () => [
      {
        id: 'severity',
        header: t('cleanup.col.severity'),
        accessorFn: (r) => t(`problems.severity.${r.finding.severity}`),
        cell: (c) => (
          <Badge
            size="sm"
            variant="light"
            color={SEVERITY_COLOR[c.row.original.finding.severity]}
            tt="none"
            data-severity={c.row.original.finding.severity}
          >
            {c.getValue<string>()}
          </Badge>
        ),
      },
      ...(multi
        ? [
            {
              id: 'context',
              header: t('cleanup.col.context'),
              accessorFn: (r: Row) => r.finding.context ?? '',
            } as ColumnDef<Row, unknown>,
          ]
        : []),
      {
        id: 'problem',
        header: t('cleanup.col.problem'),
        accessorFn: (r) => findingText(r.finding, t).title,
      },
      {
        id: 'subject',
        header: t('cleanup.col.subject'),
        accessorFn: (r) =>
          `${t(`cleanup.kind.${r.finding.subject.kind}`)} ${refLabel(r.finding.subject)}`,
        cell: (c) => (
          <Text span size="sm">
            <Text span size="xs" c="dimmed">
              {t(`cleanup.kind.${c.row.original.finding.subject.kind}`)}{' '}
            </Text>
            <Text span ff="monospace" size="sm">
              {refLabel(c.row.original.finding.subject)}
            </Text>
          </Text>
        ),
      },
      {
        id: 'related',
        header: t('cleanup.col.related'),
        accessorFn: (r) =>
          [...r.finding.related.map(refLabel), ...(r.finding.names ?? [])].join(', '),
      },
      {
        id: 'why',
        header: t('cleanup.why'),
        accessorFn: (r) => findingText(r.finding, t).why,
        meta: { exportOnly: true },
      },
      {
        id: 'fix',
        header: t('cleanup.fix'),
        accessorFn: (r) => findingText(r.finding, t).fix,
        meta: { exportOnly: true },
      },
      {
        id: 'src',
        header: '',
        enableSorting: false,
        cell: (c) => <SourceButton src={c.row.original.finding.subject.src} />,
      },
    ],
    [t, multi],
  );

  const current = rows.find((r) => r.id === selected)?.finding ?? null;

  return (
    <Stack gap="md" p="md" data-testid="view-cleanup">
      <Text size="sm" c="dimmed">
        {t('cleanup.intro')}
      </Text>
      <Group gap="md" wrap="wrap" align="flex-end">
        <SegmentedControl
          size="xs"
          value={filter}
          onChange={(v) => setFilter(v as Filter)}
          data={[
            { value: 'all', label: `${t('cleanup.all')} (${findings.length})` },
            ...SEVERITIES.map((s) => ({
              value: s,
              label: `${t(`problems.severity.${s}`)} (${counts[s]})`,
            })),
          ]}
          data-testid="cleanup-severity"
        />
        <Select
          size="xs"
          w={260}
          placeholder={t('cleanup.col.problem')}
          data={codes.map((c) => ({ value: c, label: t(`cleanup.code.${c}.title`) }))}
          value={code}
          onChange={setCode}
          clearable
          data-testid="cleanup-code"
        />
      </Group>
      {report && report.notJudged > 0 && (
        <Alert color="orange" variant="light" p="xs" data-testid="cleanup-not-judged">
          <Text size="xs">{t('cleanup.notJudged', { count: report.notJudged })}</Text>
        </Alert>
      )}
      <HitsNote model={model} />
      <DataTable
        name="cleanup"
        data={data}
        columns={columns}
        getRowId={(r) => r.id}
        selectedId={selected}
        onRowClick={(r) => setSelected(r.id)}
        height={420}
        empty={t('cleanup.none')}
      />
      {current && (
        <FindingDetail finding={current} onOpenPolicy={onOpenPolicy} onOpenAcl={onOpenAcl} />
      )}
    </Stack>
  );
}

function FindingDetail({
  finding,
  onOpenPolicy,
  onOpenAcl,
}: {
  finding: CleanupFinding;
  onOpenPolicy(context: string, id: string): void;
  onOpenAcl(name: string): void;
}) {
  const { t } = useTranslation();
  const text = findingText(finding, t);
  const s = finding.subject;
  return (
    <Paper withBorder p="sm" data-testid="cleanup-detail" data-code={finding.code}>
      <Group justify="space-between" mb="xs" wrap="wrap">
        <Group gap="xs">
          <Badge color={SEVERITY_COLOR[finding.severity]} variant="light" tt="none">
            {t(`problems.severity.${finding.severity}`)}
          </Badge>
          <Title order={5}>{text.title}</Title>
        </Group>
        <Group gap="xs">
          {s.kind === 'policy' && s.id && finding.context && (
            <Button
              size="xs"
              variant="light"
              onClick={() => onOpenPolicy(finding.context!, s.id!)}
              data-testid="cleanup-open-policy"
            >
              {t('cleanup.openPolicy')}
            </Button>
          )}
          {(s.kind === 'acl-entry' || s.kind === 'acl') && (
            <Button
              size="xs"
              variant="light"
              onClick={() => onOpenAcl(s.acl ?? s.name)}
              data-testid="cleanup-open-acl"
            >
              {t('cleanup.openAcl')}
            </Button>
          )}
        </Group>
      </Group>
      <Stack gap={6}>
        <RefLine item={s} />
        <Box>
          <Text size="xs" c="dimmed">
            {t('cleanup.why')}
          </Text>
          <Text size="sm" data-testid="cleanup-why">
            {text.why}
          </Text>
        </Box>
        <Box>
          <Text size="xs" c="dimmed">
            {t('cleanup.fix')}
          </Text>
          <Text size="sm">{text.fix}</Text>
        </Box>
        {finding.related.length > 0 && (
          <Box>
            <Text size="xs" c="dimmed">
              {t('cleanup.related')}
            </Text>
            <Stack gap={2}>
              {finding.related.map((r, i) => (
                <RefLine key={i} item={r} />
              ))}
            </Stack>
          </Box>
        )}
      </Stack>
    </Paper>
  );
}

/**
 * What the hit counters of the shows add (#44): since when they run, or, without them, the
 * commands that read them.
 */
function HitsNote({ model }: { model: DeviceModel }) {
  const { t } = useTranslation();
  const { state } = useDeviceView();
  const summary = useMemo(() => hitsSummary(model, state), [model, state]);
  const fortios = model.os === 'fortios';
  // Counters are read for FortiOS policies and Cisco access lists only.
  // Aruba Instant (#85) has no command with the hits of its access rules.
  if (
    isWirelessCluster(model) ||
    (!fortios && (isFirewall(model) || !model.contexts.some((c) => c.acls.length > 0)))
  )
    return (
      <Text size="xs" c="dimmed">
        {t('cleanup.hitCount')}
      </Text>
    );
  if (summary) {
    const key = fortios ? 'cleanup.hits.fortios' : 'cleanup.hits.cisco';
    return (
      <Stack gap={2} data-testid="cleanup-hits">
        <Text size="xs" c="dimmed">
          {summary.days !== undefined
            ? t(`${key}.period`, {
                count: summary.rules,
                since: summary.since ?? '',
                days: summary.days,
              })
            : t(`${key}.noPeriod`, { count: summary.rules })}
        </Text>
        {summary.days !== undefined && summary.days < NO_TRAFFIC_DAYS && (
          <Text size="xs" c="orange">
            {t('cleanup.hits.weak', { days: NO_TRAFFIC_DAYS })}
          </Text>
        )}
        {summary.clockUnset && (
          <Text size="xs" c="dimmed">
            {t('cleanup.hits.clockUnset')}
          </Text>
        )}
      </Stack>
    );
  }
  const commands = fortios ? hitsCommands(model) : 'show version\nshow ip access-lists';
  return (
    <Stack gap={4} data-testid="cleanup-hits-missing">
      <Text size="xs" c="dimmed">
        {t(fortios ? 'cleanup.hits.missingFortios' : 'cleanup.hits.missingCisco', {
          days: NO_TRAFFIC_DAYS,
        })}
      </Text>
      <Group gap="xs" align="flex-start" wrap="nowrap">
        <Code
          block
          style={{ flex: 1, maxHeight: 160, overflow: 'auto' }}
          data-testid="hits-commands"
        >
          {commands}
        </Code>
        <CopyButton value={commands}>
          {({ copied, copy }) => (
            <Button size="xs" variant="light" onClick={copy} data-testid="hits-copy">
              {copied ? t('cleanup.hits.copied') : t('cleanup.hits.copy')}
            </Button>
          )}
        </CopyButton>
      </Group>
    </Stack>
  );
}

function RefLine({ item }: { item: CleanupRef }) {
  const { t } = useTranslation();
  return (
    <Group gap={6} wrap="nowrap">
      <Text span size="xs" c="dimmed">
        {t(`cleanup.kind.${item.kind}`)}
      </Text>
      <Text span size="sm" ff="monospace" style={{ overflowWrap: 'anywhere' }}>
        {refLabel(item)}
        {item.kind === 'acl-entry' && item.id && item.text ? ` · ${item.text}` : ''}
        {item.kind !== 'acl-entry' && item.text ? ` · ${item.text}` : ''}
      </Text>
      <SourceButton src={item.src} />
    </Group>
  );
}
