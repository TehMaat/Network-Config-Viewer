// An ADOM of a FortiManager (#112): the devices it manages, the policy packages with where they
// are installed, the templates, and what changes from one device to another.

import { Anchor, Badge, Code, Group, Paper, Stack, Text, Title } from '@mantine/core';
import {
  hostKey,
  type DeviceValue,
  type ManagedDevice,
  type Manager,
  type ManagerScope,
  type ManagerTemplate,
  type NormalizedInterface,
  type PolicyPackage,
  type Src,
} from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTable } from './DataTable';
import { SourceButton, useDeviceView } from './source';

/** "FGT-BR1, FGT-HQ (OFFICE)": the VDOM only when it is not the usual one. */
export const scopeText = (scopes: readonly ManagerScope[]): string =>
  scopes
    .map((s) => (s.vdom && s.vdom !== 'root' ? `${s.device} (${s.vdom})` : s.device))
    .join(', ');

export const mappingText = (i: NormalizedInterface): string =>
  i.mappings.map((m) => `${scopeText([m])}: ${m.interfaces.join(' ')}`).join(', ');

const source = <T extends { src: Src }>(): ColumnDef<T, unknown> => ({
  id: 'src',
  header: '',
  enableSorting: false,
  cell: (c) => <SourceButton src={c.row.original.src} />,
});

