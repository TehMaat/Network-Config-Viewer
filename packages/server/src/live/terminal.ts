// What a device writes in a terminal, turned into the text a person sees (#108): the codes that
// move the cursor go away, and so do the marks of the pages with what erases them. Nothing else
// is touched. The bytes are kept one by one (latin1), whatever the encoding of the device.

const CODES =
  // eslint-disable-next-line no-control-regex
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][A-Za-z0-9]|\u001b[=>78cM]|[\u0000\u0007]/g;
/** A new line, as ArubaOS-Switch draws it: "next line", or a line put in at the bottom (#110). */
// eslint-disable-next-line no-control-regex
const NEXT_LINE = /\u001bE|\u001b\[1M\u001b\[[0-9;]*H\u001b\[1L/g;
/** The cursor that goes back, as Comware erases its pages. */
// eslint-disable-next-line no-control-regex
const LEFT = /\u001b\[(\d{0,3})D/g;
/** A code cut by the end of what has arrived so far. */
const HALF_CODE =
  // eslint-disable-next-line no-control-regex
  /(?:\u001b\[1M(?:\u001b\[[0-9;]*H)?)?\u001b(?:\[[0-9;?]*[ -/]*|[()]|\][^\u0007\u001b]*\u001b?)?$|\u001b\[1M(?:\u001b\[[0-9;]*H)?$/;
/**
 * The end of a page: IOS, NX-OS, FortiOS and Junos; ASA; Comware; Small Business; ArubaOS-Switch;
 * EdgeSwitch and Instant, that also say the keys; JetStream.
 */
const PAGE =
  /(^|[\r\n]) *(?:-- ?More ?--(?:, next page: Space, next line: Enter, quit: (?:Control-C|q)| or \(q\)uit| \(q\) quit \(u\) pageup \(\/\) search \(n\) repeat)?|---- More ----|---\(more[^)\r\n]*\)---|<--- More --->|More: <space>,[^\r\n]*<return>|Press any key to continue ?\(Q to quit\)) ?$/i;
/** The end of a mark that arrives after its beginning was already taken for a whole one. */
const TAILS = [
  ', next page: Space, next line: Enter, quit: Control-C',
  ', next page: Space, next line: Enter, quit: q',
  ' or (q)uit',
  ' (q) quit (u) pageup (/) search (n) repeat',
].flatMap((tail) => [tail, tail.trimStart()]);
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
    let incoming = this.rest + chunk;
    this.rest = '';
    const half = HALF_CODE.exec(incoming);
    if (half) {
      this.rest = half[0];
      incoming = incoming.slice(0, half.index);
    }
    incoming = incoming
      .replace(NEXT_LINE, '\n')
      .replace(LEFT, (_code, n: string) => '\b'.repeat(Number(n) || 1))
      .replace(CODES, '');
    if (this.paged) {
      // Until something else arrives, it may still be erasing the mark.
      if (!/[^\b\r ]/.test(incoming) || TAILS.some((t) => t.startsWith(incoming))) {
        this.rest = incoming + this.rest;
        return false;
      }
      const tail = TAILS.find((t) => incoming.startsWith(t));
      incoming = incoming.slice(tail?.length ?? 0).replace(ERASED, '');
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
    const last = this.text.slice(this.text.lastIndexOf('\n') + 1);
    return last.slice(last.lastIndexOf('\r') + 1);
  }

  /** Takes away everything written so far, but the line being written. */
  take(): { text: string; line: string } {
    const { line } = this;
    const text = this.text.slice(0, this.text.length - line.length);
    this.text = '';
    return { text, line };
  }
}
