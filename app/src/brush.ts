// Which trail pieces did a finger stroke run along? All coordinates are screen pixels.

export type Point = [number, number];

const RADIUS = 14; // how far a trail may be from the finger
const STEP = 3; // spacing of the samples taken along a piece
const MIN_COSINE = 0.6; // trail and stroke must be within about 50 degrees of each other
const MIN_COVERED = 0.5; // share of a piece's visible length that must be painted
const SPACING = 8; // smoothing: stroke points are kept at least this far apart

/** Drop points that are close together, so finger jitter doesn't distort the direction. */
export function smooth(stroke: Point[]): Point[] {
  const out = stroke.slice(0, 1);
  for (const p of stroke) {
    const last = out[out.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= SPACING) out.push(p);
  }
  const end = stroke[stroke.length - 1];
  if (end !== out[out.length - 1]) out.push(end);
  return out;
}

/** Is there a stroke segment near the point that runs the same way as the trail? */
function painted(x: number, y: number, dx: number, dy: number, stroke: Point[]): boolean {
  for (let i = 1; i < stroke.length; i++) {
    const [ax, ay] = stroke[i - 1];
    const sx = stroke[i][0] - ax;
    const sy = stroke[i][1] - ay;
    const length = Math.hypot(sx, sy);
    if (length === 0) continue;
    const t = Math.min(1, Math.max(0, ((x - ax) * sx + (y - ay) * sy) / (length * length)));
    if (Math.hypot(x - ax - t * sx, y - ay - t * sy) > RADIUS) continue;
    if (Math.abs(sx * dx + sy * dy) / length >= MIN_COSINE) return true;
  }
  return false;
}

/** A piece may arrive in several parts, because map tiles cut lines at their edges. */
export function isCovered(parts: Point[][], stroke: Point[]): boolean {
  let total = 0;
  let covered = 0;
  for (const line of parts) {
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1];
      const length = Math.hypot(line[i][0] - ax, line[i][1] - ay);
      if (length === 0) continue;
      const dx = (line[i][0] - ax) / length;
      const dy = (line[i][1] - ay) / length;
      const samples = Math.ceil(length / STEP);
      for (let s = 0; s < samples; s++) {
        const d = ((s + 0.5) / samples) * length;
        total += length / samples;
        if (painted(ax + dx * d, ay + dy * d, dx, dy, stroke)) covered += length / samples;
      }
    }
  }
  return total > 0 && covered / total >= MIN_COVERED;
}
