// The survey, on the phone (#127): the code to frame with its camera, for who works on the server of
// a team. The page asks for the access, as any other.

import { Anchor, Button, Modal, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { QrCode } from '../components/QrCode';
import { surveyAddress } from './link';

interface Props {
  client: string;
  opened: boolean;
  onClose(): void;
  onOpenHere(): void;
}

export function OpenOnPhone({ client, opened, onClose, onOpenHere }: Props) {
  const { t } = useTranslation();
  const address = surveyAddress(client);
  return (
    <Modal opened={opened} onClose={onClose} title={t('survey.title')}>
      <Stack align="center" data-testid="survey-qr-dialog">
        <Text size="sm">{t('survey.frame')}</Text>
        <QrCode text={address} label={t('survey.qr')} testId="survey-qr" />
        <Anchor size="xs" href={address} style={{ overflowWrap: 'anywhere' }}>
          {address}
        </Anchor>
        <Button variant="light" onClick={onOpenHere} data-testid="btn-survey-here">
          {t('survey.here')}
        </Button>
      </Stack>
    </Modal>
  );
}
