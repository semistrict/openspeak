import type { BriefingSegment } from '../types';

/**
 * Resolves the active transcript segment index for a listening briefing at `positionMs`.
 *
 * Segments include inter-segment pauses between `seg[i].endMs` and `seg[i + 1].startMs`.
 * Walking start timestamps monotonically keeps segment `i` highlighted through its
 * trailing pause until segment `i + 1` starts, avoiding highlight jumps back to the
 * first or last segment.
 */
export function resolveActiveBriefingSegmentIndex(
  segments: BriefingSegment[],
  positionMs: number,
  effectiveDurationMs: number,
  nominalDurationMs: number,
  isPlaying: boolean,
): number {
  if (segments.length === 0) {
    return -1;
  }
  if (!isPlaying && positionMs <= 0) {
    return -1;
  }
  const lastSeg = segments[segments.length - 1];
  const nominalEnd = nominalDurationMs > 0 ? nominalDurationMs : (lastSeg?.endMs ?? 0);
  const scale =
    nominalEnd > 0 && effectiveDurationMs > 0 ? effectiveDurationMs / nominalEnd : 1;

  let activeIdx = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg) {
      continue;
    }
    if (positionMs >= seg.startMs * scale) {
      activeIdx = i;
    } else {
      break;
    }
  }
  return activeIdx;
}
