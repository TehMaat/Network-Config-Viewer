// The page of a site of the client (#56): its map, its racks, its hardware and its problems.
// Loaded only when it is opened, with the map and the racks it shows.

import { Badge, Box, Button, Group, ScrollArea, Stack, Tabs, Text, Title } from '@mantine/core';
import { IconTopologyStar3 } from '@tabler/icons-react';
import {
  siteProblems,
  type DeviceState,
  type Infrastructure,
  type MapEdits,
  type PathDeviceOf,
  type RackFile,
} from '@ncv/core';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MapSaveState } from '../archive/useMapEdits';
import type { SaveState } from '../archive/useSavedDocument';
import type { EditMap } from '../map/editing';
import type { ModelOf } from '../map/details';
import MapView, { ProblemsTable } from '../map/MapView';
import RackView from '../rack/RackView';
import { NO_SITE } from '../rack/Sockets';
import type { MapFocus } from '../state/infra';
import { DeviceViewContext, type DeviceViewApi } from '../views/source';
import { problemsSummary, SEVERITY_COLOR } from '../views/problems';
import { Hardware } from './Hardware';

export type SiteTab = 'map' | 'rack' | 'hardware' | 'problems';
const TABS: readonly SiteTab[] = ['map', 'rack', 'hardware', 'problems'];

/** The tab looked at last: the next site opens on it while the page is open. */
let lastTab: SiteTab = 'map';

export interface SiteViewProps {
  infra: Infrastructure;
  /** Id of the site. */
  site: string;
  modelOf: ModelOf;
  deviceOf: PathDeviceOf;
  stateOf(key: string): DeviceState | null;
  onOpenFile(id: string, line?: number, at?: readonly [number, number]): void;
  /** Base of the names of the exported files: the name of the client. */
  exportName: string;
  edits: MapEdits;
  onEdit: EditMap;
  mapSaveState: MapSaveState;
  racks: RackFile;
  onRacksChange(change: (file: RackFile) => RackFile): void;
  racksSaveState: SaveState;
  onOpenDevice(key: string, port?: string): void;
  /** The cabling of the switch that takes the place of one (#98). */
  onPlanSwitch(key: string): void;
  onOpenSite(site: string): void;
  onOpenMap(focus?: MapFocus): void;
}

