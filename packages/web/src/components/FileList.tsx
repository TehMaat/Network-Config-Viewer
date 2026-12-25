import {
  ActionIcon,
  Badge,
  Box,
  Group,
  Loader,
  NavLink,
  ScrollArea,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconBuilding,
  IconCloudX,
  IconFileText,
  IconFileUnknown,
  IconLockAccess,
  IconPin,
  IconPinnedOff,
  IconPlug,
  IconServer,
  IconServer2,
  IconSitemap,
  IconTerminal2,
  IconTopologyStar3,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { siteProblems, type Infrastructure } from '@ncv/core';
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { baseName, formatOrigin, formatPath } from '../format';
import type { ShowLinks } from '../state/devices';
import { managedViewId, problemsOf, worstSeverity } from '../state/infra';
import { problemsSummary, SEVERITY_COLOR } from '../views/problems';
import { effectiveDetection } from '../state/effective';
import type { FileEntry, TextEntry } from '../state/files';
import { fileDate, type DeviceGroup } from '../state/groups';

interface Props {
  files: FileEntry[];
  /** Configurations grouped by device, with the current one and the previous versions. */
  groups: DeviceGroup[];
  /** The devices put together: their sites order the list (#15). */
  infra: Infrastructure;
  /** The map of the client is open. */
  mapOpen: boolean;
  onOpenMap(): void;
  /** The VPN of the client is open (#15, part 2). */
  vpnOpen: boolean;
  onOpenVpn(): void;
  /** The racks of the client are open (#31), and how many there are. */
  rackOpen: boolean;
  onOpenRack(): void;
  /** The survey of the sockets (#127), in a client with patch panels. */
  onOpenSurvey?(): void;
  surveyOpen?: boolean;
  rackCount: number;
  /** The page of a site that is open, by id (#56). */
  siteOpen: string | null;
  onOpenSite(id: string): void;
  deviceOf: ShowLinks['deviceOf'];
  selectedId: string | null;
  processing: boolean;
  /** A client is open: the files are saved in its archive. */
  clientOpen: boolean;
  /** Not for a user who may only look (#104). */
  canRemove: boolean;
  onSelect(id: string): void;
  onRemove(id: string): void;
  onClear(): void;
  onPin(entry: TextEntry, pinned: boolean): void;
}

type Role = 'current' | 'version' | 'show';

const CURRENT: Role = 'current';
const VERSION: Role = 'version';
const SHOW: Role = 'show';

export function FileList({
  files,
  groups,
  infra,
  mapOpen,
  onOpenMap,
  vpnOpen,
  onOpenVpn,
  rackOpen,
  onOpenRack,
  onOpenSurvey,
  surveyOpen = false,
  rackCount,
  siteOpen,
  onOpenSite,
  deviceOf,
  selectedId,
  processing,
  clientOpen,
  canRemove,
  onSelect,
  onRemove,
  onClear,
  onPin,
}: Props) {
  const { t } = useTranslation();
  // Every device with its versions and shows; the other files after them.
  const { devices, rest } = useMemo(() => {
    const devices = groups.map((group) => {
      // A session log with the configuration is listed once, as a version of the device (#66).
      const own = new Set([group.current.id, ...group.versions.map((v) => v.id)]);
      return {
        group,
        shows: files.filter(
          (f): f is TextEntry =>
            f.type === 'text' &&
            !own.has(f.id) &&
            deviceOf.get(f.id)?.device.id === group.current.id,
        ),
      };
    });
    const placed = new Set(
      devices.flatMap(({ group, shows }) => [
        group.current.id,
        ...group.versions.map((v) => v.id),
        ...shows.map((s) => s.id),
      ]),
    );
    return { devices, rest: files.filter((f) => !placed.has(f.id)) };
  }, [files, groups, deviceOf]);
  // The devices by site, in the order of the sites of the map; a single unnamed site has no title.
  const sections = useMemo(() => {
    const siteOf = new Map(infra.devices.map((d) => [d.key, d.site]));
    const named = infra.sites.some((s) => s.name);
    const order = [...infra.sites.map((s) => s.id), ''];
    const bySite = new Map<string, typeof devices>();
    for (const d of devices) {
      const site = siteOf.get(d.group.key) ?? '';
      bySite.set(site, [...(bySite.get(site) ?? []), d]);
    }
    return order
      .filter((id) => bySite.has(id))
      .map((id) => ({
        id,
        title: named ? (infra.sites.find((s) => s.id === id)?.name ?? '') : null,
        devices: bySite.get(id)!,
      }));
  }, [devices, infra]);
  const item = (file: FileEntry, role?: Role, extra?: { pinned?: boolean; pinnable?: boolean }) => (
    <FileItem
      key={file.id}
      file={file}
      role={role}
      clientOpen={clientOpen}
      active={file.id === selectedId}
      onSelect={() => onSelect(file.id)}
      {...(canRemove ? { onRemove: () => onRemove(file.id) } : {})}
      {...(file.type === 'text' && extra?.pinnable
        ? { onPin: () => onPin(file, true) }
        : file.type === 'text' && extra?.pinned
          ? { onUnpin: () => onPin(file, false) }
          : {})}
    />
  );
  return (
    <Stack gap={0} flex={1} mih={0}>
      <Group justify="space-between" px="sm" py="xs" className="ncv-list-header">
        <Text fw={600} size="sm">
          {t('files.title')}
          <Text span c="dimmed" size="sm" ml={6} data-testid="file-count">
            {t('files.count', { count: files.length })}
          </Text>
        </Text>
        {files.length > 0 && !clientOpen && (
          <Tooltip label={t('files.clear')}>
            <ActionIcon
              variant="subtle"
              color="gray"
              onClick={onClear}
              aria-label={t('files.clear')}
              data-testid="btn-clear"
            >
              <IconTrash size={16} />
            </ActionIcon>
          </Tooltip>
        )}
      </Group>
      {processing && (
        <Group gap="xs" px="sm" py="xs" data-testid="processing">
          <Loader size="xs" />
          <Text size="xs" c="dimmed">
            {t('files.processing')}
          </Text>
        </Group>
      )}
      <ScrollArea flex={1} type="auto" scrollbars="y">
        {files.length === 0 && !processing && (
          <Text size="sm" c="dimmed" px="sm" py="xs">
            {t('files.empty')}
          </Text>
        )}
        {groups.length > 0 && (
          <NavLink
            component="button"
            type="button"
            active={mapOpen}
            onClick={onOpenMap}
            label={
              <Text size="sm" fw={600}>
                {t('map.nav')}
              </Text>
            }
            description={t('map.navDescription', {
              devices: t('map.devices', { count: infra.devices.length }),
              links: t('map.links', { count: infra.links.length }),
            })}
            leftSection={<IconTopologyStar3 size={18} />}
            rightSection={
              infra.problems.length > 0 ? (
                <Tooltip label={problemsSummary(infra.problems, t)}>
                  <Badge
                    size="sm"
                    circle={infra.problems.length < 10}
                    color={SEVERITY_COLOR[worstSeverity(infra.problems)!]}
                    data-testid="nav-map-problems"
                    data-count={infra.problems.length}
                  >
                    {infra.problems.length}
                  </Badge>
                </Tooltip>
              ) : null
            }
            data-testid="nav-map"
          />
        )}
        {groups.length > 0 && (
          <NavLink
            component="button"
            type="button"
            active={vpnOpen}
            onClick={onOpenVpn}
            label={
              <Text size="sm" fw={600}>
                {t('vpnClient.nav')}
              </Text>
            }
            description={t('vpnClient.navDescription', {
              tunnels: t('vpnClient.tunnels', {
                count: infra.links.filter((l) => l.kind === 'ipsec').length,
              }),
              shortcuts: t('vpnClient.shortcuts', {
                count: infra.links.filter((l) => l.kind === 'shortcut').length,
              }),
            })}
            leftSection={<IconLockAccess size={18} />}
            data-testid="nav-vpn"
          />
        )}
        {(groups.length > 0 || rackCount > 0) && (
          <NavLink
            component="button"
            type="button"
            active={rackOpen}
            onClick={onOpenRack}
            label={
              <Text size="sm" fw={600}>
                {t('rack.nav')}
              </Text>
            }
            description={t('rack.navDescription', {
              racks: t('rack.racks', { count: rackCount }),
            })}
            leftSection={<IconServer size={18} />}
            data-testid="nav-rack"
          />
        )}
        {onOpenSurvey && (
          <NavLink
            component="button"
            type="button"
            active={surveyOpen}
            onClick={onOpenSurvey}
            label={
              <Text size="sm" fw={600}>
                {t('survey.title')}
              </Text>
            }
            description={t('survey.navDescription')}
            leftSection={<IconPlug size={18} />}
            data-testid="nav-survey"
          />
        )}
        {sections.map((section) => (
          <Box
            key={section.id || 'none'}
            data-testid="site-section"
            data-site={section.title ?? ''}
          >
            {section.title !== null && (
              // The name of the site opens its page (#56).
              <UnstyledButton
                className={`ncv-site-header${siteOpen === section.id ? ' ncv-site-header-active' : ''}`}
                onClick={() => section.id && onOpenSite(section.id)}
                title={t('site.open')}
                data-testid="site-header"
                data-active={siteOpen === section.id ? 'yes' : 'no'}
              >
                <Group gap={6} wrap="nowrap" px="sm" pt="xs" pb={2}>
                  <IconBuilding size={12} aria-hidden />
                  <Text size="xs" fw={700} c="dimmed" tt="uppercase" truncate="end">
                    {section.title || t('map.noSite')}
                  </Text>
                  <ProblemDot problems={siteProblems(infra, section.id)} />
                </Group>
              </UnstyledButton>
            )}
            {section.devices.map(({ group, shows }) => (
              <Box
                key={group.key}
                className="ncv-device-group"
                data-testid="device-group"
                data-device={group.hostname}
              >
                <UnstyledButton
                  className="ncv-device-header"
                  onClick={() => onSelect(group.current.id)}
                  data-testid="device-header"
                >
                  <Group gap={6} wrap="nowrap" px="sm" py={4}>
                    <IconServer2 size={14} aria-hidden />
                    <Text size="xs" fw={700} truncate="end">
                      {group.hostname}
                    </Text>
                    <ProblemDot problems={problemsOf(infra, group.key)} />
                  </Group>
                </UnstyledButton>
                {item(group.current, CURRENT, { pinned: group.pinned })}
                {group.versions.map((v) => item(v, VERSION, { pinnable: true }))}
                {shows.map((s) => item(s, SHOW))}
                {/* The FortiSwitches the FortiGate manages, each with its page (#15, part 4). */}
                {infra.devices
                  .filter((d) => d.managedBy === group.key && d.serial)
                  .map((d) => {
                    const id = managedViewId(d.file, d.serial!);
                    return (
                      <NavLink
                        key={d.key}
                        component="button"
                        type="button"
                        active={selectedId === id}
                        onClick={() => onSelect(id)}
                        className="ncv-file-item ncv-file-managed"
                        label={
                          <Group gap={6} wrap="nowrap">
                            <Text size="sm" fw={500} truncate="end">
                              {d.hostname}
                            </Text>
                            <ProblemDot problems={problemsOf(infra, d.key)} />
                          </Group>
                        }
                        description={t(
                          d.os === 'omada-switch'
                            ? 'managed.navDescriptionOmada'
                            : d.os === 'meraki-switch'
                              ? 'managed.navDescriptionMeraki'
                              : d.vendor === 'ubiquiti'
                                ? 'managed.navDescriptionUnifi'
                                : 'managed.navDescription',
                          { model: d.model ?? '' },
                        )}
                        leftSection={<IconSitemap size={18} />}
                        data-testid="managed-item"
                        data-device={d.hostname}
                      />
                    );
                  })}
              </Box>
            ))}
          </Box>
        ))}
        {devices.length > 0 && rest.length > 0 && (
          <Text size="xs" fw={700} c="dimmed" px="sm" pt="xs" pb={2} data-testid="other-files">
            {t('files.others')}
          </Text>
        )}
        {rest.map((file) => item(file))}
      </ScrollArea>
    </Stack>
  );
}

/** A dot in the colour of the most serious problem of a device with the others (#15). */
function ProblemDot({ problems }: { problems: ReturnType<typeof problemsOf> }) {
  const { t } = useTranslation();
  const worst = worstSeverity(problems);
  if (!worst) return null;
  return (
    <Tooltip label={problemsSummary(problems, t)}>
      <Box
        component="span"
        className={`ncv-problem-dot ncv-problem-dot-${worst}`}
        aria-label={problemsSummary(problems, t)}
        data-testid="device-problems"
        data-severity={worst}
        data-count={problems.length}
      />
    </Tooltip>
  );
}

function FileItem({
  file,
  role,
  clientOpen,
  active,
  onSelect,
  onRemove,
  onPin,
  onUnpin,
}: {
  file: FileEntry;
  role: Role | undefined;
  clientOpen: boolean;
  active: boolean;
  onSelect(): void;
  onRemove?(): void;
  onPin?(): void;
  onUnpin?(): void;
}) {
  const { t } = useTranslation();
  const name = file.type === 'text' ? file.name : baseName(file.path.at(-1) ?? '');
  const origin = formatOrigin(file.path, name);
  const saved =
    file.type !== 'text' || !clientOpen
      ? 'no'
      : file.saveError
        ? 'error'
        : file.archived
          ? 'yes'
          : 'pending';
  return (
    <Group
      gap={0}
      wrap="nowrap"
      className={role ? `ncv-file-item ncv-file-${role}` : 'ncv-file-item'}
      data-testid="file-item"
      data-file-name={name}
      data-status={file.type}
      data-role={role ?? ''}
      data-saved={saved}
    >
      <NavLink
        component="button"
        type="button"
        active={active}
        onClick={onSelect}
        title={formatPath(file.path)}
        style={{ flex: 1, minWidth: 0 }}
        label={
          <Text size="sm" fw={500} truncate="end">
            {name}
          </Text>
        }
        description={
          <Box component="span" display="block">
            {origin && (
              <Text size="xs" c="dimmed" truncate="end" span display="block">
                {origin}
              </Text>
            )}
            <Text
              size="xs"
              c={file.type === 'issue' ? 'orange' : 'dimmed'}
              truncate="end"
              span
              display="block"
            >
              {file.type === 'issue' ? t('files.unreadable') : <Summary file={file} />}
            </Text>
            {file.type === 'text' && role && role !== 'show' && (
              <VersionLine file={file} role={role} />
            )}
          </Box>
        }
        leftSection={<FileIcon file={file} />}
      />
      {saved === 'pending' && <Loader size={12} mx={4} data-testid="saving" />}
      {saved === 'error' && file.type === 'text' && (
        <Tooltip
          label={t(`clients.error.${file.saveError}`, { defaultValue: t('clients.error.generic') })}
        >
          <IconCloudX size={16} color="var(--mantine-color-orange-6)" data-testid="save-error" />
        </Tooltip>
      )}
      {onPin && (
        <IconAction label={t('files.pin')} onClick={onPin} testId="btn-pin">
          <IconPin size={14} />
        </IconAction>
      )}
      {onUnpin && (
        <IconAction label={t('files.unpin')} onClick={onUnpin} testId="btn-unpin">
          <IconPinnedOff size={14} />
        </IconAction>
      )}
      {onRemove && (
        <Tooltip label={clientOpen ? t('files.delete') : t('files.remove')} openDelay={400}>
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            mx={6}
            aria-label={clientOpen ? t('files.delete') : t('files.remove')}
            onClick={onRemove}
            data-testid="btn-remove"
          >
            <IconX size={14} />
          </ActionIcon>
        </Tooltip>
      )}
    </Group>
  );
}

function FileIcon({ file }: { file: FileEntry }) {
  if (file.type === 'issue')
    return <IconAlertTriangle size={18} color="var(--mantine-color-orange-6)" />;
  const kind = effectiveDetection(file.detection, file.overrides).kind.value;
  if (kind === 'show') return <IconTerminal2 size={18} />;
  if (kind === 'config') return <IconFileText size={18} />;
  return <IconFileUnknown size={18} />;
}

function Summary({ file }: { file: TextEntry }) {
  const { t } = useTranslation();
  const e = effectiveDetection(file.detection, file.overrides);
  const parts: string[] = [];
  if (e.os.value)
    parts.push(t(`os.${e.os.value}`) + (e.version.value ? ` ${e.version.value}` : ''));
  else if (e.vendor.value) parts.push(t(`vendor.${e.vendor.value}`));
  if (e.model.value) parts.push(e.model.value);
  if (e.hostname.value) parts.push(e.hostname.value);
  if (e.kind.value !== 'config') parts.unshift(t(`kind.${e.kind.value ?? 'unknown'}`));
  return <>{parts.join(' · ')}</>;
}

function IconAction({
  label,
  onClick,
  testId,
  children,
}: {
  label: string;
  onClick(): void;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Tooltip label={label} openDelay={300}>
      <ActionIcon
        variant="subtle"
        color="gray"
        size="sm"
        ml={2}
        aria-label={label}
        onClick={onClick}
        data-testid={testId}
      >
        {children}
      </ActionIcon>
    </Tooltip>
  );
}

/** "Current" or "previous", with the date of the version and where it comes from. */
function VersionLine({ file, role }: { file: TextEntry; role: 'current' | 'version' }) {
  const { t, i18n } = useTranslation();
  const date = fileDate(file);
  return (
    <Group component="span" gap={6} wrap="nowrap" mt={2}>
      <Badge
        component="span"
        size="xs"
        variant="light"
        color={role === 'current' ? 'teal' : file.proposed ? 'violet' : 'gray'}
        tt="none"
        data-testid="version-badge"
        data-proposed={file.proposed ? 'true' : undefined}
      >
        {role === 'current'
          ? file.pinnedAt
            ? t('files.currentPinned')
            : t('files.current')
          : file.proposed
            ? t('files.proposed')
            : t('files.previous')}
      </Badge>
      {date && (
        <Text
          span
          size="xs"
          c="dimmed"
          title={t(`files.dateSource.${date.source}`)}
          data-testid="version-date"
          data-date={date.date}
        >
          {new Date(date.date).toLocaleDateString(i18n.language, { timeZone: 'UTC' })}
        </Text>
      )}
    </Group>
  );
}
