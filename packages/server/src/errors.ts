/** An answer of the archive that is not a success: its status, and a code told by the app. */
export class ArchiveError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
