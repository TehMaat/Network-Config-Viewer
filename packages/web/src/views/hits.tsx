// The hit counters of a rule, from the shows of the device (#44): beside the configuration,
// never instead of it, each with the line of the show it comes from.

import { Group, Stack, Text, Tooltip } from '@mantine/core';
import type { PolicyHits } from '@ncv/core';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '../format';
import { ShowSourceButton } from './source';

/** The hits of a rule in a cell: the number, the last hit on hover. */
export function HitsCell({ count, last }: { count: number | undefined; last?: string }) {
  const { t, i18n } = useTranslation();
  if (count === undefined)
    return (
      <Text span size="xs" c="dimmed" title={t('hits.notRead')}>
        —
      </Text>
    );
  const text = new Intl.NumberFormat(i18n.language).format(count);
  return (
    <Text
      span
      size="sm"
      ff="monospace"
      c={count === 0 ? 'orange' : undefined}
      title={last ? t('hits.lastTitle', { last }) : undefined}
      data-hits={count}
    >
      {text}
    </Text>
  );
}

/** The counters of a FortiOS policy in its detail. */
export function PolicyHitsDetail({ hits }: { hits: PolicyHits }) {
  const { t, i18n } = useTranslation();
  const number = (n: number) => new Intl.NumberFormat(i18n.language).format(n);
  const date = (d: string | undefined) => d ?? (hits.clockUnset ? t('hits.unknown') : '—');
  return (
    <Stack gap={2} data-testid="policy-hits">
      <Group gap="xs" wrap="nowrap">
        <Text size="sm">
          {hits.hits > 0 ? `${number(hits.hits)} ${t('hits.count').toLowerCase()}` : t('hits.none')}
        </Text>
        <ShowSourceButton item={hits} />
      </Group>
      {hits.hits > 0 && (
        <>
          <Text size="xs" c="dimmed">
            {t('hits.firstHit')}: {date(hits.firstHit)} · {t('hits.lastHit')}: {date(hits.lastHit)}
          </Text>
          <Text size="xs" c="dimmed">
            {t('hits.traffic')}:{' '}
            {t('hits.trafficValue', {
              packets: number(hits.packets),
              bytes: formatBytes(hits.bytes, i18n.language),
            })}
          </Text>
        </>
      )}
      {hits.daily && hits.daily.some((d) => d > 0) && (
        <Tooltip label={t('hits.dailyHelp')}>
          <Text size="xs" c="dimmed" ff="monospace">
            {t('hits.daily')}: {hits.daily.map(number).join(' · ')}
          </Text>
        </Tooltip>
      )}
    </Stack>
  );
}
