export interface PickCandidate {
  id: string;
  kind: 'satellite' | 'aircraft';
  worldPos: [number, number, number];
  screenX: number;
  screenY: number;
  ndcZ: number;
}

/**
 * Returns true if the line segment from cameraPos to targetPos passes through
 * an Earth occlusion sphere of radius `occluderRadius` centered at the origin.
 */
export function isOccludedByEarth(
  cameraPos: [number, number, number],
  targetPos: [number, number, number],
  occluderRadius = 0.992,
): boolean {
  const cx = cameraPos[0];
  const cy = cameraPos[1];
  const cz = cameraPos[2];

  const dx = targetPos[0] - cx;
  const dy = targetPos[1] - cy;
  const dz = targetPos[2] - cz;

  const a = dx * dx + dy * dy + dz * dz;
  if (a < 1e-10) return false;

  const b = 2 * (cx * dx + cy * dy + cz * dz);
  const c = cx * cx + cy * cy + cz * cz - occluderRadius * occluderRadius;

  const disc = b * b - 4 * a * c;
  if (disc <= 0) return false;

  const sqrtDisc = Math.sqrt(disc);
  const t1 = (-b - sqrtDisc) / (2 * a);
  const t2 = (-b + sqrtDisc) / (2 * a);

  return (t1 > 0.001 && t1 < 0.999) || (t2 > 0.001 && t2 < 0.999);
}

/**
 * Picks the closest visible (un-occluded) target within `maxRadiusPx` of the
 * click/tap CSS pixel coordinates.
 */
export function pickClosestTargetOnScreen(
  clickX: number,
  clickY: number,
  cameraPos: [number, number, number],
  candidates: PickCandidate[],
  maxRadiusPx = 28,
  occluderRadius = 0.992,
): PickCandidate | null {
  let best: PickCandidate | null = null;
  let bestScore = Infinity;

  for (const item of candidates) {
    if (item.ndcZ < -1 || item.ndcZ > 1) continue;
    const dx = item.screenX - clickX;
    const dy = item.screenY - clickY;
    const distPx = Math.hypot(dx, dy);
    if (distPx > maxRadiusPx) continue;
    if (isOccludedByEarth(cameraPos, item.worldPos, occluderRadius)) continue;

    // Tiny tie-breaker for aircraft when overlapping in local sky, otherwise pure pixel proximity
    const score = distPx + (item.kind === 'aircraft' ? 0 : 0.5);
    if (score < bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return best;
}
