import { ActionIcon, Badge, Burger, Button, Group, Text, Tooltip } from '@mantine/core';
import { IconNetwork, IconPlus } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { UserMenu } from '../session/UserMenu';
import { ColorSchemeSwitch } from './ColorSchemeSwitch';
import { LanguageSwitch } from './LanguageSwitch';

interface Props {
  navOpened: boolean;
  onToggleNav(): void;
  onAddFiles(): void;
  hasFiles: boolean;
  /** A user who may only look adds no files to the client open (#104). */
  canAdd: boolean;
  /** Files on the page that are in no client. */
  unsavedCount: number;
}

export function AppHeader({
  navOpened,
  onToggleNav,
  onAddFiles,
  hasFiles,
  canAdd,
  unsavedCount,
}: Props) {
  const { t } = useTranslation();
  return (
    <Group h="100%" px="md" justify="space-between" wrap="nowrap">
      <Group gap="sm" wrap="nowrap">
        {hasFiles && (
          <Burger
            opened={navOpened}
            onClick={onToggleNav}
            hiddenFrom="sm"
            size="sm"
            aria-label={t('app.openNavigation')}
          />
        )}
        <IconNetwork size={26} color="var(--mantine-primary-color-filled)" aria-hidden />
        <Text fw={700} size="lg" visibleFrom="sm">
          {t('app.title')}
        </Text>
        <Tooltip label={t('app.version', { version: __APP_VERSION__ })}>
          <Badge variant="light" tt="none" data-testid="app-version">
            {t('app.versionShort', { version: __APP_VERSION__ })}
          </Badge>
        </Tooltip>
      </Group>
      <Group gap="sm" wrap="nowrap">
        {hasFiles && canAdd && (
          <>
            <Button
              size="xs"
              leftSection={<IconPlus size={14} />}
              onClick={onAddFiles}
              visibleFrom="xs"
              data-testid="btn-add"
            >
              {t('drop.add')}
            </Button>
            <Tooltip label={t('drop.add')}>
              <ActionIcon
                onClick={onAddFiles}
                hiddenFrom="xs"
                aria-label={t('drop.add')}
                data-testid="btn-add-compact"
              >
                <IconPlus size={16} />
              </ActionIcon>
            </Tooltip>
          </>
        )}
        <ColorSchemeSwitch />
        <LanguageSwitch />
        <UserMenu unsavedCount={unsavedCount} />
      </Group>
    </Group>
  );
}
