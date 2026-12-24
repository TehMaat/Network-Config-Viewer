// Two people have changed the same things of a document (#106): who is here chooses which of the
// two versions stays. Everything else, of both, is already together.

import { Button, Group, List, Modal, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import type { DocumentKind } from '../archive/api';
import type { SharedDocuments } from '../archive/useLive';

const MAX_SHOWN = 12;

export function ConflictDialog({ documents }: { documents: SharedDocuments }) {
  const { t } = useTranslation();
  // One at a time: the next one opens when this one is settled.
  const kind = (Object.keys(documents) as DocumentKind[]).find((k) => documents[k].conflict);
  const conflict = kind && documents[kind].conflict;
  return (
    <Modal
      opened={Boolean(conflict)}
      onClose={() => undefined}
      withCloseButton={false}
      closeOnEscape={false}
      closeOnClickOutside={false}
      title={kind && t(`shared.conflict.title.${kind}`)}
    >
      {kind && conflict && (
        <Stack data-testid="conflict" data-kind={kind}>
          <Text size="sm">
            {conflict.by
              ? t('shared.conflict.text', { by: conflict.by })
              : t('shared.conflict.textTab')}
          </Text>
          <List size="sm">
            {conflict.items.slice(0, MAX_SHOWN).map((item) => (
              <List.Item key={`${item.section} ${item.name}`} data-testid="conflict-item">
                <Text span size="sm" fw={600}>
                  {item.name}
                </Text>{' '}
                <Text span size="sm" c="dimmed">
                  ({t(`shared.section.${item.section}`)})
                </Text>
              </List.Item>
            ))}
            {conflict.items.length > MAX_SHOWN && (
              <List.Item>{`+${conflict.items.length - MAX_SHOWN}`}</List.Item>
            )}
          </List>
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => documents[kind].resolve('theirs')}
              data-testid="btn-conflict-theirs"
            >
              {t('shared.conflict.theirs')}
            </Button>
            <Button onClick={() => documents[kind].resolve('mine')} data-testid="btn-conflict-mine">
              {t('shared.conflict.mine')}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
