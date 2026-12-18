// The sites on the map of a client (#56): which are shown and which are closed into one node,
// chosen for every client and remembered in the browser; the panel of a closed site.

import {
  ActionIcon,
  Box,
  Button,
  Checkbox,
  Group,
  Popover,
  Stack,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconArrowsMaximize,
  IconArrowsMinimize,
  IconBuilding,
  IconExternalLink,
} from '@tabler/icons-react';
import { externalSite, type Infrastructure, type Site, type SiteSummary } from '@ncv/core';
import { useTranslation } from 'react-i18next';
import type { MapFocus } from '../state/infra';
import { problemsSummary, SEVERITY_COLOR } from '../views/problems';
import { siteSummaryText } from './elements';

/** The sites hidden and closed, by id. */
export interface SitesChoice {
  hidden: string[];
  closed: string[];
}

export const EMPTY_CHOICE: SitesChoice = { hidden: [], closed: [] };

const KEY = 'ncv.map.sites';

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** The choice kept for a client, or every site shown and open. */
export function savedSites(client: string): SitesChoice {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown;
    const saved = (all as Record<string, unknown> | null)?.[client] as
      Record<string, unknown> | undefined;
    if (saved && typeof saved === 'object') {
      return { hidden: strings(saved.hidden), closed: strings(saved.closed) };
    }
  } catch {
    // No storage, or something else in it: every site shown.
  }
  return EMPTY_CHOICE;
}

export function saveSites(client: string, choice: SitesChoice) {
  try {
    const all = (JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? {}) as Record<string, unknown>;
    if (choice.hidden.length === 0 && choice.closed.length === 0) delete all[client];
    else all[client] = choice;
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // The choice is only kept for this page.
  }
}

/** The nodes something asked for on the map is about: a link, a node, the way of a flow. */
export function focusNodes(infra: Infrastructure, focus: MapFocus | null): string[] {
  if (!focus) return [];
  if (focus.kind === 'path') return focus.devices;
  if (focus.kind === 'node') return [focus.id];
  const link = infra.links.find((l) => l.id === focus.id);
  return link ? [link.a.node, link.b.node] : [];
}

/** The sites of some nodes shown and opened: what was asked for is on the map. */
export function revealSites(
  infra: Infrastructure,
  choice: SitesChoice,
  nodes: readonly string[],
): SitesChoice {
  const sites = new Set<string>();
  for (const n of nodes) {
    const site =
      infra.devices.find((d) => d.key === n)?.site ??
      (() => {
        const e = infra.externals.find((x) => x.id === n);
        return e ? externalSite(e) : undefined;
      })() ??
      (n.startsWith('site:') ? n.slice('site:'.length) : undefined);
    if (site) sites.add(site);
  }
  if (![...sites].some((s) => choice.hidden.includes(s) || choice.closed.includes(s))) {
    return choice;
  }
  return {
    hidden: choice.hidden.filter((s) => !sites.has(s)),
    closed: choice.closed.filter((s) => !sites.has(s)),
  };
}

