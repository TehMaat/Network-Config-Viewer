// The conversion of a firewall to a FortiGate (#69): the FortiGate and its ports, where every
// interface goes, the rules and objects not to carry, every element with its state and why, the
// configuration to copy, download or save as a proposed version, and its verification.

import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Checkbox,
  Code,
  Group,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  IconArrowBackUp,
  IconCopy,
  IconDownload,
  IconFileSpreadsheet,
  IconFileTypeHtml,
  IconInfoCircle,
  IconPlayerPlay,
  IconVersions,
  IconX,
} from '@tabler/icons-react';
import {
  convertToFortigate,
  FORTIOS_VERSIONS,
  fortimanagerScripts,
  fortigateTypes,
  ITEM_STATUSES,
  policyKey,
  verifyConversion,
  type CleanupReport,
  type ConversionItem,
  type DeviceModel,
  type FortiosVersion,
  type ItemKind,
  type ItemStatus,
  type MigrationPlan,
  type Probe,
  type SourceInterface,
  type VerificationReport,
} from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SaveState } from '../archive/useSavedDocument';
import { saveBlob } from '../export/download';
import {
  counts,
  flowText,
  kindText,
  outcomeOf,
  reasonsText,
  reportHtml,
  reportSheets,
  sideText,
  STATUS_COLOR,
} from '../migration/report';
import { DataTable } from './DataTable';
import { SourceButton, useDeviceView } from './source';

export interface MigrationProps {
  plan: MigrationPlan;
  onChange(plan: MigrationPlan): void;
  saveState: SaveState;
  /**
   * Saves the configuration in the client as a proposed version of the device with this
   * hostname; absent without a client.
   */
  onPropose?(name: string, text: string, hostname: string): Promise<boolean>;
}

const OBJECT_KINDS: ItemKind[] = ['address', 'address-group', 'service', 'service-group'];
const CUSTOM = '__custom__';
/** The cleanup findings of things that can go. */
const CLEANUP_CODES = new Set(['policy-shadowed', 'policy-redundant', 'object-unused']);

type Section = 'interfaces' | 'items' | 'config' | 'verify';
/** What the configuration section shows: the FortiGate, or the scripts of FortiManager (#71). */
type Output = 'fortios' | 'policyPackage' | 'deviceDatabase';
const OUTPUTS: readonly Output[] = ['fortios', 'policyPackage', 'deviceDatabase'];

