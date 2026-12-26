/** A page as Figma's serializer writes it. Its shape is Figma's own, so it is not described further. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- an outside format, read field by field
export type Recording = any;
export function drawMarkers(svg: string): string;
export function adjust(document: Recording, lines?: unknown[]): Recording;
export function sheet(
  screens: { name: string; title?: string; sources?: string[]; document: Recording }[],
  options: { title: string; columns?: number; gap?: number },
): { places: Record<string, { x: number; y: number }>; payload: Recording };
