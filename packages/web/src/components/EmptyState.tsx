import {
  Button,
  Center,
  Group,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  ThemeIcon,
  Title,
  UnstyledButton,
} from '@mantine/core';
import {
  IconBriefcase,
  IconArchive,
  IconFileImport,
  IconFolderOpen,
  IconLock,
  IconPlus,
  IconShieldLock,
  IconTerminal2,
  IconUpload,
} from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { ClientSummary } from '../archive/api';
import type { Archive } from '../archive/useArchive';
import { useSession } from '../session/session';
import { ArchiveError, type ClientDialog } from './ClientBar';

interface Props {
  onChoose(): void;
  archive: Archive;
  onDialog(dialog: ClientDialog): void;
  onImport(): void;
  /** The copy of the whole archive (#106): to bring it back into an empty one. */
  onBackup(): void;
  onEncryption(): void;
  /** The devices of the client read over SSH (#108). */
  onDevices(): void;
}

/**
 * Shown when no file is loaded: everything can be dropped anywhere in the window. Without a
 * client open, the clients of the archive are listed below.
 */
export function EmptyState({
  onChoose,
  archive,
  onDialog,
  onImport,
  onBackup,
  onEncryption,
  onDevices,
}: Props) {
  const { t } = useTranslation();
  const { team, canEdit, isAdmin } = useSession();
  const { available, current, clients } = archive.state;
  // Who may only look adds no files to a client (#104).
  const closed = current !== null && !canEdit;
  return (
    <Center p="xl" mih="calc(100dvh - 56px)">
      <Stack maw={720} w="100%" gap="lg">
        <Paper
          withBorder
          radius="lg"
          p="xl"
          className="ncv-drop-target"
          data-testid="empty-state"
          data-archive={available === null ? 'checking' : available ? 'yes' : 'no'}
        >
          <Stack align="center" gap="md" ta="center">
            <ThemeIcon size={64} radius="xl" variant="light">
              <IconUpload size={32} />
            </ThemeIcon>
            <Title order={2} size="h3">
              {closed
                ? t('session.emptyClient', { name: current.name })
                : current
                  ? t('drop.titleClient', { name: current.name })
                  : t('drop.title')}
            </Title>
            {!closed && <Text c="dimmed">{current ? t('drop.hintClient') : t('drop.hint')}</Text>}
            {!closed && (
              <Button
                size="md"
                leftSection={<IconFolderOpen size={18} />}
                onClick={onChoose}
                data-testid="btn-choose"
              >
                {t('drop.choose')}
              </Button>
            )}
            {current && canEdit && (
              <Button
                variant="light"
                leftSection={<IconTerminal2 size={18} />}
                onClick={onDevices}
                data-testid="btn-start-devices"
              >
                {t('live.menu')}
              </Button>
            )}
            <Text size="sm" c="dimmed">
              <IconShieldLock size={14} style={{ verticalAlign: '-2px', marginRight: 4 }} />
              {team
                ? t('drop.privacyTeam')
                : available
                  ? t('drop.privacyArchive')
                  : t('drop.privacy')}
            </Text>
          </Stack>
        </Paper>
        {available && !current && (
          <Stack gap="sm" data-testid="clients-start">
            <Group justify="space-between">
              <Title order={3} size="h4">
                {t('clients.title')}
              </Title>
              {canEdit && (
                <Group gap="xs">
                  {isAdmin && (
                    <>
                      <Button
                        size="xs"
                        variant="subtle"
                        leftSection={<IconArchive size={14} />}
                        onClick={onBackup}
                        data-testid="btn-start-backup"
                      >
                        {t('backup.menu')}
                      </Button>
                      <Button
                        size="xs"
                        variant="subtle"
                        leftSection={<IconLock size={14} />}
                        onClick={onEncryption}
                        data-testid="btn-start-encryption"
                      >
                        {t('encryption.short')}
                      </Button>
                    </>
                  )}
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconFileImport size={14} />}
                    onClick={onImport}
                    data-testid="btn-start-import"
                  >
                    {t('clients.import')}
                  </Button>
                  <Button
                    size="xs"
                    leftSection={<IconPlus size={14} />}
                    onClick={() => onDialog({ type: 'create' })}
                    data-testid="btn-start-new"
                  >
                    {t('clients.new')}
                  </Button>
                </Group>
              )}
            </Group>
            <ArchiveError archive={archive} />
            {clients.length === 0 ? (
              <Text size="sm" c="dimmed">
                {team
                  ? t(canEdit ? 'session.startEmpty' : 'session.nothing')
                  : t('clients.startEmpty')}
              </Text>
            ) : (
              <SimpleGrid cols={{ base: 1, xs: 2, md: 3 }} spacing="sm">
                {clients.map((client) => (
                  <ClientCard
                    key={client.id}
                    client={client}
                    onOpen={() => void archive.open(client.id)}
                  />
                ))}
              </SimpleGrid>
            )}
          </Stack>
        )}
      </Stack>
    </Center>
  );
}

function ClientCard({ client, onOpen }: { client: ClientSummary; onOpen(): void }) {
  const { t, i18n } = useTranslation();
  return (
    <UnstyledButton onClick={onOpen} data-testid="client-card" data-client={client.name}>
      <Paper withBorder radius="md" p="sm" className="ncv-client-card">
        <Group gap="sm" wrap="nowrap">
          <ThemeIcon variant="light" size="lg">
            <IconBriefcase size={18} />
          </ThemeIcon>
          <div style={{ minWidth: 0 }}>
            <Text fw={600} size="sm" truncate="end">
              {client.name}
              {client.restricted && (
                <IconLock
                  size={13}
                  aria-label={t('access.restricted')}
                  className="ncv-inline-icon"
                />
              )}
            </Text>
            <Text size="xs" c="dimmed">
              {t('clients.cardInfo', {
                count: client.files,
                date: new Date(client.updatedAt).toLocaleDateString(i18n.language),
              })}
            </Text>
          </div>
        </Group>
      </Paper>
    </UnstyledButton>
  );
}
