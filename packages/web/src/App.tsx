import { AppShell, Button, Center, Group, Loader, Modal, Stack, Text } from '@mantine/core';
import { Dropzone } from '@mantine/dropzone';
import { useDisclosure } from '@mantine/hooks';
import { IconUpload } from '@tabler/icons-react';
import {
  correlate,
  DEFAULT_LIMITS,
  EMPTY_DEVICES,
  EMPTY_MIGRATIONS,
  EMPTY_RACKS,
  planOf,
  switchPlanOf,
  withHardware,
  withManagedSwitches,
  withPlan,
  withSwitchPlan,
  type DeviceFile,
  type MapEdits,
  type MigrationFile,
  type ModelHints,
  type RackFile,
} from '@ncv/core';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { ClientSummary } from './archive/api';
import { useArchive } from './archive/useArchive';
import { useDevices } from './archive/useDevices';
import { useLive } from './archive/useLive';
import { useMapEdits } from './archive/useMapEdits';
import { useMigrations } from './archive/useMigrations';
import { useRacks } from './archive/useRacks';
import { AppHeader } from './components/AppHeader';
import { ClientBar, ClientDialogs, type ClientDialog } from './components/ClientBar';
import { EmptyState } from './components/EmptyState';
import { FileList } from './components/FileList';
import { FileView } from './components/FileView';
import { ManagedSwitchView } from './components/ManagedSwitchView';
import { ReadDevices } from './devices/ReadDevices';
import { normalizeDroppedPath } from './format';
import { contentStore } from './state/content';
import { deviceState, linkShows } from './state/devices';
import { AccessDialog } from './session/AccessDialog';
import { EncryptionDialog } from './encryption/EncryptionDialog';
import { BackupDialog } from './shared/BackupDialog';
import { ConflictDialog } from './shared/ConflictDialog';
import { HistoryDialog } from './shared/HistoryDialog';
import { TeamNotices } from './shared/TeamNotices';
import { useSession } from './session/session';
import { effectiveDetection, effectiveFamily } from './state/effective';
import {
  filesReducer,
  initialFilesState,
  type FileEntry,
  type Overrides,
  type TextEntry,
} from './state/files';
import { deviceGroups, fileDate, type DeviceGroup } from './state/groups';
import {
  correlationInputs,
  deviceViewId,
  EMPTY_INFRASTRUCTURE,
  managedViewId,
  MAP_ID,
  parseSiteViewId,
  siteViewId,
  parseManagedViewId,
  RACK_ID,
  SURVEY_ID,
  VPN_ID,
  type MapFocus,
} from './state/infra';
import { EMPTY_EDITS, structuralEdits } from './state/mapEdits';
import { PathVersionsContext, type PathVersions } from './map/pathVersions';
import { AnalyzerClient } from './worker/client';
import { ReportDialog } from './report/ReportDialog';
import { OpenOnPhone } from './survey/OpenOnPhone';
import { showInAddress, surveyInAddress } from './survey/link';
import type { PolicyLinks, WorkerMessage } from './worker/protocol';

let localIssueCounter = 0;

/** The map of the client, with React Flow and dagre: loaded only when it is opened (#15). */
const MapView = lazy(() => import('./map/MapView'));
/** The VPN of the client: its tunnels, ADVPN and the checks (#15, part 2). */
const ClientVpnView = lazy(() => import('./map/ClientVpnView'));
/** The racks of the client (#31). */
const RackView = lazy(() => import('./rack/RackView'));
/** The survey of the sockets in front of the rack, on a phone (#127). */
const SurveyView = lazy(() => import('./survey/SurveyView'));
/** The page of a site: its map, racks, hardware and problems (#56). */
const SiteView = lazy(() => import('./site/SiteView'));