export function MigrationView({
  model,
  text,
  cleanup,
  migration,
}: {
  model: DeviceModel;
  /** The text of the source: what a FortiGate has and is not carried (#71). */
  text?: string;
  cleanup: CleanupReport | null;
  migration: MigrationProps;
}) {
  const { t, i18n } = useTranslation();
  const { exportName } = useDeviceView();
  const { plan, onChange, saveState, onPropose } = migration;
  const [section, setSection] = useState<Section>('interfaces');
  const [output, setOutput] = useState<Output>('fortios');
  const models = useMemo(
    () => fortigateTypes().map((m) => ({ value: m.key, label: m.name.replace(/^Fortinet /, '') })),
    [],
  );
  const hasTarget = Boolean(plan.target.model) || (plan.target.ports?.length ?? 0) > 0;
  const [custom, setCustom] = useState(!plan.target.model && (plan.target.ports?.length ?? 0) > 0);
  const planKey = JSON.stringify(plan);
  const result = useMemo(
    () => (hasTarget ? convertToFortigate(model, plan, text) : null),
    // The plan by value: a new object with the same choices converts nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, planKey, hasTarget, text],
  );
  const scripts = useMemo(() => (result ? fortimanagerScripts(result.config) : null), [result]);
  const context =
    model.contexts.find((c) => c.name === result?.source.context) ?? model.contexts[0]!;

  const change = (next: Partial<MigrationPlan>) => onChange({ ...plan, ...next });
  const setTarget = (target: Partial<MigrationPlan['target']>) =>
    change({ target: { ...plan.target, ...target } });

  // Verification: on request, for the choices it was made with.
  const [verified, setVerified] = useState<{ key: string; report: VerificationReport } | null>(
    null,
  );
  const [verifying, setVerifying] = useState(false);
  const verify = () => {
    if (!result) return;
    setVerifying(true);
    // A moment for the page to show the button busy before the work.
    setTimeout(() => {
      try {
        setVerified({ key: planKey, report: verifyConversion(model, result) });
      } finally {
        setVerifying(false);
      }
    }, 20);
  };
  const report = verified?.report ?? null;
  const stale = verified !== null && verified.key !== planKey;

  const cleanupSkips = useMemo(() => {
    const policies: string[] = [];
    const objects: string[] = [];
    for (const f of cleanup?.findings ?? []) {
      if (!CLEANUP_CODES.has(f.code)) continue;
      if (f.context && f.context !== context.name) continue;
      if (f.subject.kind === 'policy') {
        const p = context.policies.find((x) => String(x.id) === f.subject.id);
        if (p) policies.push(policyKey(p));
      } else if (OBJECT_KINDS.includes(f.subject.kind as ItemKind)) {
        objects.push(f.subject.name);
      }
    }
    const missing = {
      policies: policies.filter((k) => !plan.skip.policies.includes(k)),
      objects: objects.filter((n) => !plan.skip.objects.includes(n)),
    };
    return missing;
  }, [cleanup, context, plan.skip]);
  const cleanupCount = cleanupSkips.policies.length + cleanupSkips.objects.length;

  const target = (
    <Group align="flex-end" gap="sm" wrap="wrap">
      {model.contexts.length > 1 && (
        <Select
          size="xs"
          w={160}
          label={t('migration.context')}
          data={model.contexts.map((c) => c.name)}
          value={context.name}
          allowDeselect={false}
          onChange={(v) => v && change({ context: v, interfaces: {} })}
          data-testid="migration-context"
        />
      )}
      <Select
        size="xs"
        w={240}
        label={t('migration.model')}
        placeholder={t('migration.modelPlaceholder')}
        searchable
        data={[...models, { value: CUSTOM, label: t('migration.customPorts') }]}
        value={custom ? CUSTOM : (plan.target.model ?? null)}
        onChange={(v) => {
          if (v === CUSTOM) {
            setCustom(true);
            const { model: _model, ...rest } = plan.target;
            change({ target: rest, interfaces: {} });
          } else if (v) {
            setCustom(false);
            const { ports: _ports, ...rest } = plan.target;
            change({ target: { ...rest, model: v }, interfaces: {} });
          }
        }}
        data-testid="migration-model"
      />
      {custom && (
        <TextInput
          size="xs"
          w={280}
          label={t('migration.ports')}
          description={t('migration.portsHelp')}
          defaultValue={(plan.target.ports ?? []).join(', ')}
          onBlur={(e) =>
            setTarget({
              ports: e.currentTarget.value
                .split(',')
                .map((p) => p.trim())
                .filter(Boolean),
            })
          }
          data-testid="migration-ports"
        />
      )}
      <Select
        size="xs"
        w={100}
        label={t('migration.version')}
        data={[...FORTIOS_VERSIONS]}
        value={plan.target.version}
        allowDeselect={false}
        onChange={(v) => v && setTarget({ version: v as FortiosVersion })}
        data-testid="migration-version"
      />
      <TextInput
        size="xs"
        w={180}
        label={t('migration.hostname')}
        placeholder={model.hostname ?? ''}
        title={t('migration.hostnameHelp')}
        defaultValue={plan.target.hostname ?? ''}
        maxLength={35}
        onBlur={(e) => {
          const v = e.currentTarget.value.trim();
          const { hostname: _h, ...rest } = plan.target;
          change({ target: v ? { ...rest, hostname: v } : rest });
        }}
        data-testid="migration-hostname"
      />
      <Tooltip multiline w={340} label={t('migration.centralNatHelp')}>
        <Box>
          <Switch
            size="xs"
            mb={6}
            label={t('migration.centralNat')}
            checked={plan.options?.centralNat === true}
            onChange={(e) =>
              change({ options: { ...plan.options, centralNat: e.currentTarget.checked } })
            }
            data-testid="migration-central-nat"
          />
        </Box>
      </Tooltip>
      <Badge
        ml="auto"
        variant="light"
        color={saveState === 'error' ? 'red' : saveState === 'saved' ? 'teal' : 'gray'}
        tt="none"
        data-testid="migration-save-state"
        data-state={saveState}
      >
        {t(`migration.saved.${saveState}`)}
      </Badge>
    </Group>
  );

  return (
    <Stack gap="sm" p="md" data-testid="migration-view">
      <Text size="sm" c="dimmed">
        {t('migration.intro')}
      </Text>
      {target}
      {!result ? (
        <Alert
          color="blue"
          variant="light"
          icon={<IconInfoCircle />}
          data-testid="migration-no-model"
        >
          {t('migration.noModel')}
        </Alert>
      ) : (
        <>
          <Group gap="xs">
            {ITEM_STATUSES.map((s) => (
              <Badge
                key={s}
                color={STATUS_COLOR[s]}
                variant="light"
                tt="none"
                data-testid={`migration-count-${s}`}
              >
                {t(`migration.status.${s}`)}: {counts(result)[s]}
              </Badge>
            ))}
            <Group gap={6} ml="auto">
              <Button
                size="compact-xs"
                variant="light"
                leftSection={<IconFileSpreadsheet size={14} />}
                onClick={async () => {
                  const { workbookBlob } = await import('../export/xlsx');
                  saveBlob(
                    await workbookBlob(reportSheets(result, report, t)),
                    `${exportName}-${t('migration.exportName')}.xlsx`,
                  );
                }}
                data-testid="migration-report-xlsx"
              >
                {t('migration.reportExcel')}
              </Button>
              <Button
                size="compact-xs"
                variant="light"
                leftSection={<IconFileTypeHtml size={14} />}
                onClick={() => {
                  const html = reportHtml(result, report, t, {
                    date: new Date().toLocaleString(i18n.language),
                    version: __APP_VERSION__,
                    language: i18n.language,
                  });
                  saveBlob(
                    new Blob([html], { type: 'text/html;charset=utf-8' }),
                    `${exportName}-${t('migration.exportName')}.html`,
                  );
                }}
                data-testid="migration-report-html"
              >
                {t('migration.reportHtml')}
              </Button>
            </Group>
          </Group>
          <SegmentedControl
            size="xs"
            w="fit-content"
            value={section}
            onChange={(v) => setSection(v as Section)}
            data={(['interfaces', 'items', 'config', 'verify'] as const).map((s) => ({
              value: s,
              label: t(`migration.section.${s}`),
            }))}
            data-testid="migration-section"
          />
          {section === 'interfaces' && (
            <InterfacesTable
              model={model}
              interfaces={result.interfaces}
              choices={result.choices}
              ports={result.target.ports.map((p) => p.name)}
              interfaceMap={result.interfaceMap}
              plan={plan}
              onChange={(interfaces) => change({ interfaces })}
            />
          )}
          {section === 'items' && (
            <Stack gap="xs">
              {cleanupCount > 0 && (
                <Alert color="blue" variant="light" p="xs" data-testid="migration-cleanup-hint">
                  <Group justify="space-between" gap="xs">
                    <Text size="sm">{t('migration.cleanupHint', { count: cleanupCount })}</Text>
                    <Button
                      size="compact-xs"
                      variant="light"
                      onClick={() =>
                        change({
                          skip: {
                            policies: [...plan.skip.policies, ...cleanupSkips.policies],
                            objects: [...plan.skip.objects, ...cleanupSkips.objects],
                          },
                        })
                      }
                      data-testid="migration-skip-cleanup"
                    >
                      {t('migration.skipCleanup')}
                    </Button>
                  </Group>
                </Alert>
              )}
              <ItemsTable
                items={result.items}
                skippable={(i) =>
                  (i.kind === 'policy' &&
                    context.policies.some((p) => policyKey(p) === i.source)) ||
                  OBJECT_KINDS.includes(i.kind)
                }
                onSkip={(item, skip) => {
                  const list = item.kind === 'policy' ? 'policies' : 'objects';
                  const current = plan.skip[list];
                  change({
                    skip: {
                      ...plan.skip,
                      [list]: skip
                        ? [...current, item.source]
                        : current.filter((x) => x !== item.source),
                    },
                  });
                }}
              />
            </Stack>
          )}
          {section === 'config' && (
            <Stack gap="xs">
              <Group gap="xs">
                <SegmentedControl
                  size="xs"
                  w="fit-content"
                  value={output}
                  onChange={(v) => setOutput(v as Output)}
                  data={OUTPUTS.map((o) => ({ value: o, label: t(`migration.output.${o}`) }))}
                  data-testid="migration-output"
                />
                <Text size="xs" c="dimmed" maw={560}>
                  {t(`migration.outputHelp.${output}`)}
                </Text>
              </Group>
              <ConfigPreview
                text={output === 'fortios' ? result.config : scripts![output]}
                fileName={
                  output === 'fortios'
                    ? `${result.target.hostname}.conf`
                    : `${result.target.hostname}-${t(`migration.outputFile.${output}`)}.txt`
                }
                {...(onPropose && output === 'fortios'
                  ? {
                      onPropose: (name: string, text: string) =>
                        onPropose(name, text, model.hostname ?? result.source.hostname),
                    }
                  : {})}
              />
            </Stack>
          )}
          {section === 'verify' && (
            <Stack gap="xs">
              <Group gap="xs">
                <Button
                  size="xs"
                  leftSection={<IconPlayerPlay size={14} />}
                  loading={verifying}
                  onClick={verify}
                  data-testid="migration-verify"
                >
                  {report ? t('migration.verify.again') : t('migration.verify.run')}
                </Button>
                <Text size="xs" c="dimmed" maw={640}>
                  {t('migration.verify.help')}
                </Text>
              </Group>
              {stale && (
                <Alert color="yellow" variant="light" p="xs" data-testid="migration-verify-stale">
                  {t('migration.verify.stale')}
                </Alert>
              )}
              {report && <Verification report={report} />}
            </Stack>
          )}
        </>
      )}
    </Stack>
  );
}

