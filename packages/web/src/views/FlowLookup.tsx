// The flow lookup of a device (#20, part 1): the form of the flow and the answers, for the
// policies of a FortiGate and for the ACLs of a switch. The answers come from the core.

import {
  Alert,
  Badge,
  Button,
  Group,
  Paper,
  ScrollArea,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { IconRoute } from '@tabler/icons-react';
import {
  formatPrefix,
  isCertain,
  validateFlow,
  type AclCheck,
  type AclLookup,
  type AclPoint,
  type FirewallDecision,
  type FirewallLookup,
  type FirewallPolicy,
  type Flow,
  type FlowError,
  type InterfaceChoice,
  type LookupNote,
  type PolicyCheck,
  type RouteResult,
  type SwitchLookup,
  type SwitchNote,
  type SwitchSide,
  type Tri,
  type Verdict,
} from '@ncv/core';
import type { TFunction } from 'i18next';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ShowSourceButton, SourceButton } from './source';

const PROTOCOLS = ['6', '17', '1', '0', 'other'] as const;

/** The flow typed in the form, kept as text until it is looked up. */
interface FlowText {
  source: string;
  destination: string;
  protocol: (typeof PROTOCOLS)[number];
  protocolNumber: string;
  port: string;
  sourcePort: string;
  ingress: string | null;
  egress: string | null;
}

const EMPTY: FlowText = {
  source: '',
  destination: '',
  protocol: '6',
  protocolNumber: '',
  port: '',
  sourcePort: '',
  ingress: null,
  egress: null,
};

const toNumber = (text: string): number | undefined =>
  text.trim() === '' ? undefined : /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN;

function toFlow(f: FlowText): Flow {
  const protocol =
    f.protocol === 'other' ? (toNumber(f.protocolNumber) ?? NaN) : Number(f.protocol);
  const port = toNumber(f.port);
  const sourcePort = toNumber(f.sourcePort);
  return {
    source: f.source.trim(),
    destination: f.destination.trim(),
    protocol,
    ...(port !== undefined ? { port } : {}),
    ...(sourcePort !== undefined ? { sourcePort } : {}),
    ...(f.ingress ? { ingress: f.ingress } : {}),
    ...(f.egress ? { egress: f.egress } : {}),
  };
}

const withPorts = (p: string) => p === '6' || p === '17' || p === 'other';

/**
 * The form of a flow: addresses, protocol, ports and, if the user knows them, the interfaces.
 * Without interfaces (a flow across the sites, #30) the form has what is given in their place.
 */
