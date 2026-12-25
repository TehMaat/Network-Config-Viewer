// The address of the survey of a client (#127): the phone opens it from the QR code, and finds the
// same page again when the browser loads it once more.

const SURVEY = /^#survey=([\w-]{1,64})$/;

/** The client whose survey the address asks for. */
export const surveyInAddress = (hash: string): string | null => SURVEY.exec(hash)?.[1] ?? null;

export const surveyHash = (client: string) => `#survey=${client}`;

/** The whole address, as another device reaches it. */
export const surveyAddress = (client: string) =>
  `${location.origin}${location.pathname}${surveyHash(client)}`;

/** Writes in the address which survey is open, or that none is, without a step to go back to. */
export function showInAddress(client: string | null): void {
  if (surveyInAddress(location.hash) === client) return;
  const { pathname, search } = location;
  history.replaceState(
    history.state,
    '',
    `${pathname}${search}${client ? surveyHash(client) : ''}`,
  );
}