function addressesOf(model: DeviceModel, name: string): string {
  const i = model.interfaces.find((x) => x.name === name);
  if (!i) return '';
  if (i.addressingMode && i.addressingMode !== 'static') return i.addressingMode.toUpperCase();
  return i.ipv4.map((a) => `${a.ip}/${a.prefix}`).join(', ');
}

function InterfacesTable({
  model,
  interfaces,
  choices,
  ports,
  interfaceMap,
  plan,
  onChange,
}: {
  model: DeviceModel;
  interfaces: SourceInterface[];
  choices: MigrationPlan['interfaces'];
  ports: string[];
  interfaceMap: Record<string, string>;
  plan: MigrationPlan;
  onChange(interfaces: MigrationPlan['interfaces']): void;
}) {
  const { t } = useTranslation();
  const set = (name: string, value: MigrationPlan['interfaces'][string] | null) => {
    const next = { ...plan.interfaces };
    if (value === null) delete next[name];
    else next[name] = value;
    onChange(next);
  };
  return (
    <ScrollArea type="auto">
      <Table
        striped
        highlightOnHover
        verticalSpacing={4}
        fz="sm"
        data-testid="migration-interfaces"
      >
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t('migration.interface.source')}</Table.Th>
            <Table.Th>{t('migration.interface.kind')}</Table.Th>
            <Table.Th>{t('migration.interface.addresses')}</Table.Th>
            <Table.Th>{t('migration.interface.port')}</Table.Th>
            <Table.Th>{t('migration.interface.name')}</Table.Th>
            <Table.Th>{t('migration.interface.skip')}</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {interfaces.map((i) => {
            const own = plan.interfaces[i.name];
            const choice = choices[i.name] ?? {};
            const fixed = i.kind === 'tunnel' || i.kind === 'other';
            const skip = Boolean(choice.skip);
            const hasPort = i.kind === 'port' || (i.kind === 'vlan' && !i.parent);
            const hasName = i.kind === 'vlan' || i.kind === 'aggregate' || i.kind === 'loopback';
            const targetName = interfaceMap[i.l3] ?? interfaceMap[i.name] ?? '';
            return (
              <Table.Tr key={i.name} data-testid="migration-interface" data-name={i.name}>
                <Table.Td>
                  <Group gap={4} wrap="nowrap">
                    <Text size="sm" ff="monospace">
                      {i.aliases.join(', ')}
                    </Text>
                    <SourceButton src={i.src} />
                  </Group>
                  {i.description && (
                    <Text size="xs" c="dimmed">
                      {i.description}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  {kindText(i, t)}
                  {i.lag && (
                    <Text size="xs" c="dimmed">
                      {i.lag}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Text size="xs" ff="monospace">
                    {addressesOf(model, i.l3)}
                  </Text>
                </Table.Td>
                <Table.Td>
                  {hasPort && !fixed && !skip ? (
                    <Select
                      size="xs"
                      w={140}
                      data={ports}
                      value={choice.port ?? null}
                      placeholder={t('migration.interface.none')}
                      searchable
                      clearable={Boolean(own?.port)}
                      onChange={(v) =>
                        set(i.name, v ? { ...own, port: v } : own?.name ? { name: own.name } : null)
                      }
                      aria-label={t('migration.interface.port')}
                      data-testid="migration-port"
                    />
                  ) : (
                    <Text size="sm" c="dimmed">
                      {skip || fixed ? '—' : (choice.port ?? '')}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  {hasName && !skip ? (
                    <TextInput
                      key={`${i.name}-${own?.name ?? ''}`}
                      size="xs"
                      w={140}
                      maxLength={15}
                      defaultValue={own?.name ?? ''}
                      placeholder={t('migration.interface.namePlaceholder', { name: targetName })}
                      onBlur={(e) => {
                        const v = e.currentTarget.value.trim();
                        if (v === (own?.name ?? '')) return;
                        const { name: _n, ...rest } = own ?? {};
                        set(
                          i.name,
                          v ? { ...rest, name: v } : Object.keys(rest).length ? rest : null,
                        );
                      }}
                      aria-label={t('migration.interface.name')}
                      data-testid="migration-name"
                    />
                  ) : (
                    <Text size="sm" ff="monospace">
                      {skip ? '' : targetName}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Checkbox
                    size="xs"
                    disabled={fixed}
                    checked={skip}
                    onChange={(e) => set(i.name, e.currentTarget.checked ? { skip: true } : null)}
                    aria-label={t('migration.interface.skip')}
                    data-testid="migration-skip-interface"
                  />
                </Table.Td>
                <Table.Td>
                  {own && !own.skip && (
                    <Tooltip label={t('migration.interface.auto')}>
                      <ActionIcon
                        size="sm"
                        variant="subtle"
                        onClick={() => set(i.name, null)}
                        aria-label={t('migration.interface.auto')}
                      >
                        <IconArrowBackUp size={14} />
                      </ActionIcon>
                    </Tooltip>
                  )}
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </ScrollArea>
  );
}

function ItemsTable({
  items,
  skippable,
  onSkip,
}: {
  items: ConversionItem[];
  skippable(item: ConversionItem): boolean;
  onSkip(item: ConversionItem, skip: boolean): void;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'all' | ItemStatus>('all');
  const [kind, setKind] = useState<string | null>(null);
  const kinds = useMemo(() => [...new Set(items.map((i) => i.kind))], [items]);
  const data = items.filter(
    (i) => (status === 'all' || i.status === status) && (!kind || i.kind === kind),
  );
  const columns = useMemo<ColumnDef<ConversionItem, unknown>[]>(
    () => [
      {
        id: 'kind',
        header: t('migration.item.kind'),
        accessorFn: (i) => t(`migration.kind.${i.kind}`),
        size: 120,
      },
      {
        id: 'source',
        header: t('migration.item.source'),
        accessorFn: (i) => i.label,
        cell: ({ row }) => (
          <Group gap={4} wrap="nowrap">
            <Text size="sm" truncate>
              {row.original.label}
            </Text>
            {row.original.src.length > 0 && <SourceButton src={row.original.src} />}
          </Group>
        ),
        size: 260,
      },
      {
        id: 'target',
        header: t('migration.item.target'),
        accessorFn: (i) => i.target.join(', '),
        size: 160,
      },
      {
        id: 'status',
        header: t('migration.item.status'),
        accessorFn: (i) => t(`migration.status.${i.status}`),
        cell: ({ row }) => (
          <Badge size="sm" variant="light" color={STATUS_COLOR[row.original.status]} tt="none">
            {t(`migration.status.${row.original.status}`)}
          </Badge>
        ),
        size: 130,
      },
      {
        id: 'reasons',
        header: t('migration.item.reasons'),
        accessorFn: (i) => reasonsText(i, t),
        cell: ({ getValue }) => (
          <Text size="xs" truncate title={getValue() as string}>
            {getValue() as string}
          </Text>
        ),
        size: 420,
      },
      {
        id: 'skip',
        header: '',
        enableSorting: false,
        cell: ({ row }) =>
          skippable(row.original) ? (
            <Tooltip
              label={
                row.original.status === 'skipped'
                  ? t('migration.item.carry')
                  : t('migration.item.skip')
              }
            >
              <ActionIcon
                size="sm"
                variant="subtle"
                color={row.original.status === 'skipped' ? 'teal' : 'gray'}
                onClick={(e) => {
                  e.stopPropagation();
                  onSkip(row.original, row.original.status !== 'skipped');
                }}
                aria-label={
                  row.original.status === 'skipped'
                    ? t('migration.item.carry')
                    : t('migration.item.skip')
                }
                data-testid="migration-skip-item"
              >
                {row.original.status === 'skipped' ? (
                  <IconArrowBackUp size={14} />
                ) : (
                  <IconX size={14} />
                )}
              </ActionIcon>
            </Tooltip>
          ) : null,
        size: 40,
      },
    ],
    [t, skippable, onSkip],
  );
  return (
    <DataTable
      name="migration-items"
      data={data}
      columns={columns}
      getRowId={(i) => `${i.kind}:${i.source}`}
      height="calc(100vh - 420px)"
      toolbar={
        <Group gap="xs">
          <SegmentedControl
            size="xs"
            value={status}
            onChange={(v) => setStatus(v as 'all' | ItemStatus)}
            data={[
              { value: 'all', label: t('migration.item.all') },
              ...ITEM_STATUSES.map((s) => ({ value: s, label: t(`migration.status.${s}`) })),
            ]}
            data-testid="migration-status-filter"
          />
          <Select
            size="xs"
            w={180}
            placeholder={t('migration.item.allKinds')}
            clearable
            data={kinds.map((k) => ({ value: k, label: t(`migration.kind.${k}`) }))}
            value={kind}
            onChange={setKind}
            data-testid="migration-kind-filter"
          />
        </Group>
      }
    />
  );
}

function ConfigPreview({
  text,
  fileName,
  onPropose,
}: {
  text: string;
  fileName: string;
  onPropose?(name: string, text: string): Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [proposed, setProposed] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Stack gap="xs">
      <Group gap="xs">
        <Button
          size="compact-xs"
          variant="light"
          leftSection={<IconCopy size={14} />}
          onClick={() => {
            void navigator.clipboard.writeText(text).then(() => setCopied(true));
          }}
          data-testid="migration-copy"
        >
          {copied ? t('migration.copied') : t('migration.copy')}
        </Button>
        <Button
          size="compact-xs"
          variant="light"
          leftSection={<IconDownload size={14} />}
          onClick={() => saveBlob(new Blob([text], { type: 'text/plain' }), fileName)}
          data-testid="migration-download"
        >
          {t('migration.download')}
        </Button>
        <Tooltip
          multiline
          w={320}
          label={onPropose ? t('migration.proposeHelp') : t('migration.noClient')}
        >
          <Button
            size="compact-xs"
            variant="light"
            leftSection={<IconVersions size={14} />}
            disabled={!onPropose || proposed === text}
            onClick={() => {
              if (!onPropose) return;
              void onPropose(fileName, text).then((ok) => ok && setProposed(text));
            }}
            data-testid="migration-propose"
          >
            {proposed === text ? t('migration.proposed') : t('migration.propose')}
          </Button>
        </Tooltip>
      </Group>
      <Box className="ncv-migration-config">
        <ScrollArea h="calc(100vh - 400px)" type="auto">
          <Code block data-testid="migration-config">
            {text}
          </Code>
        </ScrollArea>
      </Box>
    </Stack>
  );
}

function Verification({ report }: { report: VerificationReport }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const { reread } = report;
  const probes = all ? report.probes : report.probes.filter((p) => p.outcome !== 'same');
  const columns = useMemo<ColumnDef<Probe, unknown>[]>(
    () => [
      { id: 'item', header: t('migration.verify.item'), accessorFn: (p) => p.item, size: 160 },
      {
        id: 'flow',
        header: t('migration.verify.flow'),
        accessorFn: (p) => flowText(p.flow),
        size: 260,
      },
      {
        id: 'source',
        header: t('migration.verify.source'),
        accessorFn: (p) => sideText(p.source, t),
        size: 260,
      },
      {
        id: 'target',
        header: t('migration.verify.target'),
        accessorFn: (p) => sideText(p.target, t),
        size: 260,
      },
      {
        id: 'outcome',
        header: t('migration.item.status'),
        accessorFn: (p) => t(`migration.verify.outcome.${outcomeOf(p)}`),
        cell: ({ row }) => {
          const o = outcomeOf(row.original);
          const color = { same: 'teal', expected: 'yellow', different: 'red', unknown: 'gray' }[o];
          return (
            <Badge size="sm" variant="light" color={color} tt="none">
              {t(`migration.verify.outcome.${o}`)}
            </Badge>
          );
        },
        size: 110,
      },
      {
        id: 'differs',
        header: t('migration.verify.differs'),
        accessorFn: (p) => p.differs.map((d) => t(`migration.verify.differ.${d}`)).join(', '),
        size: 160,
      },
    ],
    [t],
  );
  return (
    <Stack gap="xs" data-testid="migration-verification">
      <Alert
        color={
          reread.fortios && !reread.unknownLines.length && !reread.missing.length ? 'teal' : 'red'
        }
        variant="light"
        p="xs"
        title={t('migration.verify.reread')}
        data-testid="migration-reread"
      >
        {!reread.fortios ? (
          t('migration.verify.notFortios')
        ) : reread.unknownLines.length === 0 && reread.missing.length === 0 ? (
          t('migration.verify.rereadOk', { lines: reread.lines })
        ) : (
          <Stack gap={2}>
            {reread.unknownLines.length > 0 && (
              <Text size="sm">
                {t('migration.verify.unknownLines', {
                  lines: reread.unknownLines.slice(0, 20).join(', '),
                })}
              </Text>
            )}
            {reread.missing.length > 0 && (
              <Text size="sm">
                {t('migration.verify.missing')}:{' '}
                {reread.missing
                  .slice(0, 20)
                  .map((m) => `${m.where}: ${m.name}`)
                  .join(' · ')}
              </Text>
            )}
          </Stack>
        )}
      </Alert>
      <Group gap="xs" justify="space-between">
        <Text size="sm" data-testid="migration-verify-summary">
          {t('migration.verify.summary', report.summary)}
        </Text>
        <Switch
          size="xs"
          label={t('migration.item.all')}
          checked={all}
          onChange={(e) => setAll(e.currentTarget.checked)}
          data-testid="migration-verify-all"
        />
      </Group>
      <DataTable
        name="migration-probes"
        data={probes}
        columns={columns}
        getRowId={(p) => `${p.item}|${flowText(p.flow)}`}
        height="calc(100vh - 520px)"
      />
    </Stack>
  );
}
