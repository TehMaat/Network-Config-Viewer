import {
  Button,
  Checkbox,
  Group,
  NumberInput,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { LIVE_KINDS, type LiveDevice, type LiveKind } from '@ncv/core';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

/** The same rule of the server, which checks it again. */
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9.:-]*[a-z0-9])?$/i;

/** Where a device is (#108). Another address is another host: its key must be confirmed again. */
export function DeviceForm({
  device,
  onSave,
  onCancel,
}: {
  device: LiveDevice | null;
  onSave(device: LiveDevice): void;
  onCancel(): void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(device?.name ?? '');
  const [host, setHost] = useState(device?.host ?? '');
  const [port, setPort] = useState<number | string>(device?.port ?? 22);
  const [kind, setKind] = useState<LiveKind>(device?.kind ?? 'cisco-ios');
  const [old, setOld] = useState(device?.oldAlgorithms ?? false);
  const [forget, setForget] = useState(false);
  const [tried, setTried] = useState(false);
  const address = host.trim().toLowerCase();
  const validHost = HOST.test(address);
  const validPort = typeof port === 'number' && port >= 1 && port <= 65535;
  const same = device !== null && device.host === address && device.port === port;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (!name.trim() || !validHost || !validPort) return;
    onSave({
      id: device?.id ?? crypto.randomUUID(),
      name: name.trim(),
      host: address,
      port,
      kind,
      ...(same && device.hostKey && !forget ? { hostKey: device.hostKey } : {}),
      ...(old ? { oldAlgorithms: true as const } : {}),
    });
  };

  return (
    <form onSubmit={submit} noValidate>
      <Stack data-testid="device-form">
        <TextInput
          label={t('live.name')}
          value={name}
          maxLength={100}
          onChange={(event) => setName(event.currentTarget.value)}
          error={tried && !name.trim() && t('live.nameNeeded')}
          data-autofocus
          data-testid="input-device-name"
        />
        <Group align="flex-start" wrap="nowrap">
          <TextInput
            flex={1}
            label={t('live.address')}
            description={t('live.addressHint')}
            value={host}
            maxLength={253}
            onChange={(event) => setHost(event.currentTarget.value)}
            error={tried && !validHost && t('live.addressWrong')}
            data-testid="input-device-host"
          />
          <NumberInput
            w={100}
            label={t('live.port')}
            description={t('live.portHint')}
            value={port}
            min={1}
            max={65535}
            allowDecimal={false}
            hideControls
            onChange={setPort}
            error={tried && !validPort}
            data-testid="input-device-port"
          />
        </Group>
        <Select
          label={t('live.system')}
          data={LIVE_KINDS.map((k) => ({ value: k, label: t(`live.kind.${k}`) }))}
          value={kind}
          allowDeselect={false}
          searchable
          nothingFoundMessage={t('live.noSystem')}
          onChange={(value) => value && setKind(value as LiveKind)}
          data-testid="select-device-kind"
        />
        <Checkbox
          label={t('live.old')}
          description={t('live.oldHint')}
          checked={old}
          onChange={(event) => setOld(event.currentTarget.checked)}
          data-testid="check-device-old"
        />
        {device?.hostKey && same && (
          <Checkbox
            label={t('live.forgetKey')}
            description={
              <Text span size="xs" ff="monospace">
                {device.hostKey}
              </Text>
            }
            checked={forget}
            onChange={(event) => setForget(event.currentTarget.checked)}
            data-testid="check-device-forget"
          />
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            {t('detection.cancel')}
          </Button>
          <Button type="submit" data-testid="btn-device-save">
            {t('live.saveDevice')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
