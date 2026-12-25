// The report of a client (#135) and the drawing of its racks, loaded together only when a report
// is asked for: React writes the racks as text, without putting them on the page.

import type { DeviceModel, Rack } from '@ncv/core';
import type { i18n as I18n } from 'i18next';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import type { RackLook } from './clientReport';
import { RackPicture } from './RackPicture';

export { clientReport } from './clientReport';

/** What serves only the page of the app: the hooks of its tests, and what can be clicked. */
const ONLY_APP = / (?:data-[a-z0-9-]+|tabindex|role|aria-label)="[^"]*"/g;

export function drawRack(
  rack: Rack,
  look: RackLook,
  modelOf: (key: string) => DeviceModel | null,
  i18n: I18n,
): string {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <RackPicture rack={rack} {...look} modelOf={modelOf} />
    </I18nextProvider>,
  ).replace(ONLY_APP, '');
}
