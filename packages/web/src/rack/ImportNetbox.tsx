// The racks and the sockets from NetBox (#129): where it is, with which token, then what it would
// change. NetBox is kept with the devices of the client, like how to get into them; what it says
// stays in this window until it is confirmed.

import {
  Alert,
  Badge,
  Box,
  Button,
  Checkbox,
  Group,
  Loader,
  Modal,
  NumberInput,
  PasswordInput,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { IconCheck, IconDownload, IconKey, IconPlayerStop } from '@tabler/icons-react';
import {
  applyNetboxImport,
  deviceFile,
  livePort,
  netboxChanges,
  planNetboxImport,
  proposedSites,
  readNetbox,
  type LiveDevice,
  type NetboxContext,
  type NetboxItemRow,
  type NetboxPlace,
  type NetboxPlan,
  type NetboxSite,
  type RackFile,
} from '@ncv/core';
import type { TFunction } from 'i18next';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { archiveApi } from '../archive/api';
import type { DevicesDocument } from '../archive/useDevices';
import { Failure } from '../devices/Failure';
import { HOST } from '../devices/plan';
import { useReadings } from '../devices/useReadings';
import { Changes, Counts, LINES, More, Problems, SHOWN } from './ImportPreview';
import { position } from './position';

const KIND = 'netbox';
/** The files of the devices are read elsewhere: here there are none. */
const noFiles = () => Promise.resolve();

interface Props {
  client: string;
  document: DevicesDocument;
  context: NetboxContext;
  /** The sites of the app, by name. */
  sites: readonly string[];
  siteLabel(name: string): string;
  onImport(change: (file: RackFile) => RackFile, plan: NetboxPlan): void;
  onClose(): void;
}

export function ImportNetbox(props: Props) {
  const { client, document, context, sites, siteLabel, onImport, onClose } = props;
  const { t } = useTranslation();
  const known = (document.doc.devices ?? []).find((d) => d.kind === KIND);
  const [found, setFound] = useState<{ version: string; sites: NetboxSite[] } | null>(null);
  /** Where the user wants the racks of a site; the others go where they are proposed. */
  const [chosen, setChosen] = useState<Record<number, string>>({});
  const [overwrite, setOverwrite] = useState(true);
  const [others, setOthers] = useState(true);

  const onData = useCallback(async (from: string, reading: string) => {
    const answers = await archiveApi.readingData(from, reading);
    setFound({ version: answers.version ?? '', sites: readNetbox(answers) });
    setChosen({});
  }, []);
  const readings = useReadings(client, noFiles, onData);

  const choice = useMemo(() => {
    if (!found) return null;
    const proposed = proposedSites(found.sites, context, sites);
    return new Map(found.sites.map((s) => [s.id, chosen[s.id] ?? proposed.get(s.id) ?? '']));
  }, [found, chosen, context, sites]);
  const options = useMemo(() => ({ overwrite, others }), [overwrite, others]);
  const plan = useMemo(
    () => (found && choice ? planNetboxImport(found.sites, choice, context, options) : null),
    [found, choice, context, options],
  );
  const changes = plan ? netboxChanges(plan) : { racks: 0, items: 0, sockets: 0 };
  const total = changes.racks + changes.items + changes.sockets;

  return (
    <Modal
      opened
      onClose={onClose}
      size="min(1100px, 95vw)"
      title={t('rack.netbox.title')}
      data-testid="netbox-import"
    >
      <Stack gap="sm">
        <Text size="sm">{t('rack.netbox.help')}</Text>
        <Access
          // The list can arrive after the window is open.
          key={document.state === 'loading' ? 'loading' : 'here'}
          known={known}
          client={client}
          document={document}
          readings={readings}
          onStart={() => setFound(null)}
        />
        {found && choice && plan && (
          <>
            <Sites
              found={found.sites}
              choice={choice}
              sites={sites}
              siteLabel={siteLabel}
              onChoose={(id, name) => setChosen((all) => ({ ...all, [id]: name }))}
            />
            <Group justify="space-between" gap="xs">
              <Group gap={6}>
                <Badge variant="light" tt="none" data-testid="netbox-count" data-what="racks">
                  {t('rack.netbox.racks', { count: changes.racks })}
                </Badge>
                <Badge variant="light" tt="none" data-testid="netbox-count" data-what="items">
                  {t('rack.netbox.items', { count: changes.items })}
                </Badge>
                <Text size="xs" c="dimmed">
                  {t('rack.netbox.ofSockets')}
                </Text>
                <Counts plan={plan.sockets} />
              </Group>
              <Group gap="md">
                <Switch
                  size="xs"
                  checked={others}
                  onChange={(e) => setOthers(e.currentTarget.checked)}
                  label={t('rack.netbox.others')}
                  data-testid="netbox-others"
                />
                <Switch
                  size="xs"
                  checked={overwrite}
                  onChange={(e) => setOverwrite(e.currentTarget.checked)}
                  label={t('rack.netbox.overwrite')}
                  data-testid="netbox-overwrite"
                />
              </Group>
            </Group>
            <ItemProblems rows={plan.items} siteLabel={siteLabel} />
            <Problems plan={plan.sockets} siteLabel={siteLabel} ofApi />
            <Racks plan={plan} siteLabel={siteLabel} />
            {total === 0 && (
              <Text size="sm" c="dimmed" data-testid="netbox-nothing">
                {t('rack.netbox.nothing')}
              </Text>
            )}
            {changes.sockets > 0 && (
              <Changes
                rows={plan.sockets.rows.filter((r) => r.status === 'new' || r.status === 'changed')}
                siteLabel={siteLabel}
                ofApi
              />
            )}
          </>
        )}
        <Group justify="flex-end" gap="xs" className="ncv-import-actions">
          <Button size="xs" variant="default" onClick={onClose} data-testid="btn-netbox-cancel">
            {t('rack.cancel')}
          </Button>
          <Button
            size="xs"
            leftSection={<IconCheck size={14} />}
            disabled={total === 0}
            onClick={() => {
              if (!found || !choice || !plan) return;
              // The racks can have changed since they were shown: the plan is made again on them.
              onImport(
                (file) =>
                  applyNetboxImport(
                    planNetboxImport(found.sites, choice, { ...context, racks: file }, options),
                  ),
                plan,
              );
              onClose();
            }}
            data-testid="btn-netbox-confirm"
          >
            {t('rack.netbox.confirm', { count: total })}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Where NetBox is and how to get in, and how the reading is going. */
function Access({
  known,
  client,
  document,
  readings,
  onStart,
}: {
  known: LiveDevice | undefined;
  client: string;
  document: DevicesDocument;
  readings: ReturnType<typeof useReadings>;
  onStart(): void;
}) {
  const { t } = useTranslation();
  const { update, flush, state, doc } = document;
  const { progress, busy, saved, canSave, refreshSaved } = readings;
  const [id] = useState(() => known?.id ?? crypto.randomUUID());
  const [host, setHost] = useState(known?.host ?? '');
  const [port, setPort] = useState<number | string>(known?.port ?? livePort(KIND));
  const [tenant, setTenant] = useState(known?.console ?? '');
  const [site, setSite] = useState(known?.site ?? '');
  const [token, setToken] = useState('');
  const [save, setSave] = useState(false);
  const [tried, setTried] = useState(false);
  // A change can make a saved token no longer good.
  useEffect(() => {
    if (state === 'saved') void refreshSaved();
  }, [state, doc, refreshSaved]);

  const address = host.trim().toLowerCase();
  const validHost = HOST.test(address);
  const validPort = typeof port === 'number' && port >= 1 && port <= 65535;
  // The saved one is for this address, this tenant and this site only.
  const isSaved =
    id in saved &&
    known?.host === address &&
    known.port === port &&
    (known.console ?? '') === tenant.trim() &&
    (known.site ?? '') === site.trim();
  const validToken = isSaved || token.trim() !== '';

  const start = async (hostKey?: string) => {
    setTried(true);
    if (!validHost || !validPort || !validToken) return;
    const same = known?.host === address && known.port === port;
    const key = hostKey ?? (same ? known.hostKey : undefined);
    const device: LiveDevice = {
      id,
      name: 'NetBox',
      host: address,
      port,
      kind: KIND,
      ...(key ? { hostKey: key } : {}),
      ...(tenant.trim() ? { console: tenant.trim() } : {}),
      ...(site.trim() ? { site: site.trim() } : {}),
    };
    onStart();
    update((file) => deviceFile([...(file.devices ?? []).filter((d) => d.kind !== KIND), device]));
    // The server reads the list as it is saved.
    await flush();
    const login = token.trim() ? { [id]: { user: '', password: token.trim() } } : {};
    await readings.read([device], null, login, save);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void start();
  };

  const p = progress[id];
  const failed = p?.state === 'failed' ? p : null;
  const shown = failed?.error === 'host-key-new' ? failed.hostKey : undefined;
  return (
    <form onSubmit={submit} noValidate>
      <Stack gap="xs" data-testid="netbox-access" data-client={client}>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <Group align="flex-start" wrap="nowrap" gap="xs">
            <TextInput
              flex={1}
              size="xs"
              label={t('rack.netbox.address')}
              description={t('rack.netbox.addressHint')}
              value={host}
              maxLength={253}
              onChange={(e) => setHost(e.currentTarget.value)}
              error={tried && !validHost && t('live.addressWrong')}
              data-autofocus
              data-testid="input-netbox-host"
            />
            <NumberInput
              w={80}
              size="xs"
              label={t('live.port')}
              description={t('live.portHint', { port: livePort(KIND) })}
              value={port}
              min={1}
              max={65535}
              allowDecimal={false}
              hideControls
              onChange={setPort}
              error={tried && !validPort}
              data-testid="input-netbox-port"
            />
          </Group>
          <PasswordInput
            size="xs"
            label={t('live.token')}
            description={t(isSaved ? 'rack.netbox.tokenSaved' : 'rack.netbox.tokenHint')}
            value={token}
            maxLength={500}
            autoComplete="new-password"
            onChange={(e) => setToken(e.currentTarget.value)}
            error={tried && !validToken && t('rack.netbox.tokenNeeded')}
            data-testid="input-netbox-token"
          />
          <TextInput
            size="xs"
            label={t('rack.netbox.tenant')}
            description={t('rack.netbox.tenantHint')}
            value={tenant}
            maxLength={200}
            onChange={(e) => setTenant(e.currentTarget.value)}
            data-testid="input-netbox-tenant"
          />
          <TextInput
            size="xs"
            label={t('live.site')}
            description={t('rack.netbox.siteHint')}
            value={site}
            maxLength={200}
            onChange={(e) => setSite(e.currentTarget.value)}
            data-testid="input-netbox-site"
          />
        </SimpleGrid>
        <Group justify="space-between" gap="xs">
          {isSaved && token === '' ? (
            <Group gap={4} data-testid="netbox-saved">
              <IconKey size={12} aria-hidden />
              <Text size="xs" c="dimmed">
                {t('live.savedToken')}
              </Text>
              <Button
                size="compact-xs"
                variant="subtle"
                color="red"
                onClick={() => void readings.forget(id)}
                data-testid="btn-netbox-forget"
              >
                {t('live.forget')}
              </Button>
            </Group>
          ) : canSave ? (
            <Checkbox
              size="xs"
              label={t('rack.netbox.save')}
              checked={save}
              onChange={(e) => setSave(e.currentTarget.checked)}
              data-testid="check-netbox-save"
            />
          ) : (
            <span />
          )}
          {busy ? (
            <Group gap="xs">
              <Loader size={12} />
              <Text size="xs" style={{ overflowWrap: 'anywhere' }}>
                {p?.state === 'reading' && p.command ? p.command : t('live.connecting')}
              </Text>
              <Button
                size="xs"
                variant="light"
                color="red"
                leftSection={<IconPlayerStop size={14} />}
                onClick={() => void readings.stop()}
                data-testid="btn-netbox-stop"
              >
                {t('live.stop')}
              </Button>
            </Group>
          ) : (
            <Button
              type="submit"
              size="xs"
              variant={p?.state === 'done' ? 'default' : 'filled'}
              disabled={state === 'loading'}
              leftSection={<IconDownload size={14} />}
              data-testid="btn-netbox-read"
            >
              {t(p?.state === 'done' ? 'rack.netbox.readAgain' : 'rack.netbox.read')}
            </Button>
          )}
        </Group>
        {failed && (
          <Failure error={failed.error} hostKey={failed.hostKey} choices={failed.choices}>
            {shown && (
              <Button
                size="compact-xs"
                variant="light"
                color="orange"
                onClick={() => void start(shown.fingerprint)}
                data-testid="btn-netbox-trust"
              >
                {t('live.confirm')}
              </Button>
            )}
          </Failure>
        )}
        {p?.state === 'done' && p.refused.length > 0 && (
          <Alert color="orange" variant="light" p="xs" data-testid="netbox-refused">
            <Text size="xs">{t('rack.netbox.refused', { calls: p.refused.join(', ') })}</Text>
          </Alert>
        )}
      </Stack>
    </form>
  );
}

/** Which site of the app is each one of NetBox: the names are often not the same. */
function Sites({
  found,
  choice,
  sites,
  siteLabel,
  onChoose,
}: {
  found: readonly NetboxSite[];
  choice: ReadonlyMap<number, string>;
  sites: readonly string[];
  siteLabel(name: string): string;
  onChoose(id: number, name: string): void;
}) {
  const { t } = useTranslation();
  return (
    <Box>
      <Text fw={600} size="sm">
        {t('rack.netbox.sites')}
      </Text>
      <Text size="xs" c="dimmed">
        {t('rack.netbox.sitesHelp')}
      </Text>
      <ScrollArea.Autosize mah={220} type="auto">
        <Table fz="xs" verticalSpacing={4} data-testid="netbox-sites">
          <Table.Tbody>
            {found.map((s) => (
              <Table.Tr key={s.id} data-testid="netbox-site" data-name={s.name}>
                <Table.Td>
                  {s.name}{' '}
                  <Text span size="xs" c="dimmed">
                    {t('rack.racks', { count: s.racks.length })}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Select
                    size="xs"
                    aria-label={t('rack.netbox.siteOf', { name: s.name })}
                    data={[
                      { value: '', label: t('rack.netbox.skipSite') },
                      ...[...new Set([...sites, s.name])].map((name) => ({
                        value: name,
                        label: sites.includes(name)
                          ? siteLabel(name)
                          : t('rack.netbox.newSite', { name }),
                      })),
                    ]}
                    value={choice.get(s.id) ?? ''}
                    allowDeselect={false}
                    searchable
                    onChange={(value) => onChoose(s.id, value ?? '')}
                    data-testid="select-netbox-site"
                  />
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </ScrollArea.Autosize>
    </Box>
  );
}

/** What does not get in a rack; the things that are many, all together. */
function ItemProblems({
  rows,
  siteLabel,
}: {
  rows: readonly NetboxItemRow[];
  siteLabel(name: string): string;
}) {
  const { t } = useTranslation();
  const groups = useMemo(() => {
    const out = new Map<string, { kind: string; where: string; names: string[]; detail: string }>();
    for (const row of rows) {
      for (const { kind, detail } of row.problems) {
        const where = `${siteLabel(row.site)} · ${row.rack}`;
        const together = kind === 'no-unit' || kind === 'not-client';
        const key = [kind, where, together ? '' : `${row.name}|${detail}`].join('|');
        const group = out.get(key) ?? { kind, where, names: [], detail };
        group.names.push(row.name);
        out.set(key, group);
      }
    }
    return [...out];
  }, [rows, siteLabel]);
  if (groups.length === 0) return null;
  return (
    <Box>
      <Text fw={600} size="sm">
        {t('rack.netbox.problems')}
      </Text>
      <ScrollArea.Autosize mah={220} type="auto">
        <Table fz="xs" verticalSpacing={2} data-testid="netbox-problems">
          <Table.Tbody>
            {groups.slice(0, SHOWN).map(([key, g]) => (
              <Table.Tr key={key} data-testid="netbox-problem" data-kind={g.kind}>
                <Table.Td>{g.where}</Table.Td>
                <Table.Td>
                  {g.names.slice(0, LINES).join(', ')}
                  {g.names.length > LINES && '…'}
                </Table.Td>
                <Table.Td c={g.kind === 'not-client' ? 'dimmed' : 'red'}>
                  {t(`rack.netbox.problem.${g.kind}`, { detail: g.detail })}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </ScrollArea.Autosize>
      <More count={groups.length - SHOWN} />
    </Box>
  );
}

const placeText = (t: TFunction, place: NetboxPlace, from: NetboxPlace | undefined) =>
  [from && from.rack !== place.rack ? place.rack : '', position(t, place)]
    .filter(Boolean)
    .join(' · ');

/** The racks and what goes in them, with where it was when it moves. */
function Racks({ plan, siteLabel }: { plan: NetboxPlan; siteLabel(name: string): string }) {
  const { t } = useTranslation();
  const changed = <T extends { status: string }>(rows: readonly T[]) =>
    rows.filter((r) => r.status === 'new' || r.status === 'changed');
  const racks = changed(plan.racks);
  const items = changed(plan.items);
  if (racks.length + items.length === 0) return null;
  const units = (count: number) => t('rack.netbox.units', { count });
  return (
    <Box>
      <Text fw={600} size="sm">
        {t('rack.netbox.changes')}
      </Text>
      <ScrollArea.Autosize mah={320} type="auto">
        <Table fz="xs" verticalSpacing={2} data-testid="netbox-changes">
          <Table.Tbody>
            {racks.map((r) => (
              <Table.Tr
                key={`${r.site}|${r.name}`}
                data-testid="netbox-rack"
                data-status={r.status}
                data-name={r.name}
              >
                <Table.Td>{`${siteLabel(r.site)} · ${r.name}`}</Table.Td>
                <Table.Td fw={600}>
                  {t(r.status === 'new' ? 'rack.netbox.newRack' : 'rack.netbox.rackHeight')}
                </Table.Td>
                <Table.Td>
                  {r.before !== undefined && (
                    <Text size="xs" td="line-through" c="dimmed">
                      {units(r.before)}
                    </Text>
                  )}
                  <Text size="xs" fw={600}>
                    {units(r.after)}
                  </Text>
                </Table.Td>
              </Table.Tr>
            ))}
            {items.slice(0, SHOWN).map((r, i) => {
              const { before, after } = r;
              const moved =
                before && after && placeText(t, before, after) !== placeText(t, after, before);
              return (
                <Table.Tr
                  key={i}
                  data-testid="netbox-item"
                  data-status={r.status}
                  data-name={r.name}
                >
                  <Table.Td>{`${siteLabel(r.site)} · ${r.rack}`}</Table.Td>
                  <Table.Td>
                    {r.name}{' '}
                    <Text span size="xs" c="dimmed">
                      {t(`rack.kind.${r.kind}`)}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    {moved && (
                      <Text size="xs" td="line-through" c="dimmed">
                        {placeText(t, before, after)}
                      </Text>
                    )}
                    {after && (
                      <Text size="xs" fw={before && !moved ? undefined : 600}>
                        {placeText(t, after, before)}
                      </Text>
                    )}
                    {r.fills?.map((what) => (
                      <Text key={what} size="xs" fw={600}>
                        {t(`rack.netbox.fills.${what}`)}
                      </Text>
                    ))}
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </ScrollArea.Autosize>
      <More count={items.length - SHOWN} />
    </Box>
  );
}
