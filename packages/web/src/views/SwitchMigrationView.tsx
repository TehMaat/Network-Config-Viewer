// The conversion of a switch, or of more of them on one stack, to a Catalyst, to an Aruba CX (#96),
// to a Meraki (#124) or to a FortiSwitch (#136), also managed by a FortiGate (#137): the new switch and its members, where every port goes (in a table and on the fronts),
// every element with its state and why, the configuration, and what comes out when it is read
// again, port by port; then the patch list, and the check once the cables are moved (#100).

import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  MultiSelect,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconFileSpreadsheet,
  IconFileTypeHtml,
  IconInfoCircle,
  IconPlus,
  IconX,
} from '@tabler/icons-react';
import {
  checkArrivals,
  convertSwitch,
  DEFAULT_SWITCH_VERSION,
  donePlan,
  internalPorts,
  isSwitchConvertible,
  merakiScript,
  mergeStates,
  portId,
  racksAfter,
  showsAfter,
  SWITCH_ITEM_STATUSES,
  SWITCH_TARGETS,
  SWITCH_VERSIONS,
  switchTargets,
  uplinkModules,
  uplinkPorts,
  verifySwitch,
  type DeviceModel,
  type DeviceState,
  type InfraDevice,
  type NewMember,
  type PortCheck,
  type PortChoice,
  type RackFile,
  type SourcePort,
  type Src,
  type SwitchCheck,
  type SwitchConversion,
  type SwitchItem,
  type SwitchItemStatus,
  type SwitchPlan,
  type SwitchSource,
  type SwitchTarget,
  type SwitchTargetOs,
  type SwitchVerification,
} from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SaveState } from '../archive/useSavedDocument';
import { saveBlob } from '../export/download';
import { STATUS_COLOR } from '../migration/report';
import { assignPort, withPort } from '../migration/assign';
import { ArrivalSection } from '../migration/ArrivalSection';
import { CablingSection } from '../migration/CablingSection';
import { PatchSection } from '../migration/PatchSection';
import { SwitchFronts, type FrontMember } from '../migration/SwitchFronts';
import {
  portDifferencesText,
  switchCounts,
  switchReasonsText,
  switchReportHtml,
  switchReportSheets,
  switchVerifyText,
} from '../migration/switchReport';
import { portFill } from '../rack/Front';
import { deviceViewId } from '../state/infra';
import { vlanColors } from './colors';
import { ConfigPreview, SaveBadge } from './ConfigPreview';
import { DataTable } from './DataTable';
import { DeviceViewContext, SourceButton, sourceRange, useDeviceView } from './source';
import { FULL_LABEL, vlanText } from './values';

export interface SwitchMigrationProps {
  /** The key of the switch, as its plan and the map know it. */
  key: string;
  plan: SwitchPlan;
  onChange(plan: SwitchPlan): void;
  saveState: SaveState;
  /** The racks of the client, with the sockets of its patch panels (#98). */
  racks?: RackFile;
  /** Puts the new switch in the racks once the work is done (#100). */
  onRacks?(update: (racks: RackFile) => RackFile): void;
  /** The files of shows of the client: among them, those of the new switch. */
  shows?: { id: string; name: string; hostname?: string; state: DeviceState }[];
  /** The state of a switch from its shows, without some of them. */
  stateWithout?(key: string, files: ReadonlySet<string>): DeviceState | null;
  /** Saves the configuration in the client as a proposed version; absent without a client. */
  onPropose?(name: string, text: string, hostname: string): Promise<boolean>;
}

/** More than any stack of these series. */
const MAX_MEMBERS = 10;
const MAX_OTHERS = 16;
const SECTIONS = ['ports', 'cabling', 'patch', 'items', 'config', 'verify', 'arrival'] as const;
export type SwitchMigrationSection = (typeof SECTIONS)[number];

/** Another model has other names for its ports: only the ports not to carry stay so. */
const onlySkips = (ports: SwitchPlan['ports']): SwitchPlan['ports'] =>
  Object.fromEntries(
    Object.entries(ports).map(([device, own]) => [
      device,
      Object.fromEntries(Object.entries(own).filter(([, c]) => c.skip)),
    ]),
  );

