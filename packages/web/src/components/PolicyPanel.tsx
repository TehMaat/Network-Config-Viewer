import { Alert, Button, Group, Paper, Text, Title } from '@mantine/core';
import { IconAlertTriangle, IconDeviceDesktopAnalytics } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';

interface Props {
  /** The gateways the file goes with. */
  devices: string[];
  /** The text is not valid JSON. */
  error?: string | undefined;
  fileName(id: string): string;
  onOpenFile(id: string): void;
}

/**
 * A file of a Check Point policy (#49): the gateways it goes with, or what is missing. It goes
 * by the gateway names in the policy, or by the host name written by hand in the recognition.
 */
export function PolicyPanel({ devices, error, fileName, onOpenFile }: Props) {
  const { t } = useTranslation();
  return (
    <Paper withBorder p="sm" mt="sm" data-testid="policy-panel">
      <Title order={5} mb="xs">
        {t('policyFiles.partTitle')}
      </Title>
      {error ? (
        <Alert
          color="red"
          variant="light"
          p="xs"
          icon={<IconAlertTriangle />}
          data-testid="policy-error"
        >
          {t('policyFiles.invalid', { message: error })}
        </Alert>
      ) : devices.length === 0 ? (
        <Text size="sm" c="orange" data-testid="policy-device" data-device="">
          {t('policyFiles.noDevice')}
        </Text>
      ) : (
        <Group gap="xs">
          {devices.map((id) => (
            <Group key={id} gap="xs" data-testid="policy-device" data-device={fileName(id)}>
              <Text size="sm">{t('policyFiles.device', { name: fileName(id) })}</Text>
              <Button
                size="compact-xs"
                variant="light"
                leftSection={<IconDeviceDesktopAnalytics size={14} />}
                onClick={() => onOpenFile(id)}
                data-testid="btn-open-device"
              >
                {t('shows.openDevice')}
              </Button>
            </Group>
          ))}
        </Group>
      )}
    </Paper>
  );
}