/** The sites to show and to close, next to the layers of the map. */
export function SitesFilter({
  sites,
  choice,
  onChange,
  onOpenSite,
}: {
  sites: readonly Site[];
  choice: SitesChoice;
  onChange(choice: SitesChoice): void;
  onOpenSite?(siteId: string): void;
}) {
  const { t } = useTranslation();
  const ids = sites.map((s) => s.id);
  const shown = sites.filter((s) => !choice.hidden.includes(s.id)).length;
  const closed = sites.filter(
    (s) => choice.closed.includes(s.id) && !choice.hidden.includes(s.id),
  ).length;
  const toggle = (list: string[], id: string, on: boolean) =>
    on ? [...list.filter((x) => x !== id), id] : list.filter((x) => x !== id);
  return (
    <Popover position="bottom-end" withinPortal shadow="md" width={340}>
      <Popover.Target>
        <Button
          size="xs"
          variant={shown < sites.length || closed > 0 ? 'light' : 'default'}
          leftSection={<IconBuilding size={14} />}
          data-testid="btn-map-sites-filter"
          data-shown={shown}
          data-closed={closed}
        >
          {closed > 0
            ? t('map.sitesFilter.buttonClosed', { shown, total: sites.length, closed })
            : t('map.sitesFilter.button', { shown, total: sites.length })}
        </Button>
      </Popover.Target>
      <Popover.Dropdown data-testid="map-sites-filter">
        <Stack gap="xs">
          <Text size="xs" c="dimmed">
            {t('map.sitesFilter.help')}
          </Text>
          <Group gap={6}>
            <Button
              size="compact-xs"
              variant="light"
              onClick={() => onChange({ ...choice, hidden: [] })}
              data-testid="btn-sites-show-all"
            >
              {t('map.sitesFilter.showAll')}
            </Button>
            <Button
              size="compact-xs"
              variant="light"
              onClick={() => onChange({ ...choice, closed: [...ids] })}
              data-testid="btn-sites-close-all"
            >
              {t('map.sitesFilter.closeAll')}
            </Button>
            <Button
              size="compact-xs"
              variant="light"
              onClick={() => onChange({ ...choice, closed: [] })}
              data-testid="btn-sites-open-all"
            >
              {t('map.sitesFilter.openAll')}
            </Button>
          </Group>
          <Stack gap={4}>
            {sites.map((site) => {
              const name = site.name || t('map.noSite');
              const isShown = !choice.hidden.includes(site.id);
              const isClosed = choice.closed.includes(site.id);
              return (
                <Group
                  key={site.id}
                  gap={6}
                  wrap="nowrap"
                  justify="space-between"
                  data-testid="map-sites-filter-row"
                  data-site={name}
                >
                  <Checkbox
                    size="xs"
                    label={`${name} (${site.devices.length})`}
                    checked={isShown}
                    onChange={(e) =>
                      onChange({
                        ...choice,
                        hidden: toggle(choice.hidden, site.id, !e.currentTarget.checked),
                      })
                    }
                    data-testid="map-site-shown"
                    data-site={name}
                  />
                  <Group gap={2} wrap="nowrap">
                    <Tooltip
                      label={isClosed ? t('map.sitesFilter.open') : t('map.sitesFilter.close')}
                      openDelay={300}
                    >
                      <ActionIcon
                        size="sm"
                        variant={isClosed ? 'light' : 'subtle'}
                        color="gray"
                        disabled={!isShown}
                        aria-label={
                          isClosed ? t('map.sitesFilter.open') : t('map.sitesFilter.close')
                        }
                        aria-pressed={isClosed}
                        onClick={() =>
                          onChange({
                            ...choice,
                            closed: toggle(choice.closed, site.id, !isClosed),
                          })
                        }
                        data-testid="map-site-close"
                        data-site={name}
                        data-closed={isClosed ? 'yes' : 'no'}
                      >
                        {isClosed ? (
                          <IconArrowsMaximize size={14} />
                        ) : (
                          <IconArrowsMinimize size={14} />
                        )}
                      </ActionIcon>
                    </Tooltip>
                    {onOpenSite && (
                      <Tooltip label={t('site.open')} openDelay={300}>
                        <ActionIcon
                          size="sm"
                          variant="subtle"
                          color="gray"
                          aria-label={t('site.open')}
                          onClick={() => onOpenSite(site.id)}
                          data-testid="map-site-page"
                          data-site={name}
                        >
                          <IconExternalLink size={14} />
                        </ActionIcon>
                      </Tooltip>
                    )}
                  </Group>
                </Group>
              );
            })}
          </Stack>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/** A closed site chosen on the map: what it holds, its problems, and how to open it. */
export function SummaryPanel({
  summary,
  infra,
  onSelectDevice,
  onExpand,
  onOpenSite,
}: {
  summary: SiteSummary;
  infra: Infrastructure;
  onSelectDevice(key: string): void;
  onExpand?(): void;
  onOpenSite?(siteId: string): void;
}) {
  const { t } = useTranslation();
  const { site, problems } = summary;
  const devices = infra.devices.filter((d) => d.site === site.id);
  return (
    <Stack gap="sm" data-testid="map-site-panel" data-site={site.name}>
      <Box>
        <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
          {t('map.siteNode.kind')}
        </Text>
        <Title order={4}>{site.name || t('map.noSite')}</Title>
        <Text size="sm" c="dimmed">
          {siteSummaryText(summary, t)}
        </Text>
        {problems.length > 0 && (
          <Text size="sm" fw={600} c={SEVERITY_COLOR[problems[0]!.severity]}>
            {problemsSummary(problems, t)}
          </Text>
        )}
      </Box>
      <Group gap={6}>
        {onExpand && (
          <Button
            size="xs"
            variant="light"
            leftSection={<IconArrowsMaximize size={14} />}
            onClick={onExpand}
            data-testid="btn-site-node-expand"
          >
            {t('map.sitesFilter.open')}
          </Button>
        )}
        {onOpenSite && (
          <Button
            size="xs"
            variant="light"
            leftSection={<IconExternalLink size={14} />}
            onClick={() => onOpenSite(site.id)}
            data-testid="btn-site-node-page"
          >
            {t('site.open')}
          </Button>
        )}
      </Group>
      <Stack gap={2}>
        {devices.map((d) => (
          <UnstyledButton
            key={d.key}
            onClick={() => onSelectDevice(d.key)}
            data-testid="map-site-panel-device"
            data-device={d.hostname}
          >
            <Text size="sm">
              {d.hostname}
              {d.model ? (
                <Text span size="xs" c="dimmed">
                  {' · '}
                  {d.model}
                </Text>
              ) : null}
            </Text>
          </UnstyledButton>
        ))}
      </Stack>
    </Stack>
  );
}
