// The secrets of a configuration on the screen (#134): the switch that uncovers them all, and a line
// of text with its own covered, one click each.

import { Switch, Tooltip } from '@mantine/core';
import type { SecretRange } from '@ncv/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { COVER, showSecrets, useSecretsShown } from '../state/secrets';

export function SecretsSwitch({ count }: { count: number }) {
  const { t } = useTranslation();
  const shown = useSecretsShown();
  if (count === 0) return null;
  return (
    <Tooltip multiline w={300} label={t('secrets.help')}>
      <Switch
        size="xs"
        ml="xs"
        checked={shown}
        onChange={(e) => showSecrets(e.currentTarget.checked)}
        label={t('secrets.show', { count })}
        data-testid="switch-secrets"
      />
    </Tooltip>
  );
}

/** A line of a configuration; "secrets" are those of the line. */
export function SecretText({
  text,
  secrets,
}: {
  text: string;
  secrets: readonly SecretRange[] | undefined;
}) {
  const shown = useSecretsShown();
  if (shown || !secrets) return text;
  return secrets.map((s, i) => (
    <span key={s.from}>
      {text.slice(secrets[i - 1]?.to ?? 0, s.from)}
      <Covered text={text.slice(s.from, s.to)} />
      {i === secrets.length - 1 && text.slice(s.to)}
    </span>
  ));
}

function Covered({ text }: { text: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      className="ncv-secret"
      title={t(open ? 'secrets.cover' : 'secrets.uncover')}
      aria-label={open ? undefined : t('secrets.uncover')}
      onClick={() => setOpen(!open)}
      data-testid="secret"
      data-open={open || undefined}
    >
      {open ? text : COVER}
    </button>
  );
}
