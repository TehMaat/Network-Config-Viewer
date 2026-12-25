// A QR code drawn by the page itself: what is in it goes to nobody else.

import { useMemo } from 'react';
import { encode } from 'uqr';

interface Props {
  text: string;
  label: string;
  testId: string;
}

export function QrCode({ text, label, testId }: Props) {
  const { size, path } = useMemo(() => {
    const { data, size } = encode(text, { border: 2 });
    const path = data
      .flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])))
      .join('');
    return { size, path };
  }, [text]);
  // Always dark on white, also with the dark theme: many phones do not read it otherwise.
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      width={220}
      height={220}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className="ncv-qr"
      data-testid={testId}
    >
      <path d={path} />
    </svg>
  );
}
