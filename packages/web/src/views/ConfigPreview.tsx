// The configuration made by a conversion (#69, #96): to copy, to download, to save in the client as
// a proposed version; and the badge that says whether the choices are saved.

import { Badge, Box, Button, Code, Group, ScrollArea, Stack, Tooltip } from '@mantine/core';
import { IconBrandPython, IconCopy, IconDownload, IconVersions } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SaveState } from '../archive/useSavedDocument';
import { saveBlob } from '../export/download';

export function SaveBadge({ state }: { state: SaveState }) {
  const { t } = useTranslation();
  return (
    <Badge
      ml="auto"
      variant="light"
      color={
        state === 'error' || state === 'conflict' ? 'red' : state === 'saved' ? 'teal' : 'gray'
      }
      tt="none"
      data-testid="migration-save-state"
      data-state={state}
    >
      {t(`migration.saved.${state}`)}
    </Badge>
  );
}

export function ConfigPreview({
  text,
  fileName,
  onPropose,
  script,
}: {
  text: string;
  fileName: string;
  /** Absent: without a client; null: it is not a version of a file, as commands for another one. */
  onPropose?: ((name: string, text: string) => Promise<boolean>) | null;
  /**
   * The program that makes it, for what is not a configuration (#124): there is no version of a file
   * to propose then.
   */
  script?: { text: string; fileName: string };
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [proposed, setProposed] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Stack gap="xs">
      <Group gap="xs">
        <Button
          size="compact-xs"
          variant="light"
          leftSection={<IconCopy size={14} />}
          onClick={() => {
            void navigator.clipboard.writeText(text).then(() => setCopied(true));
          }}
          data-testid="migration-copy"
        >
          {copied ? t('migration.copied') : t('migration.copy')}
        </Button>
        <Button
          size="compact-xs"
          variant="light"
          leftSection={<IconDownload size={14} />}
          onClick={() => saveBlob(new Blob([text], { type: 'text/plain' }), fileName)}
          data-testid="migration-download"
        >
          {t('migration.download')}
        </Button>
        {script ? (
          <Button
            size="compact-xs"
            leftSection={<IconBrandPython size={14} />}
            onClick={() =>
              saveBlob(new Blob([script.text], { type: 'text/x-python' }), script.fileName)
            }
            data-testid="migration-script"
          >
            {t('switchMigration.calls.script')}
          </Button>
        ) : onPropose === null ? null : (
          <Tooltip
            multiline
            w={320}
            label={onPropose ? t('migration.proposeHelp') : t('migration.noClient')}
          >
            <Button
              size="compact-xs"
              variant="light"
              leftSection={<IconVersions size={14} />}
              disabled={!onPropose || proposed === text}
              onClick={() => {
                if (!onPropose) return;
                void onPropose(fileName, text).then((ok) => ok && setProposed(text));
              }}
              data-testid="migration-propose"
            >
              {proposed === text ? t('migration.proposed') : t('migration.propose')}
            </Button>
          </Tooltip>
        )}
      </Group>
      <Box className="ncv-migration-config">
        <ScrollArea h="calc(100vh - 400px)" type="auto">
          <Code block data-testid="migration-config">
            {text}
          </Code>
        </ScrollArea>
      </Box>
    </Stack>
  );
}
