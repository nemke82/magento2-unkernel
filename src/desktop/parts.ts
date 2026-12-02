// The public disk is kept as parts, because Wrangler uploads at most 315 MB per file. Both the website's
// function and npm run public:preview read a byte range of the disk through this.

/** 256 MiB. Every part has this size, except the last. */
export const PART_SIZE = 256 * 2 ** 20;

/** Describes a split disk. Saved next to the parts as disk-<id>.json. */
export interface Manifest { id: string; size: number; partSize: number; parts: number }

export const partName = (id: string, i: number) => `disk-${id}.part${String(i).padStart(3, "0")}`;
export const manifestName = (id: string) => `disk-${id}.json`;

/** A manifest that is safe to serve from: whole numbers, a part size above 0, and the parts that the size needs. */
export function validManifest(m: unknown, id: string): m is Manifest {
  const x = m as Manifest;
  const whole = (n: unknown) => Number.isSafeInteger(n) && (n as number) > 0;
  return typeof m === "object" && m !== null && x.id === id && whole(x.size) && whole(x.partSize) && whole(x.parts)
    && x.parts === Math.ceil(x.size / x.partSize);
}

/** The reads that make up bytes start..end (inclusive) of the disk, in order. */
export function partReads(m: Manifest, start: number, end: number): { name: string; offset: number; length: number }[] {
  if (!(0 <= start && start <= end && end < m.size)) throw new RangeError(`bytes ${start}-${end} are not in a disk of ${m.size}`);
  const out = [];
  for (let at = start; at <= end;) {
    const i = Math.floor(at / m.partSize);
    const offset = at - i * m.partSize;
    const length = Math.min(end - at + 1, m.partSize - offset);
    out.push({ name: partName(m.id, i), offset, length });
    at += length;
  }
  return out;
}
