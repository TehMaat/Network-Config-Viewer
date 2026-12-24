// The others on the client open (#106), under its name: who is there, and what they have just
// changed.

import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { IconUsers } from '@tabler/icons-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { DocumentKind } from '../archive/api';
import type { Live, SharedDocuments } from '../archive/useLive';
import { listed } from './names';

const SHOWN_FOR = 15_000;

export function TeamNotices({
  live,
  documents,
  onReload,
}: {
  live: Live;
  documents: SharedDocuments;
  onReload(): void;
}) {
  const { t, i18n } = useTranslation();
  const kinds = (Object.keys(documents) as DocumentKind[]).filter((k) => documents[k].news);
  if (live.others.length === 0 && !live.files && kinds.length === 0) return null;
  return (
    <Stack gap={6} px="sm" py="xs">
      {live.others.length > 0 && (
        <Group gap={6} wrap="nowrap" data-testid="others">
          <IconUsers size={14} color="var(--mantine-color-dimmed)" aria-hidden />
          <Text size="xs" c="dimmed">
            {t('shared.others', {
              count: live.others.length,
              names: listed(live.others, i18n.language),
            })}
          </Text>
        </Group>
      )}
      {live.files && (
        <Alert color="blue" variant="light" p="xs" data-testid="files-changed">
          <Group gap="xs" justify="space-between" wrap="nowrap">
            <Text size="xs">{t('shared.files', { by: live.files })}</Text>
            <Button size="compact-xs" onClick={onReload} data-testid="btn-files-reload">
              {t('shared.reload')}
            </Button>
          </Group>
        </Alert>
      )}
      {kinds.map((kind) => (
        <News
          key={kind}
          text={t(`shared.news.${kind}`, {
            by: documents[kind].news?.by ?? t('shared.someone'),
          })}
          kind={kind}
          onClose={documents[kind].dismissNews}
        />
      ))}
    </Stack>
  );
}

/** Goes away by itself: there is nothing to do about it. */
function News({ text, kind, onClose }: { text: string; kind: DocumentKind; onClose(): void }) {
  const { t } = useTranslation();
  useEffect(() => {
    const timer = setTimeout(onClose, SHOWN_FOR);
    return () => clearTimeout(timer);
  }, [text, onClose]);
  return (
    <Alert
      color="teal"
      variant="light"
      p="xs"
      withCloseButton
      closeButtonLabel={t('clients.dismiss')}
      onClose={onClose}
      role="status"
      data-testid="news"
      data-kind={kind}
    >
      <Text size="xs">{text}</Text>
    </Alert>
  );
}
