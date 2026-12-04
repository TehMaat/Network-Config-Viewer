// A picture of an element of the page as it is drawn (#31): PNG or SVG, made with html-to-image,
// loaded only when it is asked for. Everything is made in the browser: nothing leaves the
// computer.

export async function elementPicture(
  element: HTMLElement,
  format: 'png' | 'svg',
  background: string,
): Promise<Blob> {
  const { toBlob, toSvg } = await import('html-to-image');
  const width = Math.ceil(element.scrollWidth);
  const height = Math.ceil(element.scrollHeight);
  const options = {
    backgroundColor: background,
    width,
    height,
    // The fonts of the app are the ones of the system: nothing to fetch.
    skipFonts: true,
    style: { width: `${width}px`, height: `${height}px`, margin: '0' },
  };
  if (format === 'png') {
    const blob = await toBlob(element, { ...options, pixelRatio: 2 });
    if (!blob) throw new Error('picture');
    return blob;
  }
  // A data URL, read here: the policy of the page does not let fetch() read it.
  const url = await toSvg(element, options);
  const svg = decodeURIComponent(url.slice(url.indexOf(',') + 1));
  return new Blob([svg], { type: 'image/svg+xml' });
}
