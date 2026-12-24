import {
  Badge,
  Box,
  Checkbox,
  CloseButton,
  Group,
  Paper,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconSearch } from '@tabler/icons-react';
import {
  findingsByPolicy,
  isIpv4,
  isAbout,
  lookupFirewall,
  policyHitsOf,
  policyMatchesIp,
  resolveAddress,
  resolveService,
  serviceText,
  type DeviceModel,
  type CleanupFinding,
  type CleanupReport,
  type FirewallPolicy,
  type Flow,
  type IpMatch,
  type LogicalContext,
  type ModelWarningCode,
  type PolicyHits,
} from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { CleanupMark, findingText, RULE_MARKS } from './CleanupView';
import { DataTable } from './DataTable';
import { SEVERITY_COLOR } from './problems';
import { FirewallResult, FlowPanel, policyLabel, ResultBadge } from './FlowLookup';
import { SourceButton, useDeviceView, Value } from './source';
import { addressText } from './values';
import { HitsCell, PolicyHitsDetail } from './hits';

type Match = { source: IpMatch | null; destination: IpMatch | null };
const specific = (m: Match) =>
  (m.source !== null && m.source !== 'any') || (m.destination !== null && m.destination !== 'any');
/** The interfaces of a side of a rule; none is any (ASA global and outbound rules). */
const sideOf = (names: string[]) => (names.length > 0 ? names.join(', ') : 'any');
const pairOf = (p: FirewallPolicy) => `${sideOf(p.srcintf)} → ${sideOf(p.dstintf)}`;
/** The access list of a rule written as a line (ASA) and where it is applied. */
/** "accept", "deny", or the inline layer a Check Point rule opens (#49). */
function actionText(p: FirewallPolicy, t: TFunction): string {
  return p.action === 'layer' && p.inlineLayer
    ? t('policies.applyLayer', { layer: p.inlineLayer })
    : p.action;
}

const rulesetOf = (p: FirewallPolicy) =>
  p.ruleset ? `${p.ruleset}${p.binding ? ` (${p.binding})` : ''}` : '';

