// Why the server did not get into a device (#108), or cannot follow its ports (#127).

import { Stack, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReadingState } from '../archive/api';

interface Props {
  error: string;
  hostKey?: ReadingState['hostKey'];
  choices?: ReadingState['choices'];
  /** What can be done about it. */
  children?: ReactNode;
}

export function Failure({ error, hostKey, choices, children }: Props) {
  const { t } = useTranslation();
  return (
    <Stack gap={4} align="flex-start" data-testid="live-error" data-error={error}>
      <Text size="xs" c={error === 'host-key-new' ? 'orange' : 'red'}>
        {t(`live.error.${error}`, { defaultValue: t('live.error.generic') })}
      </Text>
      {choices && choices.length > 0 && (
        <Text size="xs" style={{ overflowWrap: 'anywhere' }} data-testid="live-choices">
          {t('live.choices', { names: choices.join(', ') })}
        </Text>
      )}
      {hostKey && (
        <Text size="xs" ff="monospace" style={{ overflowWrap: 'anywhere' }}>
          {hostKey.type === 'certificate' ? t('live.certificate') : hostKey.type}{' '}
          {hostKey.fingerprint}
        </Text>
      )}
      {children}
    </Stack>
  );
}