function Section({
  name,
  count,
  help = false,
  children,
}: {
  name: 'devices' | 'packages' | 'templates' | 'interfaces' | 'values';
  count: number;
  help?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return (
    <Paper withBorder p="sm" data-testid={`manager-${name}`} data-count={count}>
      <Title order={5} mb={help ? 2 : 'xs'}>
        {t(`manager.${name}`)}
      </Title>
      {help && (
        <Text size="xs" c="dimmed" mb="xs">
          {t(`manager.${name}Help`)}
        </Text>
      )}
      {children}
    </Paper>
  );
}

export function ManagerView({
  manager,
  onOpenPackage,
}: {
  manager: Manager;
  onOpenPackage(name: string): void;
}) {
  const { t } = useTranslation();
  const { infra, openFile } = useDeviceView();
  const [selected, setSelected] = useState<string | null>(null);

  const devices = useMemo<ColumnDef<ManagedDevice, unknown>[]>(
    () => [
      {
        id: 'name',
        header: t('manager.col.name'),
        accessorFn: (d) => d.name,
        cell: (c) => {
          const { name, hostname } = c.row.original;
          const key = hostKey(hostname ?? name);
          const loaded = infra.devices.find((d) => d.key === key && !d.managedBy);
          return loaded ? (
            <Anchor
              component="button"
              type="button"
              size="sm"
              ta="left"
              style={{ whiteSpace: 'nowrap' }}
              onClick={() => openFile(loaded.file)}
              data-testid="manager-open-device"
            >
              {name}
            </Anchor>
          ) : (
            name
          );
        },
      },
      { id: 'platform', header: t('manager.col.model'), accessorFn: (d) => d.platform ?? '' },
      { id: 'version', header: t('manager.col.version'), accessorFn: (d) => d.version ?? '' },
      { id: 'serial', header: t('manager.col.serial'), accessorFn: (d) => d.serial ?? '' },
      { id: 'ip', header: t('manager.col.address'), accessorFn: (d) => d.ip ?? '' },
      {
        id: 'packages',
        header: t('manager.col.package'),
        accessorFn: (d) =>
          manager.packages
            .filter((p) => p.installedOn.some((s) => s.device === d.name))
            .map((p) => p.name)
            .join(', '),
      },
      {
        id: 'connection',
        header: t('manager.col.connection'),
        accessorFn: (d) =>
          d.connected === undefined ? '' : t(d.connected ? 'manager.up' : 'manager.down'),
        cell: (c) => {
          const { connected } = c.row.original;
          return connected === undefined ? null : (
            <Badge size="sm" variant="light" tt="none" color={connected ? 'teal' : 'red'}>
              {c.getValue<string>()}
            </Badge>
          );
        },
      },
      {
        id: 'config',
        header: t('manager.col.config'),
        accessorFn: (d) =>
          d.configStatus
            ? t(`manager.config.${d.configStatus}`, { defaultValue: d.configStatus })
            : '',
        cell: (c) => {
          const { configStatus } = c.row.original;
          return configStatus ? (
            <Badge
              size="sm"
              variant="light"
              tt="none"
              color={
                configStatus === 'insync'
                  ? 'teal'
                  : configStatus === 'outofsync'
                    ? 'orange'
                    : 'gray'
              }
              data-testid="manager-config-status"
            >
              {c.getValue<string>()}
            </Badge>
          ) : null;
        },
      },
      source<ManagedDevice>(),
    ],
    [t, infra, openFile, manager],
  );

  const packages = useMemo<ColumnDef<PolicyPackage, unknown>[]>(
    () => [
      {
        id: 'name',
        header: t('manager.col.package'),
        accessorFn: (p) => p.name,
        cell: (c) => (
          <Anchor
            component="button"
            type="button"
            size="sm"
            ta="left"
            onClick={() => onOpenPackage(c.row.original.name)}
            data-testid="manager-open-package"
          >
            {c.row.original.name}
          </Anchor>
        ),
      },
      {
        id: 'installed',
        header: t('manager.col.installedOn'),
        accessorFn: (p) => scopeText(p.installedOn),
      },
      {
        id: 'options',
        header: t('manager.col.options'),
        accessorFn: (p) =>
          [p.centralNat && t('manager.centralNat'), p.policyBased && t('manager.policyBased')]
            .filter(Boolean)
            .join(', '),
      },
      source<PolicyPackage>(),
    ],
    [t, onOpenPackage],
  );

  const templates = useMemo<ColumnDef<ManagerTemplate, unknown>[]>(
    () => [
      { id: 'name', header: t('manager.col.name'), accessorFn: (x) => x.name },
      {
        id: 'kind',
        header: t('manager.col.kind'),
        accessorFn: (x) => `${t(`manager.template.${x.kind}`)}${x.jinja ? ' (Jinja)' : ''}`,
      },
      {
        id: 'installed',
        header: t('manager.col.installedOn'),
        accessorFn: (x) => scopeText(x.installedOn),
      },
      {
        id: 'members',
        header: t('manager.col.members'),
        accessorFn: (x) => (x.members ?? []).join(', '),
      },
      {
        id: 'description',
        header: t('manager.col.description'),
        accessorFn: (x) => x.description ?? '',
      },
      source<ManagerTemplate>(),
    ],
    [t],
  );

  const interfaces = useMemo<ColumnDef<NormalizedInterface, unknown>[]>(
    () => [
      { id: 'name', header: t('manager.col.name'), accessorFn: (i) => i.name },
      { id: 'default', header: t('manager.col.default'), accessorFn: (i) => i.default ?? '' },
      { id: 'mappings', header: t('manager.col.perDevice'), accessorFn: mappingText },
      source<NormalizedInterface>(),
    ],
    [t],
  );

  const values = useMemo<ColumnDef<DeviceValue, unknown>[]>(
    () => [
      { id: 'name', header: t('manager.col.object'), accessorFn: (v) => v.name },
      { id: 'device', header: t('manager.col.device'), accessorFn: (v) => scopeText([v]) },
      { id: 'value', header: t('manager.col.value'), accessorFn: (v) => v.value },
      source<DeviceValue>(),
    ],
    [t],
  );

  const templateId = (x: ManagerTemplate) => `${x.kind}/${x.name}`;
  const template = manager.templates.find((x) => templateId(x) === selected);
  return (
    <Stack gap="md" p="md" data-testid="view-manager">
      <Text size="sm" c="dimmed">
        {t('manager.intro', { adom: manager.adom })}
      </Text>
      <Section name="devices" count={manager.devices.length}>
        <DataTable
          name="manager-devices"
          data={manager.devices}
          columns={devices}
          getRowId={(d) => d.name}
          filter={manager.devices.length > 10}
        />
      </Section>
      <Section name="packages" count={manager.packages.length}>
        <DataTable
          name="manager-packages"
          data={manager.packages}
          columns={packages}
          getRowId={(p) => p.name}
          filter={manager.packages.length > 10}
        />
      </Section>
      <Section name="templates" count={manager.templates.length} help>
        <DataTable
          name="manager-templates"
          data={manager.templates}
          columns={templates}
          getRowId={templateId}
          selectedId={selected}
          onRowClick={(x) => setSelected(templateId(x) === selected ? null : templateId(x))}
          filter={manager.templates.length > 10}
        />
        {template?.text && (
          <Stack gap={4} mt="sm" data-testid="manager-template-text">
            <Group gap="xs">
              <Text size="sm" fw={600}>
                {template.name}
              </Text>
              <SourceButton src={template.src} />
            </Group>
            <Code block>{template.text}</Code>
          </Stack>
        )}
      </Section>
      <Section name="interfaces" count={manager.interfaces.length} help>
        <DataTable
          name="manager-interfaces"
          data={manager.interfaces}
          columns={interfaces}
          getRowId={(i) => i.name}
          filter={manager.interfaces.length > 10}
        />
      </Section>
      <Section name="values" count={manager.values.length} help>
        <DataTable
          name="manager-values"
          data={manager.values}
          columns={values}
          getRowId={(v) => `${v.kind}/${v.name}/${v.device}/${v.vdom ?? ''}`}
          filter={manager.values.length > 10}
        />
      </Section>
    </Stack>
  );
}
