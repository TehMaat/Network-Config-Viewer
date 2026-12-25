// Two versions of the same device side by side (#29): what changed in the meaning (elements
// of the model added, removed, changed) and in the text (the lines of the two files).
// The files are only read: what is copied or downloaded stays identical to the originals.

import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Group,
  Paper,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  Tooltip,
} from '@mantine/core';
import { IconChevronDown, IconChevronUp } from '@tabler/icons-react';
import {
  compareModels,
  diffHunks,
  diffLines,
  splitLines,
  type ChangeKind,
  type DeviceModel,
  type DiffLine,
  type ModelChange,
  type SecretRange,
  type Src,
} from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import type { TFunction } from 'i18next';
import { Fragment, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SecretsSwitch, SecretText } from '../components/Secrets';
import { contentStore } from '../state/content';
import type { TextEntry } from '../state/files';
import { fileDate } from '../state/groups';
import { DataTable } from './DataTable';
import { openSource, useDeviceView } from './source';

const KIND_COLOR: Record<ChangeKind, string> = { added: 'teal', removed: 'red', changed: 'orange' };

/** A version as the list of versions shows it: file name and date. */
function versionLabel(entry: TextEntry, current: boolean, t: TFunction, language: string) {
  const date = fileDate(entry);
  const when = date ? new Date(date.date).toLocaleDateString(language) : t('compare.noDate');
  return `${entry.name} · ${when} · ${current ? t('compare.current') : t('compare.previous')}`;
}

const dateOf = (e: TextEntry) => fileDate(e)?.date ?? '';

function fieldText(change: ModelChange, t: TFunction): string {
  return change.fields
    .map((f) => {
      const name = f.field === 'position' ? t('compare.position') : f.field;
      return `${name}: ${f.before || '—'} → ${f.after || '—'}`;
    })
    .join(' · ');
}

export function CompareView({
  entry,
  model,
  versions,
}: {
  entry: TextEntry;
  model: DeviceModel;
  /** Every configuration of the device, the current one first. */
  versions: TextEntry[];
}) {
  const { t, i18n } = useTranslation();
  const others = versions.filter((v) => v.id !== entry.id);
  const isCurrent = versions[0]?.id === entry.id;
  // The current one is compared with the most recent previous one; an old one with the current.
  const [otherId, setOtherId] = useState<string>(
    (isCurrent ? others[0]?.id : versions[0]?.id) ?? '',
  );
  const [mode, setMode] = useState<'meaning' | 'text'>('meaning');
  const other = others.find((v) => v.id === otherId) ?? others[0];
  const otherModel = other ? (contentStore.get(other.id)?.model ?? null) : null;

  // The older on the left (a), the newer on the right (b).
  const [a, b] = !other || dateOf(other) > dateOf(entry) ? [entry, other ?? entry] : [other, entry];
  const modelA = a.id === entry.id ? model : otherModel;
  const modelB = b.id === entry.id ? model : otherModel;

  if (!other) return null;
  const label = (e: TextEntry) => versionLabel(e, e.id === versions[0]?.id, t, i18n.language);

  return (
    <Stack gap="md" p="md" data-testid="view-compare">
      <Group gap="md" align="flex-end" wrap="wrap">
        <Select
          w={460}
          size="xs"
          label={t('compare.with')}
          data={others.map((v) => ({ value: v.id, label: label(v) }))}
          value={other.id}
          onChange={(v) => v && setOtherId(v)}
          allowDeselect={false}
          data-testid="compare-with"
        />
        <SegmentedControl
          size="xs"
          value={mode}
          onChange={(v) => setMode(v as 'meaning' | 'text')}
          data={[
            { value: 'meaning', label: t('compare.modeMeaning') },
            { value: 'text', label: t('compare.modeText') },
          ]}
          data-testid="compare-mode"
        />
      </Group>
      <Box>
        <Text size="sm" data-testid="compare-from">
          <Text span c="dimmed">
            {t('compare.from')}{' '}
          </Text>
          {label(a)}
        </Text>
        <Text size="sm" data-testid="compare-to">
          <Text span c="dimmed">
            {t('compare.to')}{' '}
          </Text>
          {label(b)}
        </Text>
        <Text size="xs" c="dimmed" mt={4}>
          {t('compare.help')}
        </Text>
      </Box>
      {mode === 'meaning' ? (
        modelA && modelB ? (
          <MeaningDiff a={a} b={b} modelA={modelA} modelB={modelB} self={entry} />
        ) : null
      ) : (
        <TextDiffView a={a} b={b} />
      )}
    </Stack>
  );
}