export function FlowForm({
  interfaces,
  extra,
  onLookup,
  onClose,
}: {
  interfaces?: string[];
  extra?: ReactNode;
  onLookup(flow: Flow): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState<FlowText>(EMPTY);
  const [errors, setErrors] = useState<FlowError[]>([]);
  const set = <K extends keyof FlowText>(key: K, value: FlowText[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const error: Partial<Record<FlowError, string>> = Object.fromEntries(
    errors.map((key) => [key, t(`lookup.error.${key}`)]),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const flow = toFlow(form);
    const found = validateFlow(flow);
    setErrors(found);
    if (found.length === 0) onLookup(flow);
  };
  const options = (interfaces ?? []).map((i) => ({ value: i, label: i }));
  return (
    <form onSubmit={submit} data-testid="flow-form">
      <Stack gap="xs">
        <Group gap="sm" align="flex-start" wrap="wrap">
          <TextInput
            w={160}
            size="xs"
            label={t('lookup.source')}
            placeholder="10.10.10.25"
            value={form.source}
            onChange={(e) => set('source', e.currentTarget.value)}
            error={error.source}
            data-testid="flow-source"
          />
          <TextInput
            w={160}
            size="xs"
            label={t('lookup.destination')}
            placeholder="10.40.100.53"
            value={form.destination}
            onChange={(e) => set('destination', e.currentTarget.value)}
            error={error.destination}
            data-testid="flow-destination"
          />
          <Select
            w={140}
            size="xs"
            label={t('lookup.protocol')}
            data={PROTOCOLS.map((p) => ({ value: p, label: t(`lookup.protocols.${p}`) }))}
            value={form.protocol}
            onChange={(v) => v && set('protocol', v as FlowText['protocol'])}
            allowDeselect={false}
            data-testid="flow-protocol"
          />
          {form.protocol === 'other' && (
            <TextInput
              w={120}
              size="xs"
              label={t('lookup.protocolNumber')}
              value={form.protocolNumber}
              onChange={(e) => set('protocolNumber', e.currentTarget.value)}
              error={error.protocol}
              data-testid="flow-protocol-number"
            />
          )}
          {(withPorts(form.protocol) || form.protocol === '1') && (
            <TextInput
              w={130}
              size="xs"
              label={form.protocol === '1' ? t('lookup.icmpType') : t('lookup.port')}
              placeholder={form.protocol === '1' ? '8' : '443'}
              value={form.port}
              onChange={(e) => set('port', e.currentTarget.value)}
              error={error.port}
              data-testid="flow-port"
            />
          )}
          {withPorts(form.protocol) && (
            <TextInput
              w={130}
              size="xs"
              label={t('lookup.sourcePort')}
              placeholder={t('lookup.optional')}
              value={form.sourcePort}
              onChange={(e) => set('sourcePort', e.currentTarget.value)}
              error={error.sourcePort}
              data-testid="flow-source-port"
            />
          )}
        </Group>
        <Group gap="sm" align="flex-end" wrap="wrap">
          {extra}
          {interfaces && (
            <>
              <Select
                w={200}
                size="xs"
                label={t('lookup.ingress')}
                placeholder={t('lookup.deduced')}
                data={options}
                value={form.ingress}
                onChange={(v) => set('ingress', v)}
                searchable
                clearable
                data-testid="flow-ingress"
              />
              <Select
                w={200}
                size="xs"
                label={t('lookup.egress')}
                placeholder={t('lookup.deduced')}
                data={options}
                value={form.egress}
                onChange={(v) => set('egress', v)}
                searchable
                clearable
                data-testid="flow-egress"
              />
            </>
          )}
          <Button type="submit" size="xs" data-testid="flow-run">
            {t('lookup.run')}
          </Button>
          <Button size="xs" variant="subtle" onClick={onClose} data-testid="flow-close">
            {t('lookup.close')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/** The button that opens the form, and the form with its help once open. */
export function FlowPanel({
  interfaces,
  open,
  onOpen,
  onLookup,
  onClose,
  children,
}: {
  interfaces: string[];
  open: boolean;
  onOpen(): void;
  onLookup(flow: Flow): void;
  onClose(): void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  if (!open) {
    return (
      <Group>
        <Button
          size="xs"
          variant="light"
          leftSection={<IconRoute size={16} />}
          onClick={onOpen}
          data-testid="flow-open"
        >
          {t('lookup.open')}
        </Button>
      </Group>
    );
  }
  return (
    <Paper withBorder p="sm" data-testid="flow-panel">
      <Text fw={600} size="sm">
        {t('lookup.title')}
      </Text>
      <Text size="xs" c="dimmed" mb="xs">
        {t('lookup.help')} {t('lookup.help2')}
      </Text>
      <FlowForm interfaces={interfaces} onLookup={onLookup} onClose={onClose} />
      {children}
    </Paper>
  );
}

// ---- Answers -------------------------------------------------------------------------

const VERDICT_COLOR: Record<Verdict, string> = { accept: 'teal', deny: 'red', unknown: 'gray' };
const RESULT_COLOR: Record<Tri, string> = { yes: 'teal', no: 'gray', maybe: 'orange' };

export function VerdictLine({
  verdict,
  certain,
  children,
  testId,
}: {
  verdict: Verdict;
  certain: boolean;
  children: ReactNode;
  testId?: string;
}) {
  const { t } = useTranslation();
  return (
    <Group gap="xs" wrap="nowrap" align="flex-start">
      <Badge
        color={VERDICT_COLOR[verdict]}
        variant="filled"
        tt="none"
        data-testid={testId ?? 'flow-verdict'}
        data-verdict={verdict}
      >
        {t(`lookup.verdict.${verdict}`)}
      </Badge>
      {!certain && verdict !== 'unknown' && (
        <Tooltip label={t('lookup.toVerifyHelp')} multiline w={280}>
          <Badge color="orange" variant="light" tt="none" data-testid="flow-uncertain">
            {t('lookup.toVerify')}
          </Badge>
        </Tooltip>
      )}
      <Text size="sm" data-testid={testId ? `${testId}-text` : 'flow-decision'}>
        {children}
      </Text>
    </Group>
  );
}

export function ResultBadge({ result, decides }: { result: Tri; decides?: boolean }) {
  const { t } = useTranslation();
  return (
    <Badge
      size="xs"
      style={{ flexShrink: 0, overflow: 'visible' }}
      variant={decides ? 'filled' : 'light'}
      color={decides ? 'blue' : RESULT_COLOR[result]}
      tt="none"
      data-result={decides ? 'decides' : result}
    >
      {decides ? t('lookup.result.decides') : t(`lookup.result.${result}`)}
    </Badge>
  );
}

function routeText(route: RouteResult | undefined, t: TFunction): string {
  const r = route?.routes[0];
  if (!r) return '';
  const prefix = formatPrefix(r.prefix);
  const text = r.gateway ? t('lookup.routeVia', { prefix, gateway: r.gateway }) : prefix;
  return `${text} (${t(`lookup.origin.${r.origin}`)})`;
}

function RouteSource({ route }: { route: RouteResult | undefined }) {
  const r = route?.routes[0];
  if (!r) return null;
  return r.origin === 'show' ? (
    <ShowSourceButton item={{ src: r.src, ...(r.file ? { file: r.file } : {}) }} />
  ) : (
    <SourceButton src={r.src} />
  );
}

function PathRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Table.Tr>
      <Table.Td c="dimmed" w={110} style={{ verticalAlign: 'top' }}>
        {label}
      </Table.Td>
      <Table.Td>{children}</Table.Td>
    </Table.Tr>
  );
}

function sideText(
  side: InterfaceChoice | SwitchSide,
  ingress: boolean,
  t: TFunction,
): { interfaces: string; how: string } {
  const interfaces = side.interfaces.length > 0 ? side.interfaces.join(', ') : '—';
  let how: string;
  switch (side.how) {
    case 'route':
      how = ingress
        ? t('lookup.how.ingressRoute', { route: routeText(side.route, t) })
        : t('lookup.how.route', { route: routeText(side.route, t) });
      break;
    case 'policy-route':
      how = t('lookup.how.policy-route', {
        id: (side as InterfaceChoice).policyRoute?.id ?? '',
      });
      break;
    case 'pbr': {
      const pbr = (side as SwitchSide).pbr;
      how = t('lookup.how.pbr', { routeMap: pbr?.routeMap ?? '', nextHop: pbr?.nextHop ?? '' });
      break;
    }
    case 'sdwan-rule': {
      const rule = (side as InterfaceChoice).sdwanRule;
      how = t('lookup.how.sdwan-rule', {
        rule: rule ? `${rule.id}${rule.name ? ` · ${rule.name}` : ''}` : '',
      });
      break;
    }
    default:
      how = t(`lookup.how.${side.how}`);
  }
  return { interfaces, how };
}

function Side({
  label,
  side,
  ingress,
  testId,
}: {
  label: string;
  side: InterfaceChoice | SwitchSide;
  ingress: boolean;
  testId: string;
}) {
  const { t } = useTranslation();
  const { interfaces, how } = sideText(side, ingress, t);
  const policyRoute = 'policyRoute' in side ? side.policyRoute : undefined;
  const rule = 'sdwanRule' in side ? side.sdwanRule : undefined;
  return (
    <PathRow label={label}>
      <Group gap={6} wrap="wrap">
        <Text span size="sm" fw={600} ff="monospace" data-testid={testId} data-value={interfaces}>
          {interfaces}
        </Text>
        <Text span size="xs" c="dimmed" data-testid={`${testId}-how`} data-how={side.how}>
          {how}
        </Text>
        {side.how === 'route' && <RouteSource route={side.route} />}
        {policyRoute && <SourceButton src={policyRoute.src} />}
        {rule && <SourceButton src={rule.src} />}
      </Group>
    </PathRow>
  );
}

function noteText(note: LookupNote | SwitchNote, t: TFunction): string {
  return t(`lookup.notes.${note.code}`, {
    names:
      note.code === 'vip-port' || note.code === 'nat-port'
        ? (note.names ?? []).join(' → ')
        : (note.names ?? []).join(', '),
  });
}

/** Notes that only explain the answer; the others say it may be different. */
const INFO_NOTES = new Set([
  'ingress-several',
  'egress-several',
  'sdwan-choice',
  'vip-port',
  'nat-port',
]);

function Notes({ notes }: { notes: (LookupNote | SwitchNote)[] }) {
  const { t } = useTranslation();
  if (notes.length === 0) return null;
  const groups = [
    { color: 'orange', list: notes.filter((n) => !INFO_NOTES.has(n.code)), id: 'warning' },
    { color: 'blue', list: notes.filter((n) => INFO_NOTES.has(n.code)), id: 'info' },
  ];
  return (
    <>
      {groups
        .filter((g) => g.list.length > 0)
        .map((g) => (
          <Alert
            key={g.id}
            color={g.color}
            variant="light"
            p="xs"
            data-testid="flow-notes"
            data-kind={g.id}
          >
            <Stack gap={2}>
              {g.list.map((n, i) => (
                <Text key={i} size="xs" data-note={n.code}>
                  {noteText(n, t)}
                </Text>
              ))}
            </Stack>
          </Alert>
        ))}
    </>
  );
}

/** "12 · name"; a rule written as a line (ASA) has its access list instead of a name. */
export const policyLabel = (p: FirewallPolicy) => {
  // EdgeOS: the ruleset and the number of the rule, as the vendor writes them (#63).
  if (p.label === undefined && p.ruleset && p.name && /^(?:\d+|default-action)$/.test(p.name))
    return `${p.ruleset} ${p.name}`;
  // Check Point: the layer and the number of the rule, as the vendor shows them (#49).
  const layered = p.label !== undefined;
  const number = layered ? `${p.ruleset ? `${p.ruleset} ` : ''}${p.label}` : String(p.id);
  const name = layered ? p.name : (p.name ?? p.ruleset);
  return name ? `${number} · ${name}` : number;
};

/** Why a policy does not match, or why it may: one short text per condition. */
export function policyReasons(
  checks: readonly PolicyCheck[],
  policy: FirewallPolicy,
  lookup: FirewallLookup,
  t: TFunction,
): string[] {
  const flowValue = (c: PolicyCheck): string => {
    switch (c.field) {
      case 'srcintf':
      case 'dstintf':
        return c.names.join(', ') || '—';
      case 'srcaddr':
        return lookup.flow.source;
      case 'dstaddr':
        return lookup.vip?.destination ?? lookup.flow.destination;
      case 'service': {
        const port = lookup.vip?.port ?? lookup.nat?.destination?.port ?? lookup.flow.port;
        return `${t(`lookup.protocols.${['6', '17', '1', '0'].includes(String(lookup.flow.protocol)) ? lookup.flow.protocol : 'other'}`)}${port !== undefined ? `/${port}` : ''}`;
      }
      case 'state':
        return t(lookup.flow.reply ? 'lookup.state.established' : 'lookup.state.new');
      default:
        return '';
    }
  };
  const ruleValue = (c: PolicyCheck): string => {
    const negated = (on: boolean, list: string[]) => `${on ? '!' : ''}${list.join(', ')}`;
    switch (c.field) {
      case 'srcintf':
        return policy.srcintf.join(', ');
      case 'dstintf':
        return policy.dstintf.join(', ');
      case 'srcaddr':
        return negated(policy.srcaddrNegate, policy.srcaddr);
      case 'dstaddr':
        return negated(policy.dstaddrNegate, policy.dstaddr);
      case 'service':
        return negated(policy.serviceNegate, policy.service);
      case 'vpn':
        return (policy.vpn ?? []).join(', ');
      case 'state':
        return (policy.state ?? []).join(', ');
      case 'translated':
        return policy.natRule ?? '';
      case 'appliedTo':
        return (policy.appliedTo ?? []).join(', ');
      default:
        return '';
    }
  };
  // A rule that does not match: only the conditions that rule it out.
  const no = checks.some((c) => c.result === 'no');
  return checks
    .filter((c) => (no ? c.result === 'no' : c.result !== 'yes'))
    .map((c) => {
      if (c.result === 'no') {
        return t(`lookup.no.${c.field}`, { flow: flowValue(c), rule: ruleValue(c) });
      }
      const why = c.why.map((w) => t(`lookup.why.${w}`)).join(', ');
      const names = c.names.length > 0 ? ` (${c.names.join(', ')})` : '';
      return t('lookup.maybe', { field: t(`lookup.field.${c.field}`), why: `${why}${names}` });
    });
}

/** The answer for the policies of a FortiGate VDOM. */
/** Why the security levels (ASA) let the flow pass or not, without a rule for it. */
export function securityLevelText(
  d: Extract<FirewallDecision, { kind: 'security-level' }>,
  t: TFunction,
): string {
  if (d.pass === null) return t('lookup.decision.security-level-unknown');
  const result = d.pass ? 'pass' : 'deny';
  return d.from === d.to
    ? t(`lookup.decision.security-level-same-${result}`, { level: d.from })
    : t(`lookup.decision.security-level-${result}`, { from: d.from, to: d.to });
}

export function FirewallResult({
  lookup,
  onShowPolicy,
}: {
  lookup: FirewallLookup;
  onShowPolicy(id: number): void;
}) {
  const { t } = useTranslation();
  const d = lookup.decision;
  const decided = d.kind === 'policy' ? d.policy : null;
  let text: ReactNode;
  switch (d.kind) {
    case 'policy':
      text = t('lookup.decision.policy', { policy: policyLabel(d.policy) });
      break;
    case 'intrazone':
      text = t('lookup.decision.intrazone', { zone: d.zone });
      break;
    case 'local-in':
    case 'local-out':
      text = t(
        `lookup.decision.${d.kind}${d.kind === 'local-in' && d.noRuleset ? '-no-ruleset' : ''}`,
        { interface: d.interface },
      );
      break;
    case 'security-level':
      text = securityLevelText(d, t);
      break;
    case 'layer-cleanup':
      text = t(`lookup.decision.layer-cleanup-${d.action}`, { layer: d.layer });
      break;
    case 'implicit-accept':
      text = t(`lookup.decision.implicit-accept${d.noRuleset ? '-no-ruleset' : ''}`);
      break;
    default:
      text = t(`lookup.decision.${d.kind}`);
  }
  const vip = lookup.vip;
  const nat = lookup.nat;
  return (
    <Stack gap="xs" mt="sm" data-testid="flow-result" data-decision={d.kind}>
      <VerdictLine verdict={lookup.verdict} certain={isCertain(lookup)}>
        {text}
        {decided && (
          <>
            {' '}
            <Text
              span
              size="sm"
              c="blue"
              className="ncv-link-button"
              component="button"
              type="button"
              onClick={() => onShowPolicy(decided.id)}
              data-testid="flow-show-policy"
              data-id={decided.id}
            >
              {t('lookup.showPolicy')}
            </Text>
          </>
        )}
      </VerdictLine>
      <Table fz="sm" verticalSpacing={2} withRowBorders={false}>
        <Table.Tbody>
          <Side
            label={t('lookup.path.ingress')}
            side={lookup.ingress}
            ingress
            testId="flow-ingress-value"
          />
          {vip && (
            <PathRow label={t('lookup.path.vip')}>
              <Group gap={6}>
                <Text span size="sm" data-testid="flow-vip" data-value={vip.vip.name}>
                  {vip.port !== undefined
                    ? t('lookup.vipPort', {
                        name: vip.vip.name,
                        ip: vip.destination,
                        port: vip.port,
                      })
                    : t('lookup.vip', { name: vip.vip.name, ip: vip.destination })}
                </Text>
                <SourceButton src={vip.vip.src} />
              </Group>
            </PathRow>
          )}
          {nat?.destination && (
            <PathRow label={t('lookup.path.natDestination')}>
              <Group gap={6}>
                <Text
                  span
                  size="sm"
                  data-testid="flow-nat-destination"
                  data-value={nat.destination.destination}
                >
                  {nat.destination.identity
                    ? t('lookup.natIdentity', { order: nat.destination.rule.order })
                    : nat.destination.port !== undefined
                      ? t('lookup.natDestinationPort', {
                          order: nat.destination.rule.order,
                          ip: nat.destination.destination,
                          port: nat.destination.port,
                        })
                      : t('lookup.natDestination', {
                          order: nat.destination.rule.order,
                          ip: nat.destination.destination,
                        })}
                </Text>
                <SourceButton src={nat.destination.rule.src} />
              </Group>
            </PathRow>
          )}
          {(lookup.egress.how !== 'none' || lookup.decision.kind !== 'local-out') && (
            <Side
              label={t('lookup.path.egress')}
              side={lookup.egress}
              ingress={false}
              testId="flow-egress-value"
            />
          )}
          {nat?.source && (
            <PathRow label={t('lookup.path.natSource')}>
              <Group gap={6}>
                <Text
                  span
                  size="sm"
                  data-testid="flow-nat-source"
                  data-value={nat.source.address ?? ''}
                >
                  {nat.source.identity
                    ? t('lookup.natIdentity', { order: nat.source.rule.order })
                    : nat.source.address
                      ? t('lookup.natSource', {
                          order: nat.source.rule.order,
                          ip: nat.source.address,
                        })
                      : t('lookup.natSourcePool', { order: nat.source.rule.order })}
                </Text>
                <SourceButton src={nat.source.rule.src} />
              </Group>
            </PathRow>
          )}
        </Table.Tbody>
      </Table>
      {lookup.uncertain.length > 0 && (
        <Text size="xs" c="orange" data-testid="flow-uncertain-list">
          {t('lookup.uncertain', { list: lookup.uncertain.map(policyLabel).join(', ') })}
        </Text>
      )}
      <Notes notes={lookup.notes} />
      {lookup.steps.length > 0 && (
        <>
          <Text size="xs" fw={600}>
            {t('lookup.steps')}
          </Text>
          <ScrollArea.Autosize mah={360}>
            <Table fz="xs" verticalSpacing={2} striped data-testid="flow-steps">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t('lookup.col.order')}</Table.Th>
                  <Table.Th>{t('lookup.col.id')}</Table.Th>
                  <Table.Th>{t('lookup.col.name')}</Table.Th>
                  <Table.Th>{t('lookup.col.result')}</Table.Th>
                  <Table.Th>{t('lookup.col.why')}</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {lookup.steps.map((s) => (
                  <Table.Tr
                    key={s.policy.id}
                    data-testid="flow-step"
                    data-id={s.policy.id}
                    data-result={s.result}
                    style={{ cursor: 'pointer' }}
                    onClick={() => onShowPolicy(s.policy.id)}
                  >
                    <Table.Td>{s.policy.order}</Table.Td>
                    <Table.Td>{s.policy.id}</Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>
                      {s.policy.name ?? s.policy.ruleset ?? ''}
                    </Table.Td>
                    <Table.Td w={96}>
                      <ResultBadge result={s.result} decides={s.policy === decided} />
                    </Table.Td>
                    <Table.Td>{policyReasons(s.checks, s.policy, lookup, t).join(' · ')}</Table.Td>
                    <Table.Td onClick={(e) => e.stopPropagation()}>
                      <SourceButton src={s.policy.src} />
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea.Autosize>
        </>
      )}
    </Stack>
  );
}

// ---- Switches ------------------------------------------------------------------------

/** Why an entry of an ACL does not match, or why it may. */
export function aclReasons(checks: readonly AclCheck[], t: TFunction): string[] {
  const no = checks.some((c) => c.result === 'no');
  return checks
    .filter((c) => (no ? c.result === 'no' : c.result !== 'yes'))
    .map((c) => {
      const why = c.why.map((w) => t(`lookup.why.${w}`)).join(', ');
      if (c.result === 'no') return t(`lookup.aclNo.${c.field}`, { why });
      const names = c.names.length > 0 ? ` (${c.names.join(', ')})` : '';
      const field = t(`lookup.field.${c.field}`);
      return t('lookup.maybe', { field, why: `${why}${names}` });
    });
}

export function aclDecisionText(lookup: AclLookup, t: TFunction): string {
  const d = lookup.decision;
  if (d.kind === 'entry') {
    const seq = d.entry.seq !== undefined ? `${d.entry.seq} · ` : '';
    return t('lookup.aclDecision.entry', { entry: `${seq}${d.entry.text.trim()}` });
  }
  return t(`lookup.aclDecision.${d.kind}`);
}

function pointText(p: AclPoint, t: TFunction): string {
  return t('lookup.point', {
    name: p.name,
    direction: t(`acls.direction.${p.direction}`),
    interface: p.interface,
  });
}

/** The answer for the ACLs of a switch, from the way in to the way out. */
export function SwitchResult({
  lookup,
  onShowAcl,
}: {
  lookup: SwitchLookup;
  onShowAcl(name: string): void;
}) {
  const { t } = useTranslation();
  const d = lookup.decision;
  let text: string;
  switch (d.kind) {
    case 'acl':
      text = t('lookup.switchDecision.acl', {
        name: d.point.name,
        direction: t(`acls.direction.${d.point.direction}`),
        interface: d.point.interface,
      });
      break;
    case 'local-in':
      text = t('lookup.switchDecision.local-in', { interface: d.interface });
      break;
    default:
      text = t(`lookup.switchDecision.${d.kind}`);
  }
  return (
    <Stack gap="xs" mt="sm" data-testid="flow-result" data-decision={d.kind}>
      <VerdictLine verdict={lookup.verdict} certain={lookup.certain}>
        {text}
      </VerdictLine>
      <Table fz="sm" verticalSpacing={2} withRowBorders={false}>
        <Table.Tbody>
          <Side
            label={t('lookup.path.ingress')}
            side={lookup.ingress}
            ingress
            testId="flow-ingress-value"
          />
          <Side
            label={t('lookup.path.egress')}
            side={lookup.egress}
            ingress={false}
            testId="flow-egress-value"
          />
          {lookup.points.length > 0 && (
            <PathRow label={t('lookup.path.acls')}>
              <Stack gap={4}>
                {lookup.points.map((p, i) => (
                  <Group key={i} gap={6} wrap="wrap" data-testid="flow-point" data-acl={p.name}>
                    <Text
                      span
                      size="sm"
                      ff="monospace"
                      className="ncv-link-button"
                      component="button"
                      type="button"
                      onClick={() => onShowAcl(p.name)}
                    >
                      {pointText(p, t)}
                    </Text>
                    {p.lookup ? (
                      <>
                        <Badge
                          size="xs"
                          color={VERDICT_COLOR[p.lookup.verdict]}
                          variant="light"
                          tt="none"
                          data-verdict={p.lookup.verdict}
                        >
                          {t(`lookup.verdict.${p.lookup.verdict}`)}
                        </Badge>
                        <Text span size="xs" c="dimmed">
                          {aclDecisionText(p.lookup, t)}
                        </Text>
                      </>
                    ) : (
                      <Text span size="xs" c="orange">
                        {t('lookup.pointMissing')}
                      </Text>
                    )}
                  </Group>
                ))}
              </Stack>
            </PathRow>
          )}
        </Table.Tbody>
      </Table>
      <Notes notes={lookup.notes} />
    </Stack>
  );
}
