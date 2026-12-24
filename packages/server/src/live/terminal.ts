// What a device writes in a terminal, turned into the text a person sees (#108): the codes that
// move the cursor go away, and so do the marks of the pages with what erases them. Nothing else
// is touched. The bytes are kept one by one (latin1), whatever the encoding of the device.

// eslint-disable-next-line no-control-regex
const CODES = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b[()][A-Za-z0-9]|\u001b[=>78cM]|[\u0000\u0007]/g;
/** A code cut by the end of what has arrived so far. */
// eslint-disable-next-line no-control-regex
const HALF_CODE = /\u001b(?:\[[0-9;?]*[ -/]*|[()])?$/;
/** The end of a page: IOS and NX-OS, ASA, Small Business. */
const PAGE = /(^|[\r\n]) ?(?:--More--|<--- More --->|More: <space>,[^\r\n]*<return>) ?$/i;
/** How the mark of a page is erased: written over with spaces, going back. */
const ERASED = /^ *(?:\r(?: *\r)?(?!\n)|[\b]+ *[\b]*)/;

export class Terminal {
  /** What has been written since the last command, as a person sees it. */
  text = '';
  /** What has arrived and cannot be read yet: half a code, or a page not erased yet. */
  private rest = '';
  private paged = false;

  /** Adds what has arrived; true when a page is over and the device waits for a key. */
  add(chunk: string): boolean {
    let incoming = (this.rest + chunk).replace(CODES, '');
    this.rest = '';
    const half = HALF_CODE.exec(incoming);
    if (half) {
      this.rest = half[0];
      incoming = incoming.slice(0, half.index);
    }
    if (this.paged) {
      // Until something else arrives, it may still be erasing the mark.
      if (!/[^\b\r ]/.test(incoming)) {
        this.rest = incoming + this.rest;
        return false;
      }
      incoming = incoming.replace(ERASED, '');
      this.paged = false;
    }
    this.text += incoming;
    const page = PAGE.exec(this.text.slice(-200));
    if (!page) return false;
    this.text = this.text.slice(0, this.text.length - page[0].length + page[1]!.length);
    this.paged = true;
    return true;
  }

  /** The line being written, not ended yet: a prompt is here. */
  get line(): string {
    return this.text.slice(Math.max(this.text.lastIndexOf('\n'), this.text.lastIndexOf('\r')) + 1);
  }

  /** Takes away everything written so far, but the line being written. */
  take(): { text: string; line: string } {
    const { line } = this;
    const text = this.text.slice(0, this.text.length - line.length);
    this.text = '';
    return { text, line };
  }
}