export default function SiteView({
  infra,
  site: siteId,
  modelOf,
  deviceOf,
  stateOf,
  onOpenFile,
  exportName,
  edits,
  onEdit,
  mapSaveState,
  racks,
  onRacksChange,
  racksSaveState,
  onOpenDevice,
  onPlanSwitch,
  onOpenSite,
  onOpenMap,
}: SiteViewProps) {
  const { t } = useTranslation();
  const site = infra.sites.find((s) => s.id === siteId);
  const [tab, setTabState] = useState<SiteTab>(lastTab);
  const setTab = (next: SiteTab) => {
    lastTab = next;
    setTabState(next);
  };
  /** A problem chosen in its tab opens the map on it. */
  const [focus, setFocus] = useState<MapFocus | null>(null);
  const name = site?.name || t('map.noSite');
  const rackSite = site?.name || NO_SITE;
  const problems = useMemo(() => siteProblems(infra, siteId), [infra, siteId]);
  const rackCount = (racks.racks ?? []).filter((r) => r.site === rackSite).length;
  const fileName = `${exportName}-${name}`;
  const api = useMemo<DeviceViewApi>(
    () => ({
      showSource: () => undefined,
      state: null,
      openFile: onOpenFile,
      fileName: (id) => id,
      exportName: fileName,
      peers: [],
      infra,
      gatewaysOf: () => [],
      modelOf,
      openMap: (f: MapFocus) => onOpenMap(f),
    }),
    [onOpenFile, fileName, infra, onOpenMap, modelOf],
  );

  if (!site) {
    return (
      <Stack p="md" data-testid="site-view-missing">
        <Text c="dimmed">{t('site.missing')}</Text>
        <Group>
          <Button variant="light" onClick={() => onOpenMap()}>
            {t('site.toMap')}
          </Button>
        </Group>
      </Stack>
    );
  }

  return (
    <DeviceViewContext.Provider value={api}>
      <ScrollArea h="calc(100dvh - var(--app-shell-header-height, 56px))" type="auto">
        <Stack p="md" gap="sm" data-testid="site-view" data-site={name}>
          <Group justify="space-between" align="flex-end" gap="xs">
            <Box>
              <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
                {t('site.kind')}
              </Text>
              <Title order={3} data-testid="site-title">
                {name}
              </Title>
              <Text size="sm" c="dimmed" data-testid="site-summary">
                {t('site.summary', {
                  devices: t('map.devices', { count: site.devices.length }),
                  racks: t('rack.racks', { count: rackCount }),
                })}
              </Text>
              {problems.length > 0 && (
                <Text size="sm" fw={600} c={SEVERITY_COLOR[problems[0]!.severity]}>
                  {problemsSummary(problems, t)}
                </Text>
              )}
            </Box>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconTopologyStar3 size={14} />}
              onClick={() => onOpenMap()}
              data-testid="btn-site-client-map"
            >
              {t('site.toMap')}
            </Button>
          </Group>
          <Tabs value={tab} onChange={(v) => v && setTab(v as SiteTab)} keepMounted={false}>
            <Tabs.List mb="sm">
              {TABS.map((value) => (
                <Tabs.Tab
                  key={value}
                  value={value}
                  data-testid="site-tab"
                  data-tab={value}
                  rightSection={
                    value === 'problems' && problems.length > 0 ? (
                      <Badge size="xs" color={SEVERITY_COLOR[problems[0]!.severity]}>
                        {problems.length}
                      </Badge>
                    ) : value === 'rack' && rackCount > 0 ? (
                      <Badge size="xs" variant="light" color="gray">
                        {rackCount}
                      </Badge>
                    ) : null
                  }
                >
                  {t(`site.tab.${value}`)}
                </Tabs.Tab>
              ))}
            </Tabs.List>
            <Tabs.Panel value="map">
              <MapView
                key={focus ? JSON.stringify(focus) : siteId}
                infra={infra}
                modelOf={modelOf}
                deviceOf={deviceOf}
                onOpenFile={onOpenFile}
                exportName={exportName}
                focus={focus}
                edits={edits}
                onEdit={onEdit}
                saveState={mapSaveState}
                site={siteId}
                embedded
                onOpenSite={onOpenSite}
              />
            </Tabs.Panel>
            <Tabs.Panel value="rack">
              <RackView
                infra={infra}
                modelOf={modelOf}
                stateOf={stateOf}
                racks={racks}
                onChange={onRacksChange}
                saveState={racksSaveState}
                exportName={exportName}
                onOpenDevice={onOpenDevice}
                onPlanSwitch={onPlanSwitch}
                site={rackSite}
                embedded
              />
            </Tabs.Panel>
            <Tabs.Panel value="hardware">
              <Hardware
                infra={infra}
                site={site}
                modelOf={modelOf}
                edits={edits}
                onEdit={onEdit}
                racks={racks}
                onRacksChange={onRacksChange}
                onOpenDevice={onOpenDevice}
                onOpenRack={() => setTab('rack')}
              />
            </Tabs.Panel>
            <Tabs.Panel value="problems">
              <Box data-testid="site-problems">
                <ProblemsTable
                  infra={{ ...infra, problems }}
                  modelOf={modelOf}
                  selected={null}
                  onSelect={(p) => {
                    setFocus(
                      p.link && infra.links.some((l) => l.id === p.link)
                        ? { kind: 'link', id: p.link }
                        : { kind: 'node', id: p.devices[0]! },
                    );
                    setTab('map');
                  }}
                />
              </Box>
            </Tabs.Panel>
          </Tabs>
        </Stack>
      </ScrollArea>
    </DeviceViewContext.Provider>
  );
}