export function PoliciesView({
  model,
  context,
  cleanup,
  initialPolicy = null,
}: {
  model: DeviceModel;
  context: LogicalContext;
  cleanup?: CleanupReport | null;
  initialPolicy?: number | null;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [debounced] = useDebouncedValue(query.trim(), 250);
  const ip = isIpv4(debounced) ? debounced : null;
  const [mode, setMode] = useState<'list' | 'pairs'>('list');
  const [onlyWarnings, setOnlyWarnings] = useState(false);
  const [selected, setSelected] = useState<number | null>(initialPolicy);
  const { state } = useDeviceView();
  // What the cleanup says of each policy: shadowed, redundant, partly covered (#20, part 2).
  const marks = useMemo(() => {
    const out = new Map<string, CleanupFinding[]>();
    for (const [id, list] of findingsByPolicy(cleanup, context.name)) {
      const kept = list.filter((f) => RULE_MARKS.includes(f.code));
      if (kept.length > 0) out.set(id, kept);
    }
    return out;
  }, [cleanup, context]);
  const marksOf = (p: FirewallPolicy) => marks.get(String(p.id)) ?? [];
  // The hit counters of the shows (#44), by policy ID.
  const hits = useMemo(() => policyHitsOf(state, model, context.name), [state, model, context]);
  const [flowOpen, setFlowOpen] = useState(false);
  const [flow, setFlow] = useState<Flow | null>(null);
  // The lookup follows the VDOM shown: changing VDOM looks the same flow up again.
  const lookup = useMemo(
    () => (flow ? lookupFirewall(model, context.name, flow, state) : null),
    [flow, model, context, state],
  );
  const steps = useMemo(() => new Map((lookup?.steps ?? []).map((s) => [s.policy, s])), [lookup]);
  const decided = lookup?.decision.kind === 'policy' ? lookup.decision.policy : null;
  const interfaces = useMemo(
    () =>
      model.interfaces
        .filter((i) => model.contexts.length === 1 || !i.context || i.context === context.name)
        .map((i) => i.name),
    [model, context],
  );

  // Warnings of the policies of this VDOM.
  const warnings = useMemo(() => {
    const out = new Map<FirewallPolicy, ModelWarningCode[]>();
    for (const w of model.warnings) {
      if (w.context !== context.name || w.line === undefined) continue;
      const policy = context.policies.find((p) => isAbout(w, p));
      if (policy) out.set(policy, [...(out.get(policy) ?? []), w.code]);
    }
    return out;
  }, [model, context]);
  const warningsOf = (p: FirewallPolicy) => warnings.get(p) ?? [];

  const matches = useMemo(() => {
    const out = new Map<FirewallPolicy, Match>();
    if (!ip) return out;
    for (const p of context.policies) {
      const m = policyMatchesIp(p, ip, context, model);
      if (m.source || m.destination) out.set(p, m);
    }
    return out;
  }, [ip, context, model]);

  // Rules written as lines (ASA access lists): the access list instead of the name.
  const layered = (context.layers?.length ?? 0) > 0;
  // Junos: rules known by their name, in the rulebase of a pair of zones or the global one.
  const byName = context.policyIdentity === 'name';
  // pfSense and OPNsense: the rules of each interface, with their description.
  const perInterface = context.policyIdentity === 'uuid';
  const lineRules = !layered && !byName && !perInterface && context.policies.some((p) => p.ruleset);
  const sectioned = layered || context.policies.some((p) => p.section);
  const data = useMemo(() => {
    let rows = context.policies;
    if (onlyWarnings) rows = rows.filter((p) => warningsOf(p).length > 0 || marksOf(p).length > 0);
    if (mode === 'pairs') {
      rows = [...rows].sort((a, b) => pairOf(a).localeCompare(pairOf(b)) || a.order - b.order);
    }
    return rows;
    // warningsOf reads warnings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context, onlyWarnings, mode, warnings, marks]);

  const columns = useMemo<ColumnDef<FirewallPolicy, unknown>[]>(
    () => [
      ...(mode === 'pairs'
        ? [
            { id: 'pair', header: t('policies.col.pair'), accessorFn: pairOf } as ColumnDef<
              FirewallPolicy,
              unknown
            >,
          ]
        : []),
      ...(lookup
        ? [
            {
              id: 'flow',
              header: t('lookup.col.flow'),
              accessorFn: (p: FirewallPolicy) =>
                p === decided
                  ? t('lookup.result.decides')
                  : steps.has(p)
                    ? t(`lookup.result.${steps.get(p)!.result}`)
                    : '',
              cell: (c) => {
                const step = steps.get(c.row.original);
                return step ? (
                  <ResultBadge result={step.result} decides={c.row.original === decided} />
                ) : null;
              },
            } as ColumnDef<FirewallPolicy, unknown>,
          ]
        : []),
      { id: 'order', header: t('policies.col.order'), accessorFn: (p) => p.order },
      // Check Point: the number of the rule in its layer ("6.1"), not the ID (#49).
      layered
        ? { id: 'id', header: t('policies.col.number'), accessorFn: (p) => p.label ?? p.id }
        : { id: 'id', header: 'ID', accessorFn: (p) => p.id },
      ...(layered
        ? [
            {
              id: 'ruleset',
              header: t('policies.col.layer'),
              accessorFn: (p: FirewallPolicy) => p.ruleset ?? '',
            } as ColumnDef<FirewallPolicy, unknown>,
          ]
        : []),
      // The sections of Check Point, the rule groups of Sophos (#54).
      ...(sectioned
        ? [
            {
              id: 'section',
              header: t('policies.col.section'),
              accessorFn: (p: FirewallPolicy) => p.section ?? '',
            } as ColumnDef<FirewallPolicy, unknown>,
          ]
        : []),
      ...(lineRules
        ? [
            {
              id: 'ruleset',
              header: t('policies.col.ruleset'),
              accessorFn: rulesetOf,
            } as ColumnDef<FirewallPolicy, unknown>,
          ]
        : [
            ...(byName || perInterface
              ? [
                  {
                    id: 'ruleset',
                    header: t(perInterface ? 'policies.col.interface' : 'policies.col.ruleset'),
                    accessorFn: (p: FirewallPolicy) => p.ruleset ?? '',
                  } as ColumnDef<FirewallPolicy, unknown>,
                ]
              : []),
            {
              id: 'name',
              header: t('policies.col.name'),
              accessorFn: (p: FirewallPolicy) => p.name ?? '',
            } as ColumnDef<FirewallPolicy, unknown>,
          ]),
      // Check Point rules have no interfaces: the columns would only say "any".
      ...(mode === 'list' && !layered
        ? [
            {
              id: 'srcintf',
              header: t('policies.col.srcintf'),
              accessorFn: (p: FirewallPolicy) => sideOf(p.srcintf),
            },
            {
              id: 'dstintf',
              header: t('policies.col.dstintf'),
              accessorFn: (p: FirewallPolicy) => sideOf(p.dstintf),
            },
          ]
        : []),
      {
        id: 'srcaddr',
        header: t('policies.col.srcaddr'),
        accessorFn: (p) => `${p.srcaddrNegate ? '!' : ''}${p.srcaddr.join(', ')}`,
        cell: (c) => (
          <AddressCell
            text={c.getValue<string>()}
            match={matches.get(c.row.original)?.source ?? null}
          />
        ),
      },
      {
        id: 'dstaddr',
        header: t('policies.col.dstaddr'),
        accessorFn: (p) => `${p.dstaddrNegate ? '!' : ''}${p.dstaddr.join(', ')}`,
        cell: (c) => (
          <AddressCell
            text={c.getValue<string>()}
            match={matches.get(c.row.original)?.destination ?? null}
          />
        ),
      },
      { id: 'service', header: t('policies.col.service'), accessorFn: (p) => p.service.join(', ') },
      {
        id: 'action',
        header: t('policies.col.action'),
        accessorFn: (p) => p.action,
        cell: (c) => {
          const p = c.row.original;
          return (
            <Group gap={6} wrap="nowrap">
              <Text
                span
                size="sm"
                fw={600}
                c={p.action === 'accept' ? 'teal' : p.action === 'layer' ? 'blue' : 'red'}
              >
                <Value element={p} field="action">
                  {actionText(p, t)}
                </Value>
              </Text>
              {p.nat && (
                <Text span size="xs" c="dimmed" fw={600}>
                  {t('policies.nat')}
                </Text>
              )}
            </Group>
          );
        },
      },
      {
        id: 'log',
        header: t('policies.col.log'),
        accessorFn: (p) => p.logtraffic,
        cell: (c) => (
          <Value element={c.row.original} field="logtraffic">
            {c.getValue<string>()}
          </Value>
        ),
      },
      {
        id: 'status',
        header: t('policies.col.status'),
        accessorFn: (p) => (p.enabled ? '' : t('policies.disabled')),
        cell: (c) =>
          c.row.original.enabled ? null : (
            <Badge size="sm" variant="light" color="gray" tt="none">
              {t('policies.disabled')}
            </Badge>
          ),
      },
      ...(hits.size > 0
        ? [
            {
              id: 'hits',
              header: t('hits.col'),
              accessorFn: (p: FirewallPolicy) => hits.get(p.id)?.hits,
              sortUndefined: 'last',
              cell: (c) => (
                <HitsCell
                  count={c.getValue<number | undefined>()}
                  {...(hits.get(c.row.original.id)?.lastHit
                    ? { last: hits.get(c.row.original.id)!.lastHit }
                    : {})}
                />
              ),
            } as ColumnDef<FirewallPolicy, unknown>,
          ]
        : []),
      {
        id: 'warnings',
        header: t('policies.col.warnings'),
        accessorFn: (p) =>
          [
            ...warningsOf(p).map((w) => t(`policies.warning.${w}`)),
            ...marksOf(p).map((f) => t(`cleanup.mark.${f.code}`)),
          ].join(', '),
        cell: (c) => (
          <Group gap={4} wrap="nowrap">
            {marksOf(c.row.original).map((f) => (
              <CleanupMark key={f.code} finding={f} />
            ))}
            {warningsOf(c.row.original).map((w) => (
              <Badge key={w} size="xs" color="orange" variant="light" tt="none" data-warning={w}>
                {t(`policies.warning.${w}`)}
              </Badge>
            ))}
          </Group>
        ),
      },
      {
        id: 'src',
        header: '',
        enableSorting: false,
        cell: (c) => <SourceButton src={c.row.original.src} />,
      },
    ],
    // warningsOf reads warnings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      t,
      mode,
      matches,
      warnings,
      marks,
      hits,
      lookup,
      steps,
      decided,
      layered,
      lineRules,
      byName,
      perInterface,
      sectioned,
    ],
  );

  const policy = context.policies.find((p) => p.id === selected) ?? null;

  return (
    <Stack gap="md" p="md" data-testid="view-policies">
      {/* A FortiManager has no routes: where a flow goes out is known only on the FortiGate. */}
      {!model.manager && (
        <FlowPanel
          interfaces={interfaces}
          open={flowOpen}
          onOpen={() => setFlowOpen(true)}
          onLookup={setFlow}
          onClose={() => {
            setFlowOpen(false);
            setFlow(null);
          }}
        >
          {lookup && <FirewallResult lookup={lookup} onShowPolicy={(id) => setSelected(id)} />}
        </FlowPanel>
      )}
      <Group gap="md" align="flex-end" wrap="wrap">
        <TextInput
          w={300}
          size="sm"
          leftSection={<IconSearch size={16} />}
          label={t('policies.searchIp')}
          description={t('policies.searchIpHelp')}
          placeholder={t('acls.searchIpPlaceholder')}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          error={debounced && !ip ? t('acls.notAnIp') : undefined}
          rightSection={
            query ? (
              <CloseButton
                size="sm"
                aria-label={t('viewer.clearFilter')}
                onClick={() => setQuery('')}
              />
            ) : null
          }
          data-testid="policy-ip-search"
        />
        <SegmentedControl
          size="xs"
          value={mode}
          onChange={(v) => setMode(v as 'list' | 'pairs')}
          data={[
            { value: 'list', label: t('policies.modeList') },
            { value: 'pairs', label: t('policies.modePairs') },
          ]}
          data-testid="policy-mode"
        />
        <Checkbox
          size="xs"
          label={t('policies.onlyWarnings')}
          checked={onlyWarnings}
          onChange={(e) => setOnlyWarnings(e.currentTarget.checked)}
          data-testid="policy-only-warnings"
        />
      </Group>
      <Text size="xs" c="dimmed">
        {t(
          model.os === 'omada'
            ? 'policies.orderHelpOmada'
            : model.os === 'meraki'
              ? 'policies.orderHelpMeraki'
              : layered
                ? 'policies.orderHelpLayers'
                : model.os === 'unifi'
                  ? context.policies.some((p) => p.ruleset?.includes('→'))
                    ? 'policies.orderHelpUnifiZones'
                    : 'policies.orderHelpUnifiRules'
                  : context.replyRules
                    ? 'policies.orderHelpRulesets'
                    : lineRules
                      ? 'policies.orderHelpAcl'
                      : context.ruleDestination === 'original'
                        ? 'policies.orderHelpOriginal'
                        : byName
                          ? 'policies.orderHelpZones'
                          : perInterface
                            ? 'policies.orderHelpInterfaces'
                            : 'policies.orderHelp',
        )}
      </Text>
      <DataTable
        name="policies"
        data={data}
        columns={columns}
        getRowId={(p) => String(p.id)}
        selectedId={selected === null ? null : String(selected)}
        onRowClick={(p) => setSelected(p.id)}
        rowState={(p) => {
          if (lookup) return p === decided ? 'match' : steps.has(p) ? null : 'dim';
          if (!ip) return null;
          const m = matches.get(p);
          if (!m) return 'dim';
          return specific(m) ? 'match' : null;
        }}
        groupStart={
          mode === 'pairs'
            ? (p, prev) => prev !== undefined && pairOf(p) !== pairOf(prev)
            : undefined
        }
        height={520}
        empty={t('policies.none')}
      />
      {policy && (
        <PolicyDetail
          policy={policy}
          context={context}
          warnings={warningsOf(policy)}
          marks={marksOf(policy)}
          hits={hits.get(policy.id)}
        />
      )}
    </Stack>
  );
}

function AddressCell({ text, match }: { text: string; match: IpMatch | null }) {
  const { t } = useTranslation();
  return (
    <Text span size="sm">
      {text}
      {match && (
        <Badge
          size="xs"
          variant="light"
          color={match === 'any' ? 'gray' : 'teal'}
          tt="none"
          ml={4}
          data-match={match}
        >
          {t(`acls.match.${match}`)}
        </Badge>
      )}
    </Text>
  );
}

/** The names of a policy side, each with what it contains down to the addresses. */
function Expanded({ names, context }: { names: string[]; context: LogicalContext }) {
  const { t } = useTranslation();
  return (
    <Stack gap={2}>
      {names.map((name) => {
        const r = resolveAddress(name, context);
        const parts = [
          ...r.addresses.map((a) => `${a.name === name ? '' : `${a.name}: `}${addressText(a, t)}`),
          ...r.vips.map((v) => `${v.name}: ${v.extip ?? ''} → ${v.mappedip.join(', ')}`),
          ...r.unknown.filter((u) => u !== name).map((u) => u),
        ];
        return (
          <Box key={name}>
            <Text span size="sm" fw={600} ff="monospace">
              {name}
            </Text>
            {r.unknown.includes(name) && (
              <Text span size="xs" c="dimmed" ml={6}>
                {t('objects.notDefined')}
              </Text>
            )}
            {parts.length > 0 && (
              <Text size="xs" c="dimmed" ff="monospace" style={{ overflowWrap: 'anywhere' }}>
                {parts.join(' · ')}
              </Text>
            )}
            {r.excluded.length > 0 && (
              <Text size="xs" c="orange" ff="monospace">
                {t('objects.excluded', { names: r.excluded.map((a) => a.name).join(', ') })}
              </Text>
            )}
          </Box>
        );
      })}
    </Stack>
  );
}

function PolicyDetail({
  policy,
  context,
  warnings,
  marks,
  hits,
}: {
  policy: FirewallPolicy;
  context: LogicalContext;
  warnings: ModelWarningCode[];
  marks: CleanupFinding[];
  hits: PolicyHits | undefined;
}) {
  const { t } = useTranslation();
  const rows: [string, ReactNode][] = [];
  const add = (label: string, value: ReactNode) => {
    if (value !== undefined && value !== null && value !== '') rows.push([label, value]);
  };
  const layered = (context.layers?.length ?? 0) > 0;
  add(t('policies.col.order'), policy.order);
  add(
    t(
      layered
        ? 'policies.col.layer'
        : context.policyIdentity === 'uuid'
          ? 'policies.col.interface'
          : 'policies.col.ruleset',
    ),
    rulesetOf(policy),
  );
  add(t('policies.col.section'), policy.section);
  add(t('policies.stage'), policy.stage ? t(`policies.stages.${policy.stage}`) : undefined);
  add(
    t('policies.text'),
    policy.text ? (
      <Text span size="sm" ff="monospace">
        {policy.text}
      </Text>
    ) : undefined,
  );
  add(t('policies.col.srcintf'), sideOf(policy.srcintf));
  add(t('policies.col.dstintf'), sideOf(policy.dstintf));
  add(
    policy.srcaddrNegate
      ? t('policies.negated', { field: t('policies.col.srcaddr') })
      : t('policies.col.srcaddr'),
    <Expanded names={policy.srcaddr} context={context} />,
  );
  add(
    policy.dstaddrNegate
      ? t('policies.negated', { field: t('policies.col.dstaddr') })
      : t('policies.col.dstaddr'),
    <Expanded names={policy.dstaddr} context={context} />,
  );
  add(
    t('policies.col.service'),
    <Stack gap={2}>
      {policy.service.map((name) => (
        <Text key={name} size="sm">
          <Text span fw={600} ff="monospace">
            {name}
          </Text>{' '}
          <Text span size="xs" c="dimmed" ff="monospace">
            {resolveService(name, context).flatMap(serviceText).join(' ')}
          </Text>
        </Text>
      ))}
    </Stack>,
  );
  add(
    t('policies.col.action'),
    <Value element={policy} field="action">
      {actionText(policy, t)}
    </Value>,
  );
  add(t('policies.vpn'), policy.vpn?.join(', '));
  add(t('policies.state'), policy.state?.join(', '));
  add(t('policies.natRule'), policy.natRule);
  add(t('policies.appliedTo'), policy.appliedTo?.join(', '));
  add(
    'NAT',
    policy.ruleset ? undefined : (
      <Value element={policy} field="nat">
        {policy.nat
          ? policy.ippool
            ? t('policies.natPool', { pools: policy.poolname.join(', ') })
            : t('policies.natInterface')
          : t('routing.no')}
      </Value>
    ),
  );
  add(
    t('policies.col.log'),
    <Value element={policy} field="logtraffic">
      {policy.logtraffic}
    </Value>,
  );
  add(
    t('policies.col.status'),
    <Value element={policy} field="status">
      {policy.enabled ? t('policies.enabled') : t('policies.disabled')}
    </Value>,
  );
  add(t('hits.title'), hits ? <PolicyHitsDetail hits={hits} /> : undefined);
  add(t('policies.schedule'), policy.schedule);
  add(t('policies.users'), [...policy.users, ...policy.groups].join(', '));
  add(t('policies.internetService'), policy.internetService.join(', '));
  add(
    t('policies.profiles'),
    Object.keys(policy.profiles).length > 0 ? (
      <Group gap={4}>
        {Object.entries(policy.profiles).map(([key, value]) => (
          <Badge key={key} size="sm" variant="outline" tt="none">
            {key}: {value}
          </Badge>
        ))}
      </Group>
    ) : undefined,
  );
  add(t('policies.comments'), policy.comments);
  add('UUID', policy.uuid);
  return (
    <Paper withBorder p="sm" data-testid="policy-detail" data-id={policy.id}>
      <Group justify="space-between" mb="xs">
        <Title order={5}>{policyLabel(policy)}</Title>
        <SourceButton src={policy.src} testId="policy-source" />
      </Group>
      {marks.map((f) => (
        <Text
          key={f.code}
          size="sm"
          c={SEVERITY_COLOR[f.severity]}
          mb={4}
          data-testid="policy-cleanup"
        >
          {findingText(f, t).why}
        </Text>
      ))}
      {warnings.length > 0 && (
        <Group gap={4} mb="xs">
          {warnings.map((w) => (
            <Badge key={w} color="orange" variant="light" tt="none">
              {t(`policies.warning.${w}`)}
            </Badge>
          ))}
        </Group>
      )}
      <SimpleGrid cols={1}>
        <Table fz="sm" verticalSpacing={3} withRowBorders={false}>
          <Table.Tbody>
            {rows.map(([label, value]) => (
              <Table.Tr key={label}>
                <Table.Td c="dimmed" w={190} style={{ verticalAlign: 'top' }}>
                  {label}
                </Table.Td>
                <Table.Td>{value}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </SimpleGrid>
    </Paper>
  );
}
