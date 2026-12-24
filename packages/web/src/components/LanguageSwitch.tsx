import { SegmentedControl, Tooltip } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { LANGUAGES } from '../i18n';

export function LanguageSwitch() {
  const { t, i18n } = useTranslation();
  return (
    <SegmentedControl
      size="xs"
      value={i18n.resolvedLanguage === 'it' ? 'it' : 'en'}
      onChange={(value) => void i18n.changeLanguage(value)}
      aria-label={t('language.label')}
      data-testid="language-switch"
      data={LANGUAGES.map((lng) => ({
        value: lng,
        label: (
          <Tooltip label={t(`language.${lng}`)}>
            <span>{lng.toUpperCase()}</span>
          </Tooltip>
        ),
      }))}
    />
  );
}
