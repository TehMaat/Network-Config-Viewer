// The pair a switch is half of (#77): the vPC domain of two Nexus or the VSX pair of two
// Aruba CX (#79), with the link between them, the keepalive and the LAGs across the two
// switches, side by side, with what the shows say.

import { Badge, Button, Group, Paper, SimpleGrid, Table, Text, Title } from '@mantine/core';
import { IconArrowRight } from '@tabler/icons-react';
import type { DeviceModel, Interface } from '@ncv/core';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ShowSourceButton, SourceButton, useDeviceView } from './source';
import { shortInterfaceName, vlanText } from './values';

/** Key, label, value and what the shows say about it. */
type Fact = [string, string, ReactNode, ReactNode?];

export function PairPanel({ model }: { model: DeviceModel }) {
  const { t } = useTranslation();
  const { state, infra, deviceKey, modelOf, openFile } = useDeviceView();
  const pair = model.pair;
  if (!pair) return null;
  const known = infra.pairs.find((p) => p.a === deviceKey || p.b === deviceKey);
  const peerKey = known && (known.a === deviceKey ? known.b : known.a);
  const peer = infra.devices.find((d) => d.key === peerKey);
  const peerModel = peerKey ? modelOf(peerKey) : null;
  const live = state?.pair;
  /** The words of vPC or of VSX. */
  const context = pair.kind;

  const lags = new Map<string, { here?: Interface; there?: Interface }>();
  for (const i of model.interfaces) if (i.mclag) lags.set(i.mclag.id, { here: i });
  for (const i of peerModel?.interfaces ?? [])
    if (i.mclag) lags.set(i.mclag.id, { ...lags.get(i.mclag.id), there: i });
  const rows = [...lags.entries()].sort(([x], [y]) => Number(x) - Number(y));

  const status = (ok: boolean | undefined, text: string | undefined) =>
    text ? (
      <Badge size="sm" variant="light" tt="none" color={ok ? 'teal' : 'red'}>
        {text}
      </Badge>
    ) : null;
  const fact = ([key, label, value, badge]: Fact) => (
    <div key={key} data-testid={`pair-${key}`}>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Group gap={6}>
        <Text size="sm" fw={500} style={{ overflowWrap: 'anywhere' }}>
          {value ?? '—'}
        </Text>
        {badge}
      </Group>
    </div>
  );
  const port = (i: Interface | undefined) =>
    i ? (
      <>
        <Text span size="sm" ff="monospace">
          {shortInterfaceName(i.name)}
        </Text>
        <Text span size="xs" c="dimmed" ml={6}>
          {i.members?.map(shortInterfaceName).join(', ')}
        </Text>
      </>
    ) : (
      <Text span size="sm" c="orange">
        {t('pair.absent')}
      </Text>
    );

  const facts: Fact[] = [
    ['domain', t('pair.domain', { context }), pair.domain || null],
    [
      'peer',
      t('pair.peer'),
      peer ? (
        <Button
          key="open"
          size="compact-xs"
          variant="light"
          rightSection={<IconArrowRight size={12} />}
          onClick={() => openFile(peer.file)}
          data-testid="pair-open"
        >
          {peer.hostname}
        </Button>
      ) : (
        t('pair.peerMissing')
      ),
      status(live?.peerUp, live?.peerText),
    ],
    [
      'role',
      t('pair.role'),
      [
        live?.role ?? pair.role,
        pair.rolePriority !== undefined && t('pair.priority', { priority: pair.rolePriority }),
      ]
        .filter(Boolean)
        .join(' · ') || null,
    ],
    [
      'link',
      t('pair.peerLink', { context }),
      pair.peerLink && port(model.interfaces.find((i) => i.name === pair.peerLink)),
      live?.peerLink &&
        status(live.peerLink.up, t(live.peerLink.up ? 'pair.linkUp' : 'pair.linkDown')),
    ],
    [
      'keepalive',
      t('pair.keepalive'),
      pair.keepalive &&
        t('pair.keepaliveIn', {
          ip: pair.keepalive.destination,
          vrf: pair.keepalive.vrf ?? 'default',
        }),
      status(live?.keepaliveUp, live?.keepaliveText),
    ],
  ];
  if (live?.consistencyText)
    facts.push([
      'consistency',
      t('pair.consistency', { context }),
      status(live.consistent, live.consistencyText),
    ]);

  return (
    <Paper withBorder p="sm" data-testid="pair" data-domain={pair.domain}>
      <Group justify="space-between" mb="xs" gap="xs">
        <Title order={5}>{t('pair.title', { context })}</Title>
        <Group gap={4}>
          {live && <ShowSourceButton item={live} />}
          <SourceButton src={pair.src} />
        </Group>
      </Group>
      <SimpleGrid cols={{ base: 2, sm: 3, lg: 4 }} spacing="sm" mb="sm">
        {facts.map(fact)}
      </SimpleGrid>
      {rows.length > 0 && (
        <Table.ScrollContainer minWidth={560}>
          <Table fz="sm" verticalSpacing={4}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('pair.col.id', { context })}</Table.Th>
                <Table.Th>{t('ports.col.description')}</Table.Th>
                <Table.Th>{model.hostname ?? t('pair.here')}</Table.Th>
                {peer && <Table.Th>{peer.hostname}</Table.Th>}
                <Table.Th>{t('ports.col.vlan')}</Table.Th>
                {live && <Table.Th>{t('ports.col.live')}</Table.Th>}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map(([id, { here, there }]) => {
                const seen = live?.lags.find((l) => l.id === id);
                return (
                  <Table.Tr key={id} data-testid="pair-lag" data-id={id}>
                    <Table.Td fw={600}>{id}</Table.Td>
                    <Table.Td>{(here ?? there)!.description}</Table.Td>
                    <Table.Td>{port(here)}</Table.Td>
                    {peer && <Table.Td>{port(there)}</Table.Td>}
                    <Table.Td>{vlanText((here ?? there)!, t)}</Table.Td>
                    {live && (
                      <Table.Td>
                        {seen && (
                          <Group gap={4} wrap="nowrap">
                            {status(
                              seen.up && seen.consistent !== false,
                              seen.consistent === false && seen.reason
                                ? `${seen.statusText} · ${seen.reason}`
                                : seen.statusText,
                            )}
                            <ShowSourceButton item={{ ...seen, file: seen.file ?? live.file }} />
                          </Group>
                        )}
                      </Table.Td>
                    )}
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Paper>
  );
}