/** Opens a version at some lines: the shown file in its config, the other one as a file. */
function useOpen(self: TextEntry) {
  const { showSource, openFile } = useDeviceView();
  return (file: TextEntry, src: Src | undefined) => {
    if (!src) return;
    if (file.id === self.id) showSource(src);
    else openSource(openFile, file.id, src);
  };
}

function MeaningDiff({
  a,
  b,
  modelA,
  modelB,
  self,
}: {
  a: TextEntry;
  b: TextEntry;
  modelA: DeviceModel;
  modelB: DeviceModel;
  self: TextEntry;
}) {
  const { t } = useTranslation();
  const open = useOpen(self);
  const result = useMemo(() => compareModels(modelA, modelB), [modelA, modelB]);
  const rows = useMemo(
    () => result.changes.map((c, i) => ({ id: String(i), change: c })),
    [result],
  );
  const [selected, setSelected] = useState<string | null>(null);
  const multi = modelA.contexts.length > 1 || modelB.contexts.length > 1;
  type Row = (typeof rows)[number];
  const columns = useMemo<ColumnDef<Row, unknown>[]>(
    () => [
      {
        id: 'kind',
        header: t('compare.col.kind'),
        accessorFn: (r) => t(`compare.kind.${r.change.kind}`),
        cell: (c) => (
          <Badge
            size="sm"
            variant="light"
            color={KIND_COLOR[c.row.original.change.kind]}
            tt="none"
            data-kind={c.row.original.change.kind}
          >
            {c.getValue<string>()}
          </Badge>
        ),
      },
      ...(multi
        ? [
            {
              id: 'context',
              header: t('compare.col.context'),
              accessorFn: (r: Row) => r.change.context ?? '',
            } as ColumnDef<Row, unknown>,
          ]
        : []),
      {
        id: 'section',
        header: t('compare.col.section'),
        accessorFn: (r) => t(`compare.section.${r.change.section}`),
      },
      {
        id: 'key',
        header: t('compare.col.key'),
        accessorFn: (r) => r.change.key,
        cell: (c) => (
          <Text span size="sm" ff="monospace">
            {c.getValue<string>()}
          </Text>
        ),
      },
      {
        id: 'fields',
        header: t('compare.col.fields'),
        accessorFn: (r) => fieldText(r.change, t),
        cell: (c) => (
          <Text span size="xs" c="dimmed" truncate maw={520} title={c.getValue<string>()}>
            {c.getValue<string>()}
          </Text>
        ),
      },
    ],
    [t, multi],
  );
  const current = rows.find((r) => r.id === selected)?.change ?? null;
  return (
    <Stack gap="sm" data-testid="compare-meaning">
      <Text size="sm" fw={600} data-testid="compare-summary">
        {t('compare.summary', {
          added: result.added,
          removed: result.removed,
          changed: result.changed,
        })}
      </Text>
      <Text size="xs" c="dimmed">
        {t('compare.renamed')}
      </Text>
      <DataTable
        name="compare"
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        selectedId={selected}
        onRowClick={(r) => setSelected(r.id)}
        height={380}
        empty={t('compare.none')}
      />
      {current && (
        <Paper withBorder p="sm" data-testid="compare-detail">
          <Group justify="space-between" mb="xs" wrap="wrap">
            <Group gap="xs">
              <Badge color={KIND_COLOR[current.kind]} variant="light" tt="none">
                {t(`compare.kind.${current.kind}`)}
              </Badge>
              <Text fw={600} size="sm">
                {t(`compare.section.${current.section}`)}{' '}
                <Text span ff="monospace">
                  {current.key}
                </Text>
              </Text>
            </Group>
            <Group gap="xs">
              {current.srcA && (
                <Text
                  size="xs"
                  c="blue"
                  className="ncv-link-button"
                  component="button"
                  type="button"
                  onClick={() => open(a, current.srcA)}
                  data-testid="compare-open-a"
                >
                  {t('compare.openA')}
                </Text>
              )}
              {current.srcB && (
                <Text
                  size="xs"
                  c="blue"
                  className="ncv-link-button"
                  component="button"
                  type="button"
                  onClick={() => open(b, current.srcB)}
                  data-testid="compare-open-b"
                >
                  {t('compare.openB')}
                </Text>
              )}
            </Group>
          </Group>
          {current.fields.length > 0 && (
            <Table fz="sm" verticalSpacing={3} striped>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t('compare.col.field')}</Table.Th>
                  <Table.Th>{t('compare.col.before')}</Table.Th>
                  <Table.Th>{t('compare.col.after')}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {current.fields.map((f) => (
                  <Table.Tr key={f.field} data-testid="compare-field" data-field={f.field}>
                    <Table.Td ff="monospace">
                      {f.field === 'position' ? t('compare.position') : f.field}
                    </Table.Td>
                    <Table.Td c="red.7" style={{ overflowWrap: 'anywhere' }}>
                      {f.before || '—'}
                    </Table.Td>
                    <Table.Td c="teal.7" style={{ overflowWrap: 'anywhere' }}>
                      {f.after || '—'}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Paper>
      )}
    </Stack>
  );
}

/** One row of the side by side view: a line on the left, on the right, or both. */
interface SideRow {
  left?: { line: number; kind: 'same' | 'removed' };
  right?: { line: number; kind: 'same' | 'added' };
}

/** The lines of a hunk side by side: removed lines facing the added ones that replace them. */
function sideRows(lines: readonly DiffLine[]): SideRow[] {
  const out: SideRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i]!;
    if (l.kind === 'same') {
      out.push({ left: { line: l.a!, kind: 'same' }, right: { line: l.b!, kind: 'same' } });
      i++;
      continue;
    }
    const removed: number[] = [];
    const added: number[] = [];
    while (i < lines.length && lines[i]!.kind !== 'same') {
      if (lines[i]!.kind === 'removed') removed.push(lines[i]!.a!);
      else added.push(lines[i]!.b!);
      i++;
    }
    for (let k = 0; k < Math.max(removed.length, added.length); k++) {
      out.push({
        ...(removed[k] !== undefined
          ? { left: { line: removed[k]!, kind: 'removed' as const } }
          : {}),
        ...(added[k] !== undefined ? { right: { line: added[k]!, kind: 'added' as const } } : {}),
      });
    }
  }
  return out;
}

const CELL_BG = {
  same: undefined,
  removed: 'var(--mantine-color-red-light)',
  added: 'var(--mantine-color-teal-light)',
} as const;

function secretsByLine(secrets: readonly SecretRange[]): Map<number, SecretRange[]> {
  const out = new Map<number, SecretRange[]>();
  for (const s of secrets) out.set(s.line, [...(out.get(s.line) ?? []), s]);
  return out;
}
const secretsOf = (entry: TextEntry) => contentStore.get(entry.id)?.secrets ?? [];

function TextDiffView({ a, b }: { a: TextEntry; b: TextEntry }) {
  const { t } = useTranslation();
  const linesA = useMemo(() => splitLines(contentStore.get(a.id)?.text ?? ''), [a]);
  const linesB = useMemo(() => splitLines(contentStore.get(b.id)?.text ?? ''), [b]);
  const diff = useMemo(() => diffLines(linesA, linesB), [linesA, linesB]);
  const hunks = useMemo(() => diffHunks(diff, 3), [diff]);
  const secretsA = useMemo(() => secretsByLine(secretsOf(a)), [a]);
  const secretsB = useMemo(() => secretsByLine(secretsOf(b)), [b]);
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const [index, setIndex] = useState(0);
  const go = (i: number) => {
    const next = Math.max(0, Math.min(hunks.length - 1, i));
    setIndex(next);
    refs.current[next]?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  if (hunks.length === 0) {
    return (
      <Text size="sm" data-testid="compare-text-same">
        {t('compare.textSame')}
      </Text>
    );
  }
  const cell = (
    lines: string[],
    secrets: Map<number, SecretRange[]>,
    c: SideRow['left'] | SideRow['right'],
  ) => {
    const text = c ? lines[c.line - 1]! : '';
    return (
      <>
        <td className="ncv-diff-num">{c?.line ?? ''}</td>
        <td
          className="ncv-diff-text"
          style={{ background: c ? CELL_BG[c.kind] : undefined }}
          data-kind={c?.kind}
        >
          <SecretText text={text} secrets={c && secrets.get(c.line)} />
        </td>
      </>
    );
  };
  return (
    <Stack gap="sm" data-testid="compare-text">
      <Group gap="sm">
        <Text size="sm" fw={600} data-testid="compare-text-summary">
          {t('compare.textSummary', { added: diff.added, removed: diff.removed })}
        </Text>
        <Tooltip label={t('compare.previousChange')}>
          <ActionIcon
            variant="default"
            size="sm"
            aria-label={t('compare.previousChange')}
            onClick={() => go(index - 1)}
            data-testid="compare-prev"
          >
            <IconChevronUp size={14} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label={t('compare.nextChange')}>
          <ActionIcon
            variant="default"
            size="sm"
            aria-label={t('compare.nextChange')}
            onClick={() => go(index + 1)}
            data-testid="compare-next"
          >
            <IconChevronDown size={14} />
          </ActionIcon>
        </Tooltip>
        <Text size="xs" c="dimmed" data-testid="compare-counter">
          {t('compare.counter', { current: index + 1, total: hunks.length })}
        </Text>
        <SecretsSwitch count={secretsOf(a).length + secretsOf(b).length} />
      </Group>
      {diff.truncated && (
        <Alert color="orange" variant="light" p="xs">
          <Text size="xs">{t('compare.truncated')}</Text>
        </Alert>
      )}
      <ScrollArea.Autosize mah={560} type="auto">
        <table className="ncv-diff">
          <tbody>
            {hunks.map((h, i) => {
              const first = diff.lines[h.from]!;
              const gap = i === 0 ? h.from : h.from - hunks[i - 1]!.to;
              return (
                <Fragment key={i}>
                  {gap > 0 && (
                    <tr className="ncv-diff-gap">
                      <td colSpan={4}>{t('compare.same', { count: gap })}</td>
                    </tr>
                  )}
                  <tr className="ncv-diff-hunk">
                    <td colSpan={4}>
                      <div
                        ref={(el) => {
                          refs.current[i] = el;
                        }}
                        data-testid="compare-hunk"
                      >
                        {t('compare.hunk', { a: first.a ?? '—', b: first.b ?? '—' })}
                      </div>
                    </td>
                  </tr>
                  {sideRows(diff.lines.slice(h.from, h.to)).map((r, k) => (
                    <tr key={k} data-testid="compare-row">
                      {cell(linesA, secretsA, r.left)}
                      {cell(linesB, secretsB, r.right)}
                    </tr>
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </ScrollArea.Autosize>
    </Stack>
  );
}