export function SwitchMigrationView({
  model,
  migration,
  initialSection = 'ports',
}: {
  model: DeviceModel;
  migration: SwitchMigrationProps;
  /** The section shown first: the cabling, from a rack (#98). */
  initialSection?: SwitchMigrationSection;
}) {
  const { t, i18n } = useTranslation();
  const api = useDeviceView();
  const { exportName, infra, modelOf, deviceKey } = api;
  const { key, plan, onChange, saveState, onPropose, racks, onRacks, shows, stateWithout } =
    migration;
  const [section, setSection] = useState<SwitchMigrationSection>(initialSection);
  const { target } = plan;

  // Once the racks have the new switch, the plan is the story of what was done.
  const locked = plan.done !== undefined;
  const change = (next: Partial<SwitchPlan>) => {
    if (!locked) onChange({ ...plan, ...next });
  };
  const setMembers = (members: NewMember[], ports = onlySkips(plan.ports)) =>
    change({ target: { ...target, members }, ports });

  /** The switches of the client that can go on the same new one. */
  const others = useMemo(() => {
    const site = new Map(infra.sites.map((s) => [s.id, s.name]));
    const mine = infra.devices.find((d) => d.key === deviceKey)?.site;
    return infra.devices
      .filter((d) => d.key !== key && isSwitchConvertible(modelOf(d.key)))
      .sort(
        (a, b) =>
          Number(b.site === mine) - Number(a.site === mine) || a.hostname.localeCompare(b.hostname),
      )
      .map((d) => ({
        value: d.key,
        label: [d.hostname, site.get(d.site)].filter(Boolean).join(' · '),
      }));
  }, [infra, modelOf, key, deviceKey]);
  const pair = deviceKey
    ? infra.pairs.find((p) => p.a === deviceKey || p.b === deviceKey)
    : undefined;
  const peerKey = pair && (pair.a === deviceKey ? pair.b : pair.a);
  const peerName = infra.devices.find((d) => d.key === peerKey)?.hostname;

  // The FortiGates that can manage the new switch, and the one it is most likely to be (#137).
  const fortigates = useMemo(
    () => infra.devices.filter((d) => d.os === 'fortios' && modelOf(d.key)),
    [infra, modelOf],
  );
  const likelyFortigate = () => {
    const own = infra.devices.find((d) => d.key === deviceKey);
    const near = infra.links
      .filter((l) => l.kind === 'cable' || l.kind === 'lag')
      .flatMap((l) =>
        l.a.node === deviceKey ? [l.b.node] : l.b.node === deviceKey ? [l.a.node] : [],
      );
    const known = [own?.managedBy, ...near].find((k) => fortigates.some((d) => d.key === k));
    return known ?? (fortigates.length === 1 ? fortigates[0]!.key : undefined);
  };

  const planKey = JSON.stringify(plan);
  const work = useMemo(() => {
    if (plan.target.members.length === 0) return null;
    // With the model of its hardware, which some systems say only in a show.
    const sources: SwitchSource[] = [{ key, model: (deviceKey && modelOf(deviceKey)) || model }];
    const missing: string[] = [];
    for (const k of plan.with ?? []) {
      const other = modelOf(k);
      if (isSwitchConvertible(other)) sources.push({ key: k, model: other });
      else missing.push(k);
    }
    const peer = peerKey ? modelOf(peerKey) : null;
    const manager = plan.target.os === 'fortilink' ? plan.target.fortigate : undefined;
    const fortigate = manager ? modelOf(manager) : null;
    const result = convertSwitch({
      sources,
      plan,
      missing,
      ...(manager && fortigate
        ? {
            fortigate: { key: manager, model: fortigate },
            uplinks: uplinkPorts(infra.links, sources, manager),
          }
        : {}),
      internal: internalPorts(infra.links, sources),
      ...(racks ? { racks } : {}),
      ...(peerKey && peer && !plan.with?.includes(peerKey)
        ? { peer: { key: peerKey, model: peer } }
        : {}),
    });
    return { sources, result, verification: verifySwitch(result, sources) };
    // The plan by value: a new object with the same choices converts nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey, key, model, modelOf, infra, deviceKey, peerKey, racks]);

  // The shows of the new switch, chosen or recognised, and those of the old ones without them.
  const [picked, setPicked] = useState<string[] | null>(null);
  const arrival = useMemo(() => {
    if (!work) return null;
    const files = shows ?? [];
    const own = picked?.filter((id) => files.some((f) => f.id === id));
    const selected = own ?? showsAfter(work.result, files);
    const excluded = new Set(selected);
    const before = new Map(
      work.sources.flatMap(({ key: k }) => {
        const state = stateWithout?.(k, excluded);
        return state ? [[k, state] as const] : [];
      }),
    );
    const parts = files
      .filter((f) => excluded.has(f.id))
      .map((f) => ({ file: f.id, state: f.state }));
    return {
      selected,
      before,
      report: parts.length > 0 ? checkArrivals(work.result, before, mergeStates(parts)) : null,
    };
  }, [work, shows, picked, stateWithout]);

  const updateRacks = () => {
    const cabling = work?.result.cabling;
    if (!work || !cabling || !onRacks) return;
    onRacks((file) => racksAfter(file, work.sources, work.result.target, cabling));
    onChange(donePlan(plan, work.result, new Date().toISOString()));
  };

  const chooser = (
    <fieldset disabled={locked} className="ncv-fieldset">
      <Stack gap="xs">
        <Group align="flex-end" gap="sm" wrap="wrap">
          <Select
            size="xs"
            w={230}
            label={t('switchMigration.os')}
            data={SWITCH_TARGETS.map((os) => ({
              value: os,
              label: t(`switchMigration.osName.${os}`),
            }))}
            value={target.os}
            allowDeselect={false}
            onChange={(v) => {
              if (!v || v === target.os) return;
              const fortigate = v === 'fortilink' ? likelyFortigate() : undefined;
              change({
                target: {
                  os: v as SwitchTargetOs,
                  members: [],
                  ...(target.hostname ? { hostname: target.hostname } : {}),
                  ...(fortigate ? { fortigate } : {}),
                },
                ports: onlySkips(plan.ports),
              });
            }}
            data-testid="switch-os"
          />
          {SWITCH_VERSIONS[target.os].length > 0 && (
            <Select
              size="xs"
              w={100}
              label={t('switchMigration.version')}
              data={[...SWITCH_VERSIONS[target.os]]}
              value={
                target.version ?? work?.result.target.version ?? DEFAULT_SWITCH_VERSION[target.os]
              }
              allowDeselect={false}
              onChange={(v) => v && change({ target: { ...target, version: v } })}
              data-testid="switch-version"
            />
          )}
          <TextInput
            size="xs"
            w={180}
            label={t('switchMigration.hostname')}
            placeholder={model.hostname ?? ''}
            title={t('switchMigration.hostnameHelp')}
            defaultValue={target.hostname ?? ''}
            maxLength={35}
            onBlur={(e) => {
              const v = e.currentTarget.value.trim();
              const { hostname, ...rest } = target;
              if (v !== (hostname ?? '')) change({ target: v ? { ...rest, hostname: v } : rest });
            }}
            data-testid="switch-hostname"
          />
          {others.length > 0 && (
            <MultiSelect
              size="xs"
              miw={280}
              maw={520}
              label={t('switchMigration.with')}
              title={t('switchMigration.withHelp')}
              placeholder={plan.with?.length ? '' : t('switchMigration.withPlaceholder')}
              data={[
                ...others,
                // Chosen before, and not in the client any more.
                ...(plan.with ?? [])
                  .filter((k) => !others.some((o) => o.value === k))
                  .map((k) => ({ value: k, label: k })),
              ]}
              value={plan.with ?? []}
              searchable
              maxValues={MAX_OTHERS}
              onChange={(v) =>
                change({
                  with: v,
                  ports: Object.fromEntries(
                    Object.entries(plan.ports).filter(([k]) => k === key || v.includes(k)),
                  ),
                })
              }
              data-testid="switch-with"
            />
          )}
          <SaveBadge state={saveState} />
        </Group>
        {target.os === 'fortilink' && (
          <Managed
            target={target}
            fortigates={fortigates}
            onChange={(next) => change({ target: next })}
          />
        )}
        <Members os={target.os} members={target.members} onChange={setMembers} />
      </Stack>
    </fieldset>
  );

  return (
    <Stack gap="sm" p="md" data-testid="switch-migration-view">
      <Text size="sm" c="dimmed">
        {t('switchMigration.intro')}
      </Text>
      {chooser}
      {peerKey && peerName && !plan.with?.includes(peerKey) && (
        <Alert color="blue" variant="light" p="xs" data-testid="switch-pair-hint">
          <Group justify="space-between" gap="xs">
            <Text size="sm">{t('switchMigration.pairHint', { name: peerName })}</Text>
            <Button
              size="compact-xs"
              variant="light"
              onClick={() => change({ with: [...(plan.with ?? []), peerKey] })}
              data-testid="switch-pair-add"
            >
              {t('switchMigration.pairAdd', { name: peerName })}
            </Button>
          </Group>
        </Alert>
      )}
      {!work ? (
        <Alert color="blue" variant="light" icon={<IconInfoCircle />} data-testid="switch-no-model">
          {t('switchMigration.noModel')}
        </Alert>
      ) : (
        <>
          {work.result.issues.length > 0 && (
            <Alert
              color="yellow"
              variant="light"
              p="xs"
              icon={<IconAlertTriangle size={16} />}
              data-testid="switch-issues"
            >
              {work.result.issues.map((i) => (
                <Text key={i.code} size="sm" data-testid="switch-issue" data-code={i.code}>
                  {t(`switchMigration.issue.${i.code}`, { names: i.names.join(', ') })}
                </Text>
              ))}
            </Alert>
          )}
          <Group gap="xs">
            <Counts result={work.result} />
            <Group gap={6} ml="auto">
              <Button
                size="compact-xs"
                variant="light"
                leftSection={<IconFileSpreadsheet size={14} />}
                onClick={async () => {
                  const { workbookBlob } = await import('../export/xlsx');
                  saveBlob(
                    await workbookBlob(
                      switchReportSheets(work.result, work.verification, t, i18n.language),
                    ),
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
                  const html = switchReportHtml(work.result, work.verification, t, {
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
            onChange={(v) => setSection(v as SwitchMigrationSection)}
            data={SECTIONS.map((s) => ({
              value: s,
              label: t(
                `switchMigration.section.${s === 'config' && work.result.next.fortilink ? 'commands' : s}`,
              ),
            }))}
            data-testid="migration-section"
          />
          {section === 'ports' && (
            <PortsSection
              result={work.result}
              sources={work.sources}
              chosen={plan.ports}
              locked={locked}
              onChange={(ports) => change({ ports })}
              own={key}
            />
          )}
          {section === 'cabling' && (
            <CablingSection
              result={work.result}
              sources={work.sources}
              racks={racks ?? {}}
              plan={plan}
              onChange={change}
            />
          )}
          {section === 'patch' && arrival && (
            <PatchSection
              result={work.result}
              racks={racks ?? {}}
              states={arrival.before}
              exportName={exportName}
            />
          )}
          {section === 'items' && <ItemsSection result={work.result} own={key} />}
          {section === 'config' && work.result.calls && (
            <>
              <Alert color="blue" variant="light" p="xs" data-testid="switch-calls-help">
                <Text size="sm">{t('switchMigration.calls.help')}</Text>
                <Text size="sm">{t('switchMigration.calls.steps')}</Text>
              </Alert>
              <ConfigPreview
                text={work.result.config}
                fileName={`${work.result.target.hostname}.txt`}
                script={{
                  text: merakiScript(work.result),
                  fileName: `${work.result.target.hostname}.py`,
                }}
              />
            </>
          )}
          {section === 'config' && work.result.next.fortilink && (
            <>
              <Alert color="blue" variant="light" p="xs" data-testid="switch-commands-help">
                <Text size="sm">{t('switchMigration.managed.help')}</Text>
                <Text size="sm">{t('switchMigration.managed.steps')}</Text>
              </Alert>
              <ConfigPreview
                text={work.result.config}
                fileName={`${work.result.target.hostname}.txt`}
                onPropose={null}
              />
            </>
          )}
          {section === 'config' && !work.result.calls && !work.result.next.fortilink && (
            <ConfigPreview
              text={work.result.config}
              fileName={`${work.result.target.hostname}.txt`}
              {...(onPropose
                ? {
                    onPropose: (name: string, text: string) =>
                      onPropose(name, text, model.hostname ?? work.result.target.hostname),
                  }
                : {})}
            />
          )}
          {section === 'verify' && (
            <VerifySection result={work.result} verification={work.verification} />
          )}
          {section === 'arrival' && arrival && (
            <ArrivalSection
              result={work.result}
              report={arrival.report}
              files={shows ?? []}
              selected={arrival.selected}
              onSelect={setPicked}
              exportName={exportName}
              {...(plan.done ? { done: plan.done } : {})}
              {...(onRacks && !locked && work.result.cabling?.places.some((p) => p.rack)
                ? { onUpdateRacks: updateRacks }
                : {})}
            />
          )}
        </>
      )}
    </Stack>
  );
}

/** A FortiSwitch managed by a FortiGate (#137): which one, the serial number, the gateways. */
function Managed({
  target,
  fortigates,
  onChange,
}: {
  target: SwitchTarget;
  fortigates: InfraDevice[];
  onChange(target: SwitchTarget): void;
}) {
  const { t } = useTranslation();
  const chosen = target.fortigate;
  return (
    <Group align="flex-end" gap="sm" wrap="wrap">
      <Select
        size="xs"
        w={230}
        label={t('switchMigration.managed.fortigate')}
        title={t('switchMigration.managed.fortigateHelp')}
        placeholder={t('switchMigration.managed.fortigateNone')}
        clearable
        data={[
          ...fortigates.map((d) => ({ value: d.key, label: d.hostname })),
          // Chosen before, and not in the client any more.
          ...(chosen && !fortigates.some((d) => d.key === chosen)
            ? [{ value: chosen, label: chosen }]
            : []),
        ]}
        value={chosen ?? null}
        onChange={(v) => {
          const { fortigate: _fortigate, ...rest } = target;
          onChange(v ? { ...rest, fortigate: v } : rest);
        }}
        data-testid="switch-fortigate"
      />
      <TextInput
        size="xs"
        w={180}
        label={t('switchMigration.managed.serial')}
        title={t('switchMigration.managed.serialHelp')}
        placeholder={t('switchMigration.managed.serialPlaceholder')}
        // Another value than the one typed: spaces and hyphens are not part of it.
        key={target.serial ?? ''}
        defaultValue={target.serial ?? ''}
        maxLength={30}
        onBlur={(e) => {
          const v = e.currentTarget.value;
          const { serial, ...rest } = target;
          if (v !== (serial ?? '')) onChange(v.trim() ? { ...rest, serial: v } : rest);
        }}
        data-testid="switch-serial"
      />
      <Switch
        size="xs"
        mb={6}
        label={t('switchMigration.managed.gateways')}
        title={t('switchMigration.managed.gatewaysHelp')}
        checked={Boolean(target.gateways)}
        onChange={(e) => {
          const { gateways: _gateways, ...rest } = target;
          onChange(e.currentTarget.checked ? { ...rest, gateways: true } : rest);
        }}
        data-testid="switch-gateways"
      />
    </Group>
  );
}

/** The new switch: its models, one for every member, and their network modules. */
function Members({
  os,
  members,
  onChange,
}: {
  os: SwitchTargetOs;
  members: NewMember[];
  /** Without the ports: the names of the ports are others. */
  onChange(members: NewMember[], ports?: SwitchPlan['ports']): void;
}) {
  const { t } = useTranslation();
  const models = useMemo(
    () => switchTargets(os).map((m) => ({ value: m.key, label: `${m.name} (${m.key})` })),
    [os],
  );
  const choose = (n: number, model: string) => {
    const module = uplinkModules(model)[0];
    const { rack, unit } = members[n] ?? {};
    const next = { model, ...(module ? { module } : {}), ...(rack && unit ? { rack, unit } : {}) };
    onChange(n < members.length ? members.map((m, i) => (i === n ? next : m)) : [...members, next]);
  };
  const shown: (NewMember | null)[] = members.length > 0 ? members : [null];
  return (
    <Stack gap={6}>
      {shown.map((m, n) => {
        const modules = m ? uplinkModules(m.model) : [];
        return (
          <Group key={n} gap="xs" align="center" data-testid="switch-member">
            <Text size="xs" w={70}>
              {t('switchMigration.member', { n: n + 1 })}
            </Text>
            <Select
              size="xs"
              w={360}
              searchable
              aria-label={t('switchMigration.model')}
              placeholder={t('switchMigration.modelPlaceholder')}
              data={models}
              value={m?.model ?? null}
              allowDeselect={false}
              onChange={(v) => v && choose(n, v)}
              data-testid="switch-model"
            />
            {modules.length > 0 && (
              <Select
                size="xs"
                w={170}
                aria-label={t('switchMigration.module')}
                placeholder={t('switchMigration.modulePlaceholder')}
                data={modules}
                value={m!.module ?? null}
                clearable
                onChange={(v) =>
                  onChange(
                    members.map((x, i) => {
                      if (i !== n) return x;
                      const { module: _module, ...rest } = x;
                      return v ? { ...rest, module: v } : rest;
                    }),
                  )
                }
                data-testid="switch-module"
              />
            )}
            {members.length > 1 && (
              <ActionIcon
                size="sm"
                variant="subtle"
                color="gray"
                aria-label={t('switchMigration.removeMember', { n: n + 1 })}
                onClick={() => onChange(members.filter((_, i) => i !== n))}
              >
                <IconX size={14} />
              </ActionIcon>
            )}
            {/* The commands are for one switch: a FortiSwitch is never in a stack. */}
            {n === members.length - 1 && members.length < MAX_MEMBERS && os !== 'fortilink' && (
              <Button
                size="compact-xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => {
                  // The same model, in a place of its own.
                  const { rack: _rack, unit: _unit, ...same } = members[n]!;
                  onChange([...members, same]);
                }}
                data-testid="switch-add-member"
              >
                {t('switchMigration.addMember')}
              </Button>
            )}
          </Group>
        );
      })}
    </Stack>
  );
}

function Counts({ result }: { result: SwitchConversion }) {
  const { t } = useTranslation();
  const counts = switchCounts(result);
  return SWITCH_ITEM_STATUSES.map((s) => (
    <Badge
      key={s}
      color={STATUS_COLOR[s]}
      variant="light"
      tt="none"
      data-testid={`migration-count-${s}`}
    >
      {t(`migration.status.${s}`)}: {counts[s]}
    </Badge>
  ));
}

/** The lines an element comes from: in the open file, or in the one of another switch. */
function DeviceSource({ device, own, src }: { device: string; own: string; src: Src }) {
  const api = useDeviceView();
  const value = useMemo(() => {
    if (device === own) return api;
    const file = api.infra.devices.find((d) => d.key === device);
    return {
      ...api,
      showSource: (s: Src) => {
        const range = sourceRange(s);
        if (!file || !range) return;
        // The lines of a managed switch are lines of what manages it.
        api.openFile(file.managedBy ? file.file : deviceViewId(file), range[0]);
      },
    };
  }, [api, device, own]);
  if (src.length === 0) return null;
  return (
    <DeviceViewContext.Provider value={value}>
      <SourceButton src={src} />
    </DeviceViewContext.Provider>
  );
}

interface PortRow {
  port: SourcePort;
  id: string;
  hostname: string;
  vlans: string;
  item: SwitchItem;
  target?: string;
  skip: boolean;
  chosen: boolean;
}

const PORT_FILTERS = ['all', 'used', 'missing', 'changed'] as const;
type PortFilter = (typeof PORT_FILTERS)[number];

function PortsSection({
  result,
  sources,
  chosen,
  locked,
  onChange,
  own,
}: {
  result: SwitchConversion;
  sources: SwitchSource[];
  chosen: SwitchPlan['ports'];
  /** The work is done: nothing changes any more (#100). */
  locked: boolean;
  onChange(ports: SwitchPlan['ports']): void;
  own: string;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<PortFilter>('all');
  const several = sources.length > 1;

  const rows = useMemo(() => {
    const items = new Map(
      result.items
        .filter((i) => i.kind === 'port')
        .map((i) => [portId(i.device, i.source), i] as const),
    );
    const names = new Map(result.sources.map((s) => [s.key, s.hostname]));
    const interfaces = new Map(
      sources.map((s) => [s.key, new Map(s.model.interfaces.map((i) => [i.name, i]))]),
    );
    return result.ports.flatMap((port): PortRow[] => {
      const id = portId(port.device, port.port);
      const item = items.get(id);
      const all = interfaces.get(port.device);
      const i = all?.get(port.port);
      if (!item || !i) return [];
      // The VLANs of a member of an aggregate can be written on the aggregate alone.
      const lag = i.lag && all?.get(i.lag.group);
      const vlans = vlanText(i.lag && lag ? lag : i, t);
      const routed = (lag || i).ipv4.length > 0;
      return [
        {
          port,
          id,
          hostname: names.get(port.device) ?? port.device,
          vlans: [i.lag?.group, vlans || (routed ? t('switchMigration.port.routed') : '')]
            .filter(Boolean)
            .join(' · '),
          item,
          ...(item.target ? { target: item.target } : {}),
          skip: Boolean(result.choices[id]?.skip),
          chosen: Boolean(chosen[port.device]?.[port.port]),
        },
      ];
    });
  }, [result, sources, chosen, t]);

  const assign = useCallback(
    (id: string, target: string) => onChange(assignPort(result, chosen, id, target)),
    [chosen, result, onChange],
  );

  const { fromFronts, toFronts, choices } = useMemo(() => {
    const colors = vlanColors([...new Set(sources.flatMap((s) => s.model.vlans.map((v) => v.id)))]);
    const models = new Map(sources.map((s) => [s.key, s.model]));
    const places = new Map<string, string>();
    const fills = new Map<string, { fill: string; row: PortRow }>();
    const from = new Map<string, FrontMember>();
    for (const r of rows) {
      const { port } = r;
      const fill = portFill(models.get(port.device)!, port.port, colors);
      if (r.target) {
        places.set(r.id, r.target);
        fills.set(r.target, { fill, row: r });
      }
      const key = `${port.device}|${port.member}`;
      if (!from.has(key))
        from.set(key, {
          key,
          name: result.ports.some((p) => p.device === port.device && p.member !== port.member)
            ? t('switchMigration.fronts.member', { name: r.hostname, n: port.member })
            : r.hostname,
          cells: [],
        });
      from.get(key)!.cells.push({
        id: r.id,
        name: port.port,
        label: String(port.index),
        title: [port.port, port.description, r.vlans, r.target && `→ ${r.target}`]
          .filter(Boolean)
          .join(' · '),
        uplink: port.uplink,
        medium: port.medium ?? 'copper',
        ...(r.target ? { fill } : {}),
        ...(r.item.status === 'unsupported' ? { missing: true } : {}),
      });
    }
    const to = result.target.members.map((m): FrontMember => ({
      key: String(m.member),
      name: t('switchMigration.fronts.member', { name: m.model, n: m.member }),
      cells: result.target.ports
        .filter((p) => p.member === m.member && !p.mgmt)
        .map((p) => {
          const there = fills.get(p.name);
          return {
            id: p.name,
            name: p.name,
            label: String(p.index),
            title: [
              p.name,
              there
                ? `← ${several ? `${there.row.hostname} ` : ''}${there.row.port.port}`
                : t('switchMigration.fronts.free'),
              there?.row.port.description,
            ]
              .filter(Boolean)
              .join(' · '),
            uplink: p.uplink,
            medium: p.medium,
            ...(there ? { fill: there.fill } : {}),
          };
        }),
    }));
    return { fromFronts: [...from.values()], toFronts: to, choices: places };
  }, [rows, result, sources, several, t]);

  const names = useMemo(
    () => result.target.ports.filter((p) => !p.mgmt).map((p) => p.name),
    [result],
  );
  const set = useCallback(
    (r: PortRow, choice: PortChoice | null) =>
      onChange(withPort(chosen, r.port.device, r.port.port, choice)),
    [chosen, onChange],
  );
  const columns = useMemo<ColumnDef<PortRow, unknown>[]>(
    () => [
      ...(several
        ? [
            {
              id: 'device',
              header: t('switchMigration.port.device'),
              accessorFn: (r: PortRow) => r.hostname,
              cell: hostnameCell,
            },
          ]
        : []),
      {
        id: 'source',
        header: t('switchMigration.port.source'),
        accessorFn: (r) => r.port.port,
        cell: ({ row }) => (
          <Group gap={4} wrap="nowrap">
            <Text size="sm" ff="monospace">
              {row.original.port.port}
            </Text>
            <DeviceSource device={row.original.port.device} own={own} src={row.original.item.src} />
          </Group>
        ),
      },
      {
        id: 'description',
        header: t('switchMigration.port.description'),
        accessorFn: (r) => r.port.description ?? '',
        cell: ({ getValue }) => (
          <Text size="sm" maw={180} truncate title={getValue() as string}>
            {getValue() as string}
          </Text>
        ),
      },
      {
        id: 'vlans',
        header: t('switchMigration.port.vlans'),
        accessorFn: (r) => r.vlans,
        cell: ({ getValue }) => (
          <Text size="xs" maw={180} truncate title={getValue() as string}>
            {getValue() as string}
          </Text>
        ),
      },
      {
        id: 'target',
        header: t('switchMigration.port.target'),
        accessorFn: (r) => r.target ?? '',
        cell: ({ row: { original: r } }) =>
          r.skip ? (
            <Text size="sm" c="dimmed">
              —
            </Text>
          ) : (
            <Select
              size="xs"
              // "1/1/48", or "TenGigabitEthernet1/0/48".
              w={names.some((n) => n.length > 10) ? 205 : 105}
              data={names}
              value={r.target ?? null}
              placeholder={t('switchMigration.port.none')}
              searchable
              allowDeselect={false}
              disabled={locked}
              onChange={(v) => v && assign(r.id, v)}
              aria-label={t('switchMigration.port.target')}
              data-testid="switch-port-target"
            />
          ),
      },
      {
        id: 'skip',
        header: t('switchMigration.port.skip'),
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <Group gap={4} wrap="nowrap">
            <Checkbox
              size="xs"
              checked={r.skip}
              disabled={locked}
              onChange={(e) => set(r, e.currentTarget.checked ? { skip: true } : null)}
              aria-label={t('switchMigration.port.skip')}
              data-testid="switch-port-skip"
            />
            {r.chosen && !r.skip && !locked && (
              <Tooltip label={t('switchMigration.port.auto')}>
                <ActionIcon
                  size="sm"
                  variant="subtle"
                  onClick={() => set(r, null)}
                  aria-label={t('switchMigration.port.auto')}
                  data-testid="switch-port-auto"
                >
                  <IconArrowBackUp size={14} />
                </ActionIcon>
              </Tooltip>
            )}
          </Group>
        ),
      },
      {
        id: 'status',
        header: t('migration.item.status'),
        accessorFn: (r) => t(`migration.status.${r.item.status}`),
        cell: ({ row }) => <StatusBadge status={row.original.item.status} />,
      },
      {
        id: 'reasons',
        header: t('migration.item.reasons'),
        accessorFn: (r) => switchReasonsText(r.item, t),
        cell: ({ getValue }) => <Reasons text={getValue() as string} />,
      },
    ],
    [t, several, names, assign, set, own, locked],
  );

  const data = rows.filter(
    (r) =>
      filter === 'all' ||
      (filter === 'used' && r.port.use === 'used') ||
      (filter === 'missing' && r.item.status === 'unsupported') ||
      (filter === 'changed' && r.chosen),
  );
  const changed = rows.filter((r) => r.chosen).length;
  return (
    <Stack gap="sm">
      <SwitchFronts sources={fromFronts} targets={toFronts} choices={choices} onAssign={assign} />
      <DataTable
        name="switch-ports"
        data={data}
        columns={columns}
        getRowId={(r) => r.id}
        height="calc(100vh - 420px)"
        toolbar={
          <Group gap="xs">
            <SegmentedControl
              size="xs"
              value={filter}
              onChange={(v) => setFilter(v as PortFilter)}
              data={PORT_FILTERS.map((f) => ({ value: f, label: t(`switchMigration.port.${f}`) }))}
              data-testid="switch-port-filter"
            />
            {changed > 0 && !locked && (
              <Button
                size="compact-xs"
                variant="subtle"
                leftSection={<IconArrowBackUp size={14} />}
                onClick={() => onChange({})}
                data-testid="switch-port-reset"
              >
                {t('switchMigration.port.reset')}
              </Button>
            )}
          </Group>
        }
      />
    </Stack>
  );
}

function StatusBadge({ status }: { status: SwitchItemStatus }) {
  const { t } = useTranslation();
  return (
    <Badge size="sm" variant="light" color={STATUS_COLOR[status]} tt="none" styles={FULL_LABEL}>
      {t(`migration.status.${status}`)}
    </Badge>
  );
}

/** A hostname on one line: it would break at its hyphens. */
const hostnameCell = ({ getValue }: { getValue(): unknown }) => (
  <Text size="sm" style={{ whiteSpace: 'nowrap' }}>
    {getValue() as string}
  </Text>
);

const Reasons = ({ text }: { text: string }) => (
  <Text size="xs" maw={460} truncate title={text}>
    {text}
  </Text>
);

/** Every element but the ports, which have their own section. */
function ItemsSection({ result, own }: { result: SwitchConversion; own: string }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'all' | SwitchItemStatus>('all');
  const [kind, setKind] = useState<string | null>(null);
  const items = useMemo(() => result.items.filter((i) => i.kind !== 'port'), [result]);
  const kinds = [...new Set(items.map((i) => i.kind))];
  const names = useMemo(() => new Map(result.sources.map((s) => [s.key, s.hostname])), [result]);
  const several = result.sources.length > 1;
  const columns = useMemo<ColumnDef<SwitchItem, unknown>[]>(
    () => [
      ...(several
        ? [
            {
              id: 'device',
              header: t('switchMigration.device'),
              accessorFn: (i: SwitchItem) => names.get(i.device) ?? i.device,
              cell: hostnameCell,
            },
          ]
        : []),
      {
        id: 'kind',
        header: t('migration.item.kind'),
        accessorFn: (i) => t(`switchMigration.kind.${i.kind}`),
      },
      {
        id: 'source',
        header: t('migration.item.source'),
        accessorFn: (i) => i.source,
        cell: ({ row }) => (
          <Group gap={4} wrap="nowrap">
            <Text size="sm" maw={260} truncate title={row.original.source}>
              {row.original.source}
            </Text>
            <DeviceSource device={row.original.device} own={own} src={row.original.src} />
          </Group>
        ),
      },
      {
        id: 'target',
        header: t('switchMigration.target'),
        accessorFn: (i) => i.target ?? '',
      },
      {
        id: 'status',
        header: t('migration.item.status'),
        accessorFn: (i) => t(`migration.status.${i.status}`),
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        id: 'reasons',
        header: t('migration.item.reasons'),
        accessorFn: (i) => switchReasonsText(i, t),
        cell: ({ getValue }) => <Reasons text={getValue() as string} />,
      },
    ],
    [t, several, names, own],
  );
  return (
    <DataTable
      name="switch-items"
      data={items.filter(
        (i) => (status === 'all' || i.status === status) && (!kind || i.kind === kind),
      )}
      columns={columns}
      getRowId={(i) => `${i.device}:${i.kind}:${i.source}`}
      height="calc(100vh - 420px)"
      toolbar={
        <Group gap="xs">
          <SegmentedControl
            size="xs"
            value={status}
            onChange={(v) => setStatus(v as 'all' | SwitchItemStatus)}
            data={[
              { value: 'all', label: t('migration.item.all') },
              ...SWITCH_ITEM_STATUSES.map((s) => ({
                value: s,
                label: t(`migration.status.${s}`),
              })),
            ]}
            data-testid="migration-status-filter"
          />
          <Select
            size="xs"
            w={180}
            placeholder={t('migration.item.allKinds')}
            clearable
            data={kinds.map((k) => ({ value: k, label: t(`switchMigration.kind.${k}`) }))}
            value={kind}
            onChange={setKind}
            data-testid="migration-kind-filter"
          />
        </Group>
      }
    />
  );
}

const OUTCOME_COLOR = { same: 'teal', expected: 'yellow', different: 'red' } as const;

function VerifySection({
  result,
  verification: v,
}: {
  result: SwitchConversion;
  verification: SwitchVerification;
}) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const os = t(`switchMigration.osName.${result.target.os}`);
  const names = useMemo(() => new Map(result.sources.map((s) => [s.key, s.hostname])), [result]);
  const outcome = useCallback(
    (o: keyof typeof OUTCOME_COLOR) => (
      <Badge size="sm" variant="light" color={OUTCOME_COLOR[o]} tt="none" styles={FULL_LABEL}>
        {t(`migration.verify.outcome.${o}`)}
      </Badge>
    ),
    [t],
  );
  const portColumns = useMemo<ColumnDef<PortCheck, unknown>[]>(
    () => [
      {
        id: 'device',
        header: t('switchMigration.port.device'),
        accessorFn: (p) => names.get(p.device) ?? p.device,
      },
      { id: 'port', header: t('switchMigration.port.source'), accessorFn: (p) => p.port },
      { id: 'target', header: t('switchMigration.port.target'), accessorFn: (p) => p.target },
      {
        id: 'outcome',
        header: t('migration.item.status'),
        accessorFn: (p) => t(`migration.verify.outcome.${p.outcome}`),
        cell: ({ row }) => outcome(row.original.outcome),
      },
      {
        id: 'differs',
        header: t('migration.verify.differs'),
        accessorFn: (p) => portDifferencesText(p, t),
      },
    ],
    [t, names, outcome],
  );
  const checkColumns = useMemo<ColumnDef<SwitchCheck, unknown>[]>(
    () => [
      {
        id: 'kind',
        header: t('migration.item.kind'),
        accessorFn: (c) => t(`switchMigration.kind.${c.kind}`),
      },
      { id: 'name', header: t('switchMigration.verify.item'), accessorFn: (c) => c.name },
      {
        id: 'meant',
        header: t('switchMigration.verify.meant'),
        accessorFn: (c) => c.meant,
        cell: ({ getValue }) => <Reasons text={getValue() as string} />,
      },
      {
        id: 'read',
        header: t('switchMigration.verify.read'),
        accessorFn: (c) => c.read,
        cell: ({ getValue }) => <Reasons text={getValue() as string} />,
      },
      {
        id: 'outcome',
        header: t('migration.item.status'),
        accessorFn: (c) => t(`migration.verify.outcome.${c.same ? 'same' : 'different'}`),
        cell: ({ row }) => outcome(row.original.same ? 'same' : 'different'),
      },
    ],
    [t, outcome],
  );
  const clean = v.recognized && v.unknownLines.length === 0;
  return (
    <Stack gap="xs" data-testid="switch-verification">
      <Text size="xs" c="dimmed" maw={760}>
        {t(
          `switchMigration.verify.${result.calls ? 'callsHelp' : result.next.fortilink ? 'commandsHelp' : 'help'}`,
        )}
      </Text>
      <Alert
        color={clean ? 'teal' : 'red'}
        variant="light"
        p="xs"
        title={t('migration.verify.reread')}
        data-testid="switch-reread"
      >
        {!v.recognized
          ? t('switchMigration.verify.notRecognized', { os })
          : clean
            ? result.calls
              ? t('switchMigration.verify.callsOk', { os, calls: result.calls.length })
              : t('switchMigration.verify.rereadOk', { os, lines: v.lines })
            : t('migration.verify.unknownLines', { lines: v.unknownLines.slice(0, 20).join(', ') })}
      </Alert>
      <Group gap="xs" justify="space-between">
        <Text size="sm" data-testid="switch-verify-summary">
          {switchVerifyText(v, t)}
        </Text>
        <Switch
          size="xs"
          label={t('migration.item.all')}
          checked={all}
          onChange={(e) => setAll(e.currentTarget.checked)}
          data-testid="switch-verify-all"
        />
      </Group>
      <Text size="sm" fw={600}>
        {t('switchMigration.verify.ports')}
      </Text>
      <DataTable
        name="switch-checked-ports"
        data={all ? v.ports : v.ports.filter((p) => p.outcome !== 'same')}
        columns={portColumns}
        getRowId={(p) => portId(p.device, p.port)}
        height={320}
      />
      <Text size="sm" fw={600}>
        {t('switchMigration.verify.checks')}
      </Text>
      <DataTable
        name="switch-checks"
        data={v.checks.filter((c) => all || !c.same)}
        columns={checkColumns}
        getRowId={(c) => `${c.kind}:${c.name}`}
        height={320}
      />
    </Stack>
  );
}