export function App() {
  const { t, i18n } = useTranslation();
  const [state, dispatch] = useReducer(filesReducer, initialFilesState);
  // The files of the Check Point policies and the gateways they go with (#49).
  const [policy, setPolicy] = useState<PolicyLinks>({ links: [], errors: [] });
  const [navOpened, { toggle: toggleNav, close: closeNav }] = useDisclosure(false);
  const client = useRef<AnalyzerClient | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  // The files on the page, for the callbacks of the archive and of the worker.
  const files = useRef<readonly FileEntry[]>([]);
  useEffect(() => {
    files.current = state.files;
  }, [state.files]);

  /** Removes every file from the page; the archive of the client is not touched. */
  const closeFiles = useCallback(() => {
    client.current?.forget(files.current.map((f) => f.id));
    files.current = [];
    contentStore.clear();
    dispatch({ type: 'clear' });
  }, []);

  // The changes made by hand to the map (#15, part 3), as they are now: the archive saves those
  // of the tab with the files of the tab.
  const tabMap = useRef<MapEdits>(EMPTY_EDITS);
  // The racks of the client (#31): like the changes to the map, those of the tab go with its files.
  const tabRacks = useRef<RackFile>(EMPTY_RACKS);
  // The choices of the conversions to FortiGate (#69): like the racks.
  const tabMigrations = useRef<MigrationFile>(EMPTY_MIGRATIONS);
  // The devices read over SSH (#108) belong to a client: without one there is no list.
  const tabDevices = useRef<DeviceFile>(EMPTY_DEVICES);
  const archive = useArchive({
    dispatch,
    analyzer: client,
    files,
    closeFiles,
    tabMap,
    tabRacks,
    tabMigrations,
  });
  const mapEdits = useMapEdits(archive.state.current?.id ?? null, tabMap);
  const racks = useRacks(archive.state.current?.id ?? null, tabRacks);
  const migrations = useMigrations(archive.state.current?.id ?? null, tabMigrations);
  const devices = useDevices(archive.state.current?.id ?? null, tabDevices);
  const { take, save } = archive;
  // Who may only look (#104) tries the views as they like: nothing goes to the client open.
  const { canEdit, team } = useSession();
  const canAdd = canEdit || archive.state.current === null;
  const [reserving, setReserving] = useState<ClientSummary | null>(null);
  // The others on the same client (#106): what they change, who they are, what they did.
  const shared = { map: mapEdits, rack: racks, migration: migrations, device: devices };
  const live = useLive(archive.state.current?.id ?? null, shared);
  const [reading, setReading] = useState<
    'history' | 'backup' | 'encryption' | 'devices' | 'report' | null
  >(null);
  const [dialog, setDialog] = useState<ClientDialog>(null);
  const [confirmDelete, setConfirmDelete] = useState<TextEntry | null>(null);

  /**
   * Every correction can change the structure (syntax family, Small Business dialect) or the
   * model (kind, system, version, model, hostname): the worker rebuilds both.
   */
  const restructure = useCallback((entry: TextEntry, overrides: Overrides) => {
    const effective = effectiveDetection(entry.detection, overrides);
    const family = effectiveFamily(effective);
    const os = effective.os.value;
    const hints: ModelHints = {
      ...(effective.kind.value ? { kind: effective.kind.value } : {}),
      ...(os && !effective.encrypted ? { os } : {}),
      ...(effective.version.value ? { version: effective.version.value } : {}),
      ...(effective.model.value ? { model: effective.model.value } : {}),
      ...(effective.hostname.value ? { hostname: effective.hostname.value } : {}),
      ...(entry.detection.configLines ? { configLines: entry.detection.configLines } : {}),
    };
    client.current?.restructure(entry.id, family, hints, os);
  }, []);

  const handleMessage = useCallback(
    (message: WorkerMessage) => {
      switch (message.type) {
        case 'text': {
          contentStore.set(message.id, {
            text: message.text,
            secrets: message.secrets,
            bytes: new Uint8Array(message.bytes),
            folds: message.structure.folds,
            outline: message.structure.outline,
            model: message.structure.model,
            show: message.structure.show,
            cleanup: message.structure.cleanup,
          });
          // A file of the archive comes back with its corrections.
          const record = take(message.archiveId);
          const entry: TextEntry = {
            type: 'text',
            id: message.id,
            path: message.path,
            name: message.name,
            size: message.size,
            encoding: message.encoding,
            bom: message.bom,
            eol: message.eol,
            ...(message.rendered ? { rendered: message.rendered } : {}),
            lineCount: message.lineCount,
            detection: message.detection,
            // A proposal belongs to the device it was made from (#69), whatever its own name.
            overrides:
              (record?.overrides as Overrides | undefined) ??
              (message.proposedFor ? { hostname: message.proposedFor } : {}),
            family: message.structure.family,
            diagnostics: message.structure.diagnostics,
            structureVersion: 0,
            ...(message.configDate ? { configDate: message.configDate } : {}),
            ...(message.lastModified
              ? { modifiedAt: new Date(message.lastModified).toISOString() }
              : {}),
            ...(record
              ? {
                  archived: {
                    fileId: record.id,
                    addedAt: record.addedAt,
                    ...(record.device ? { device: record.device } : {}),
                  },
                }
              : {}),
            ...(record?.pinnedAt ? { pinnedAt: record.pinnedAt } : {}),
            ...(record?.proposed || message.proposedFor ? { proposed: true as const } : {}),
          };
          files.current = [...files.current, entry];
          dispatch({ type: 'added', entry });
          if (Object.keys(entry.overrides).length > 0) {
            restructure(entry, entry.overrides);
          }
          // Just loaded: saved in the open client.
          if (!record) void save(entry);
          break;
        }
        case 'issue':
          take(message.archiveId);
          dispatch({
            type: 'added',
            entry: {
              type: 'issue',
              id: message.id,
              path: message.path,
              size: message.size,
              code: message.code,
            },
          });
          break;
        case 'structure':
          contentStore.update(message.id, {
            folds: message.structure.folds,
            outline: message.structure.outline,
            model: message.structure.model,
            show: message.structure.show,
            cleanup: message.structure.cleanup,
          });
          dispatch({
            type: 'structure',
            id: message.id,
            family: message.structure.family,
            diagnostics: message.structure.diagnostics,
          });
          break;
        case 'policy':
          setPolicy({ links: message.links, errors: message.errors });
          break;
        case 'done':
          dispatch({ type: 'batch-done', batch: message.batch });
          break;
        case 'error':
          dispatch({
            type: 'added',
            entry: {
              type: 'issue',
              id: `error-${++localIssueCounter}`,
              path: ['—'],
              code: 'worker-error',
              message: message.message,
            },
          });
          if (message.batch !== undefined) dispatch({ type: 'batch-done', batch: message.batch });
          break;
      }
    },
    [restructure, save, take],
  );

  useEffect(() => {
    const instance = new AnalyzerClient(handleMessage);
    client.current = instance;
    return () => {
      instance.dispose();
      client.current = null;
    };
  }, [handleMessage]);

  const addFiles = useCallback(
    async (picked: File[]) => {
      if (picked.length === 0 || !client.current || !canAdd) return;
      const readable: { name: string; buffer: ArrayBuffer; lastModified?: number }[] = [];
      for (const file of picked) {
        const relative =
          (file as File & { path?: string }).path || file.webkitRelativePath || file.name;
        const name = normalizeDroppedPath(relative) || file.name;
        if (file.size > DEFAULT_LIMITS.maxFileBytes) {
          dispatch({
            type: 'added',
            entry: {
              type: 'issue',
              id: `local-${++localIssueCounter}`,
              path: [name],
              size: file.size,
              code: 'too-large',
            },
          });
          continue;
        }
        readable.push({
          name,
          buffer: await file.arrayBuffer(),
          ...(file.lastModified ? { lastModified: file.lastModified } : {}),
        });
      }
      if (readable.length === 0) return;
      const batch = client.current.load(readable);
      dispatch({ type: 'batch-started', batch });
    },
    [canAdd],
  );

  /**
   * A configuration made by the app (#69), read like a loaded file and saved in the open client
   * as a proposal: a version of its device that never becomes the current one by itself.
   */
  const addProposal = useCallback(async (name: string, text: string, hostname: string) => {
    if (!client.current) return false;
    const buffer = new TextEncoder().encode(text).buffer as ArrayBuffer;
    const batch = client.current.load([{ name, buffer, proposedFor: hostname }]);
    dispatch({ type: 'batch-started', batch });
    return true;
  }, []);
  const clientOpenId = archive.state.current?.id ?? null;
  const migrationOf = useCallback(
    (key: string) => ({
      plan: planOf(migrations.migrations, key),
      onChange: (plan: Parameters<typeof withPlan>[2]) =>
        migrations.update((file) => withPlan(file, key, plan)),
      saveState: migrations.state,
      ...(clientOpenId && canEdit ? { onPropose: addProposal } : {}),
    }),
    [migrations, clientOpenId, canEdit, addProposal],
  );

  // A device opened from a rack (#31), on a port when one was clicked.
  const [goToPort, setGoToPort] = useState<{ id: string; port: string } | null>(null);
  // A switch opened from a rack on the cabling of the one that takes its place (#98).
  const [goToCabling, setGoToCabling] = useState<string | null>(null);
  const openPicker = () => fileInput.current?.click();
  const openImport = () => importInput.current?.click();

  const select = (id: string) => {
    dispatch({ type: 'select', id });
    setGoToPort(null);
    setGoToCabling(null);
    closeNav();
  };

  // The survey has an address of its own (#127): the phone opens it from the QR code, and finds it
  // again when the browser loads the page once more.
  const surveyWanted = useRef(surveyInAddress(location.hash));
  const [onPhone, setOnPhone] = useState(false);
  const surveyOpen = state.selectedId === SURVEY_ID;
  useEffect(() => {
    if (clientOpenId && surveyWanted.current) {
      const wanted = surveyWanted.current === clientOpenId;
      surveyWanted.current = null;
      if (wanted) {
        dispatch({ type: 'select', id: SURVEY_ID });
        return;
      }
    }
    if (!surveyWanted.current) showInAddress(surveyOpen ? clientOpenId : null);
  }, [clientOpenId, surveyOpen]);
  const { open: openClient } = archive;
  useEffect(() => {
    const changed = () => {
      const wanted = surveyInAddress(location.hash);
      if (!wanted) return;
      if (wanted === clientOpenId) return dispatch({ type: 'select', id: SURVEY_ID });
      surveyWanted.current = wanted;
      void openClient(wanted);
    };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, [clientOpenId, openClient]);
  const hasPanels = (racks.racks.racks ?? []).some((r) =>
    r.items.some((i) => i.kind === 'patch-panel'),
  );

  // The map opens on a link or a device when a problem elsewhere asks for it.
  const [mapFocus, setMapFocus] = useState<MapFocus | null>(null);
  const openMap = useCallback(
    (focus?: MapFocus) => {
      setMapFocus(focus ?? null);
      dispatch({ type: 'select', id: MAP_ID });
      closeNav();
    },
    [closeNav],
  );

  const removeFromPage = (id: string) => {
    contentStore.delete(id);
    client.current?.forget([id]);
    dispatch({ type: 'remove', id });
  };

  // A file of a client is deleted from its archive: the user confirms first.
  const remove = (id: string) => {
    const entry = state.files.find((f) => f.id === id);
    if (entry?.type === 'text' && entry.archived && archive.state.current) {
      setConfirmDelete(entry);
    } else {
      removeFromPage(id);
    }
  };

  const override = (id: string, overrides: Overrides) => {
    const entry = state.files.find((f) => f.id === id);
    if (!entry || entry.type !== 'text') return;
    dispatch({ type: 'override', id, overrides });
    restructure(entry, overrides);
    archive.saveOverrides(entry, overrides);
  };

  const mapOpen = state.selectedId === MAP_ID;
  const vpnOpen = state.selectedId === VPN_ID;
  const rackOpen = state.selectedId === RACK_ID;
  // The page of a site (#56).
  const siteOpen = parseSiteViewId(state.selectedId);
  // The page of a FortiSwitch managed by a FortiGate (#15, part 4).
  const managedOpen = parseManagedViewId(state.selectedId);
  const managedFortigate = managedOpen
    ? state.files.find((f) => f.id === managedOpen.file)
    : undefined;
  const managedModel =
    managedFortigate?.type === 'text' ? contentStore.get(managedFortigate.id)?.model : undefined;
  const managedSwitch = managedModel?.managedSwitches?.find(
    (s) => s.serial === managedOpen?.serial,
  );
  const selected = state.files.find((f) => f.id === state.selectedId) ?? null;
  const hasFiles = state.files.length > 0 || state.pendingBatches.length > 0;
  const clientOpen = archive.state.current !== null;
  const showNav = hasFiles || clientOpen;
  const unsavedCount = state.files.filter((f) => f.type === 'text' && !f.archived).length;

  // Configurations grouped by device: only the current version of each gets the shows.
  const groups = useMemo(() => deviceGroups(state.files), [state.files]);
  const currentIds = useMemo(() => new Set(groups.map((g) => g.current.id)), [groups]);
  // Files of shows go with the device they describe: its views show the real state.
  const links = useMemo(() => linkShows(state.files, currentIds), [state.files, currentIds]);
  // The files of a Check Point policy go with the current configuration of their gateways:
  // the worker joins them and gives back the models (#49).
  const policyRequest = useMemo(() => {
    const devices = groups.flatMap((g) => {
      const effective = effectiveDetection(g.current.detection, g.current.overrides);
      return effective.os.value === 'gaia' ? [{ id: g.current.id, hostname: g.hostname }] : [];
    });
    const files = state.files.filter(
      (f): f is TextEntry =>
        f.type === 'text' && effectiveDetection(f.detection, f.overrides).kind.value === 'policy',
    );
    const manual = files.flatMap((f) =>
      f.overrides.hostname?.trim() ? [[f.id, f.overrides.hostname.trim()] as [string, string]] : [],
    );
    return JSON.stringify({ devices, manual, files: files.map((f) => f.id) });
  }, [groups, state.files]);
  const policySent = useRef<string | null>(null);
  useEffect(() => {
    const request = JSON.parse(policyRequest) as {
      devices: { id: string; hostname: string }[];
      manual: [string, string][];
      files: string[];
    };
    if (policySent.current === policyRequest) return;
    if (policySent.current === null && request.files.length === 0) return;
    policySent.current = policyRequest;
    client.current?.policy(request.devices, request.manual);
  }, [policyRequest]);
  const policyOf = useMemo(() => {
    const filesOf = new Map(policy.links);
    const deviceOf = new Map<string, string[]>();
    for (const [device, files] of policy.links)
      for (const f of files) deviceOf.set(f, [...(deviceOf.get(f) ?? []), device]);
    return { filesOf, deviceOf, errors: new Map(policy.errors) };
  }, [policy]);
  // The devices of the client put together: sites, links and nodes outside the client (#15),
  // with the changes made by hand. The positions change only the drawing, not the links.
  const structure = JSON.stringify(structuralEdits(mapEdits.edits));
  const inputs = useMemo(() => correlationInputs(groups, links), [groups, links]);
  const infra = useMemo(
    () =>
      inputs.length > 0
        ? correlate(inputs, JSON.parse(structure) as MapEdits)
        : EMPTY_INFRASTRUCTURE,
    [inputs, structure],
  );
  // The FortiSwitches managed by the FortiGates, as the correlation sees them: the switch of
  // the FortiGate with its own configuration and its shows, when they were loaded (#41).
  const managedInputs = useMemo(
    () =>
      new Map(
        withManagedSwitches(inputs)
          .filter((i) => i.managedBy && i.serial)
          .map((i) => [managedViewId(i.file, i.serial!), i]),
      ),
    [inputs],
  );
  const managedInput = state.selectedId ? managedInputs.get(state.selectedId) : undefined;
  const modelOf = useCallback(
    (key: string) => {
      const device = infra.devices.find((d) => d.key === key);
      if (!device) return null;
      // A managed FortiSwitch has the file of its FortiGate, not a model of its own (#15).
      if (device.managedBy) return managedInputs.get(deviceViewId(device))?.model ?? null;
      const model = contentStore.get(device.file)?.model;
      if (!model) return null;
      // Every member of a stack can have its own model, which only its shows say (#83).
      const units = links.showsOf
        .get(device.file)
        ?.flatMap(({ entry }) => contentStore.get(entry.id)?.show?.state.units ?? []);
      return withHardware(model, device.model, units);
    },
    [infra, managedInputs, links],
  );
  // The policy lookup across the sites (#30) needs the real state of every device too.
  const deviceOf = useCallback(
    (key: string) => {
      const device = infra.devices.find((d) => d.key === key);
      const model = device && !device.managedBy ? contentStore.get(device.file)?.model : null;
      return model ? { model, state: deviceState(links.showsOf.get(device!.file)) } : null;
    },
    [infra, links],
  );
  // The lookup across the sites with the proposed versions in place of the current ones (#72):
  // only the lookup, never the map. A proposal has no shows: it has not been applied yet.
  const pathVersions = useMemo<PathVersions | null>(() => {
    const proposals = groups.flatMap((g) => {
      const options = g.versions
        .filter((v) => v.proposed && contentStore.get(v.id)?.model)
        .map((v) => ({ id: v.id, name: v.name }));
      return options.length > 0 ? [{ key: g.key, hostname: g.hostname, options }] : [];
    });
    if (proposals.length === 0) return null;
    const edits = JSON.parse(structure) as MapEdits;
    return {
      proposals,
      build(choice) {
        const chosen = groups.map((g) => {
          const entry = choice[g.key] ? g.versions.find((v) => v.id === choice[g.key]) : undefined;
          return entry ? { ...g, current: entry } : g;
        });
        const inputs = correlationInputs(chosen, links);
        const built = inputs.length > 0 ? correlate(inputs, edits) : EMPTY_INFRASTRUCTURE;
        return {
          infra: built,
          deviceOf: (key: string) => {
            const device = built.devices.find((d) => d.key === key);
            const model = device && !device.managedBy ? contentStore.get(device.file)?.model : null;
            return model ? { model, state: deviceState(links.showsOf.get(device!.file)) } : null;
          },
        };
      },
    };
  }, [groups, links, structure]);
  // The real state of any device, a managed FortiSwitch included: the sockets of the racks (#32).
  const stateOf = useCallback(
    (key: string) => {
      const device = infra.devices.find((d) => d.key === key);
      if (!device) return null;
      if (device.managedBy) return managedInputs.get(deviceViewId(device))?.state ?? null;
      return deviceState(links.showsOf.get(device.file));
    },
    [infra, links, managedInputs],
  );
  // For the report of the client (#135): how old what it says of a device is.
  const dateOf = useCallback(
    (key: string) => {
      const file = infra.devices.find((d) => d.key === key)?.file;
      const entry = state.files.find((f) => f.id === file);
      const date = entry?.type === 'text' ? fileDate(entry)?.date : undefined;
      return date ? new Date(date).toLocaleDateString(i18n.language) : undefined;
    },
    [infra, state.files, i18n.language],
  );
  // For the check of a switch that changed (#100): every file of shows, and the state of a device
  // without those of the switch that took its place.
  // A Meraki has no shows: its state is in the reading of its network (#124).
  const showFiles = useMemo(
    () => [
      ...state.files.flatMap((f) => {
        const show = f.type === 'text' ? contentStore.get(f.id)?.show : undefined;
        if (!show || f.type !== 'text') return [];
        const hostname =
          f.overrides.hostname?.trim() || show.hostname || f.detection.hostname?.value;
        return [{ id: f.id, name: f.name, state: show.state, ...(hostname ? { hostname } : {}) }];
      }),
      ...[...managedInputs].flatMap(([id, { file, hostname, model, state: own }]) => {
        if (model.os !== 'meraki-switch' || !own) return [];
        const entry = state.files.find((f) => f.id === file);
        return [
          {
            id,
            name: `${hostname} (${entry?.type === 'text' ? entry.name : ''})`,
            state: own,
            hostname,
          },
        ];
      }),
    ],
    [state.files, managedInputs],
  );
  const stateWithout = useCallback(
    (key: string, files: ReadonlySet<string>) => {
      const device = infra.devices.find((d) => d.key === key);
      if (!device || device.managedBy) return stateOf(key);
      return deviceState(
        links.showsOf.get(device.file)?.filter(({ entry }) => !files.has(entry.id)),
      );
    },
    [infra, links, stateOf],
  );
  const switchMigrationOf = useCallback(
    (key: string) => ({
      key,
      plan: switchPlanOf(migrations.migrations, key),
      onChange: (plan: Parameters<typeof withSwitchPlan>[2]) =>
        migrations.update((file) => withSwitchPlan(file, key, plan)),
      saveState: migrations.state,
      racks: racks.racks,
      onRacks: racks.update,
      shows: showFiles,
      stateWithout,
      ...(clientOpenId && canEdit ? { onPropose: addProposal } : {}),
    }),
    [
      migrations,
      racks.racks,
      racks.update,
      showFiles,
      stateWithout,
      clientOpenId,
      canEdit,
      addProposal,
    ],
  );
  const { linkedShows, selectedState } = useMemo(() => {
    const shows = state.selectedId ? links.showsOf.get(state.selectedId) : undefined;
    return { linkedShows: shows, selectedState: deviceState(shows) };
  }, [links, state.selectedId]);
  const [goTo, setGoTo] = useState<{
    id: string;
    line: number;
    at?: readonly [number, number];
  } | null>(null);
  // "at": the characters of an element in a long line (a JSON policy, #49).
  const openFile = useCallback((id: string, line?: number, at?: readonly [number, number]) => {
    dispatch({ type: 'select', id });
    setGoTo(line === undefined ? null : { id, line, ...(at ? { at } : {}) });
  }, []);
  const openDevice = useCallback(
    (key: string, port?: string) => {
      const device = infra.devices.find((d) => d.key === key);
      if (!device) return;
      const id = deviceViewId(device);
      dispatch({ type: 'select', id });
      setGoToPort(port ? { id, port } : null);
      setGoToCabling(null);
    },
    [infra],
  );
  const planSwitch = useCallback(
    (key: string) => {
      const device = infra.devices.find((d) => d.key === key);
      if (!device) return;
      const id = deviceViewId(device);
      dispatch({ type: 'select', id });
      setGoToPort(null);
      setGoToCabling(id);
    },
    [infra],
  );
  const fileName = useCallback(
    (id: string) => {
      const f = state.files.find((x) => x.id === id);
      return f?.type === 'text' ? f.name : id;
    },
    [state.files],
  );

  return (
    <PathVersionsContext.Provider value={pathVersions}>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        data-testid="file-input"
        onChange={(event) => {
          const picked = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          void addFiles(picked);
        }}
      />
      <input
        ref={importInput}
        type="file"
        accept=".zip,application/zip"
        hidden
        data-testid="client-import-input"
        onChange={(event) => {
          const zip = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (zip) void archive.importZip(zip);
        }}
      />
      <AppShell
        header={{ height: 56 }}
        navbar={
          showNav ? { width: 320, breakpoint: 'sm', collapsed: { mobile: !navOpened } } : undefined
        }
        padding={0}
      >
        <AppShell.Header>
          <AppHeader
            navOpened={navOpened}
            onToggleNav={toggleNav}
            onAddFiles={openPicker}
            hasFiles={showNav}
            canAdd={canAdd}
            unsavedCount={unsavedCount}
          />
        </AppShell.Header>
        {showNav && (
          <AppShell.Navbar>
            <Stack gap={0} h="100%">
              <ClientBar
                archive={archive}
                unsavedCount={unsavedCount}
                onDialog={setDialog}
                onImport={openImport}
                onAccess={setReserving}
                onRead={setReading}
              />
              <TeamNotices
                live={live}
                documents={shared}
                onReload={() => {
                  live.seen();
                  if (archive.state.current) void archive.open(archive.state.current.id);
                }}
              />
              <FileList
                files={state.files}
                groups={groups}
                infra={infra}
                mapOpen={mapOpen}
                onOpenMap={() => openMap()}
                vpnOpen={vpnOpen}
                onOpenVpn={() => select(VPN_ID)}
                rackOpen={rackOpen}
                onOpenRack={() => select(RACK_ID)}
                {...(clientOpen && hasPanels
                  ? { onOpenSurvey: () => select(SURVEY_ID), surveyOpen }
                  : {})}
                rackCount={(racks.racks.racks ?? []).length}
                siteOpen={siteOpen}
                onOpenSite={(id) => select(siteViewId(id))}
                deviceOf={links.deviceOf}
                selectedId={state.selectedId}
                processing={state.pendingBatches.length > 0}
                clientOpen={clientOpen}
                canRemove={canAdd}
                onSelect={select}
                onRemove={remove}
                onClear={closeFiles}
                onPin={archive.pin}
              />
            </Stack>
          </AppShell.Navbar>
        )}
        <AppShell.Main>
          {mapOpen ? (
            <Suspense
              fallback={
                <Center h={200}>
                  <Loader />
                </Center>
              }
            >
              <MapView
                infra={infra}
                modelOf={modelOf}
                deviceOf={deviceOf}
                onOpenFile={openFile}
                exportName={archive.state.current?.name ?? t('map.exportName')}
                focus={mapFocus}
                edits={mapEdits.edits}
                onEdit={mapEdits.update}
                saveState={mapEdits.state}
                sitesKey={archive.state.current?.id ?? ''}
                onOpenSite={(id) => select(siteViewId(id))}
              />
            </Suspense>
          ) : siteOpen ? (
            <Suspense
              fallback={
                <Center h={200}>
                  <Loader />
                </Center>
              }
            >
              <SiteView
                key={siteOpen}
                infra={infra}
                site={siteOpen}
                modelOf={modelOf}
                deviceOf={deviceOf}
                stateOf={stateOf}
                onOpenFile={openFile}
                exportName={archive.state.current?.name ?? t('map.exportName')}
                edits={mapEdits.edits}
                onEdit={mapEdits.update}
                mapSaveState={mapEdits.state}
                racks={racks.racks}
                onRacksChange={racks.update}
                racksSaveState={racks.state}
                onOpenDevice={openDevice}
                onPlanSwitch={planSwitch}
                onOpenSite={(id) => select(siteViewId(id))}
                onOpenMap={openMap}
              />
            </Suspense>
          ) : vpnOpen ? (
            <Suspense
              fallback={
                <Center h={200}>
                  <Loader />
                </Center>
              }
            >
              <ClientVpnView
                infra={infra}
                modelOf={modelOf}
                deviceOf={deviceOf}
                onOpenFile={openFile}
                onOpenMap={openMap}
                exportName={archive.state.current?.name ?? t('vpnClient.exportName')}
              />
            </Suspense>
          ) : rackOpen ? (
            <Suspense
              fallback={
                <Center h={200}>
                  <Loader />
                </Center>
              }
            >
              <RackView
                infra={infra}
                modelOf={modelOf}
                stateOf={stateOf}
                racks={racks.racks}
                onChange={racks.update}
                saveState={racks.state}
                exportName={archive.state.current?.name ?? t('rack.exportName')}
                onOpenDevice={openDevice}
                onPlanSwitch={planSwitch}
                {...(clientOpenId && canEdit ? { netbox: { client: clientOpenId, devices } } : {})}
                {...(clientOpen && hasPanels
                  ? { onSurvey: () => (team ? setOnPhone(true) : select(SURVEY_ID)) }
                  : {})}
              />
            </Suspense>
          ) : surveyOpen && clientOpenId ? (
            <Suspense
              fallback={
                <Center h={200}>
                  <Loader />
                </Center>
              }
            >
              <SurveyView
                key={clientOpenId}
                client={clientOpenId}
                infra={infra}
                modelOf={modelOf}
                stateOf={stateOf}
                racks={racks.racks}
                onChange={racks.update}
                saveState={racks.state}
                devices={devices}
                canEdit={canEdit}
                onDevices={() => setReading('devices')}
              />
            </Suspense>
          ) : managedSwitch && managedModel && managedInput && managedFortigate?.type === 'text' ? (
            <ManagedSwitchView
              key={state.selectedId}
              fortigate={managedFortigate}
              fortigateName={managedModel.hostname ?? managedFortigate.name}
              fortigateModel={managedModel}
              sw={managedSwitch}
              model={managedInput.model}
              state={managedInput.state ?? null}
              {...(managedInput.own ? { ownFile: managedInput.own.file } : {})}
              infra={infra}
              modelOf={modelOf}
              onOpenFile={openFile}
              onOpenMap={openMap}
              fileName={fileName}
              initialPort={goToPort?.id === state.selectedId ? goToPort.port : null}
              toCabling={goToCabling === state.selectedId}
              migration={switchMigrationOf}
            />
          ) : selected ? (
            <FileView
              key={selected.id}
              entry={selected}
              infra={infra}
              modelOf={modelOf}
              onOpenMap={openMap}
              onOverride={override}
              shows={linkedShows ?? []}
              state={selectedState}
              device={links.deviceOf.get(selected.id) ?? null}
              versions={versionsOf(groups, selected.id)}
              onOpenFile={openFile}
              fileName={fileName}
              goTo={goTo?.id === selected.id ? goTo : null}
              onGoToDone={() => setGoTo(null)}
              goToPort={goToPort?.id === selected.id ? goToPort.port : null}
              toCabling={goToCabling === selected.id}
              migration={migrationOf}
              switchMigration={switchMigrationOf}
              policy={{
                files: policyOf.filesOf.get(selected.id) ?? [],
                devices: policyOf.deviceOf.get(selected.id) ?? [],
                ...(policyOf.errors.has(selected.id)
                  ? { error: policyOf.errors.get(selected.id)! }
                  : {}),
              }}
            />
          ) : (
            !hasFiles && (
              <EmptyState
                onChoose={openPicker}
                archive={archive}
                onDialog={setDialog}
                onImport={openImport}
                onBackup={() => setReading('backup')}
                onEncryption={() => setReading('encryption')}
                onDevices={() => setReading('devices')}
              />
            )
          )}
        </AppShell.Main>
      </AppShell>
      {clientOpenId && canEdit && (
        <ReadDevices
          key={clientOpenId}
          client={clientOpenId}
          document={devices}
          groups={groups}
          files={state.files}
          opened={reading === 'devices'}
          onClose={() => setReading(null)}
          onRead={archive.bring}
        />
      )}
      {clientOpenId && team && (
        <OpenOnPhone
          client={clientOpenId}
          opened={onPhone}
          onClose={() => setOnPhone(false)}
          onOpenHere={() => {
            setOnPhone(false);
            select(SURVEY_ID);
          }}
        />
      )}
      <ConflictDialog documents={shared} />
      <HistoryDialog
        client={reading === 'history' ? archive.state.current : null}
        onClose={() => setReading(null)}
      />
      <ReportDialog
        opened={reading === 'report'}
        onClose={() => setReading(null)}
        client={archive.state.current?.name ?? ''}
        infra={infra}
        edits={mapEdits.edits}
        racks={racks.racks}
        modelOf={modelOf}
        stateOf={stateOf}
        dateOf={dateOf}
      />
      <BackupDialog
        opened={reading === 'backup'}
        onClose={() => setReading(null)}
        onRestored={() => void archive.refresh()}
      />
      <EncryptionDialog opened={reading === 'encryption'} onClose={() => setReading(null)} />
      <AccessDialog
        client={reserving}
        onClose={() => setReserving(null)}
        onSaved={() => void archive.refresh()}
      />
      <ClientDialogs
        archive={archive}
        dialog={dialog}
        unsavedCount={unsavedCount}
        onClose={() => setDialog(null)}
      />
      <Modal
        opened={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        title={t('files.deleteTitle')}
      >
        <Stack>
          <Text size="sm">
            {t('files.deleteText', {
              name: confirmDelete?.name ?? '',
              client: archive.state.current?.name ?? '',
            })}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirmDelete(null)}>
              {t('detection.cancel')}
            </Button>
            <Button
              color="red"
              data-testid="btn-file-delete-confirm"
              onClick={() => {
                const entry = confirmDelete;
                setConfirmDelete(null);
                if (!entry) return;
                void archive.removeFile(entry).then((ok) => {
                  if (ok) removeFromPage(entry.id);
                });
              }}
            >
              {t('files.deleteConfirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>
      <Dropzone.FullScreen
        active={canAdd}
        multiple
        onDrop={(dropped) => void addFiles(dropped)}
        data-testid="dropzone"
      >
        <Center h="100%">
          <Stack align="center" gap="xs">
            <IconUpload size={48} />
            <Text size="xl" fw={600}>
              {archive.state.current
                ? t('drop.overlayClient', { name: archive.state.current.name })
                : t('drop.overlay')}
            </Text>
          </Stack>
        </Center>
      </Dropzone.FullScreen>
    </PathVersionsContext.Provider>
  );
}

/** Every configuration of the device of a file, the current one first (#29). */
function versionsOf(groups: readonly DeviceGroup[], id: string): TextEntry[] {
  const group = groups.find((g) => g.current.id === id || g.versions.some((v) => v.id === id));
  return group ? [group.current, ...group.versions] : [];
}
