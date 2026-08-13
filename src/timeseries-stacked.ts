/**
 * Pure helper for computing stacked bar segment dimensions.
 * Independent of React/DOM for testability.
 */

export interface StackedSegmentInput {
  tone: string;
  count: number;
}

export interface StackedSegment {
  tone: string;
  y: number;
  height: number;
}

/**
 * Compute stacked bar segments for a single bucket.
 *
 * Segments are stacked bottom-to-top following the input order. Non-zero
 * counts always get at least 1px of height; if rounding overflows the chart
 * height, the excess is trimmed from the largest segments first.
 *
 * @param inputs - Ordered (bottom to top) tone/count pairs for this bucket
 * @param scaleMax - Maximum value for scaling (must be > 0)
 * @param chartHeight - Available height in pixels
 * @returns Ordered segments from bottom to top
 */
export function computeStackedSegments(
  inputs: StackedSegmentInput[],
  scaleMax: number,
  chartHeight: number
): StackedSegment[] {
  if (chartHeight <= 0 || scaleMax <= 0) {
    return [];
  }

  const sanitized = inputs.map((input) => ({
    tone: input.tone,
    count: Math.max(0, Number.isFinite(input.count) ? input.count : 0),
  }));

  const total = sanitized.reduce((acc, input) => acc + input.count, 0);
  if (total === 0) {
    return [];
  }

  // Round to pixels, keeping non-zero segments visible (>= 1px).
  const heights = sanitized.map((input) =>
    input.count > 0 ? Math.max(1, Math.round((input.count / scaleMax) * chartHeight)) : 0
  );

  // Trim any rounding overflow from the largest segments first, never below 1px.
  let totalRounded = heights.reduce((acc, h) => acc + h, 0);
  while (totalRounded > chartHeight) {
    let largestIndex = -1;
    for (let i = 0; i < heights.length; i++) {
      if (heights[i] > 1 && (largestIndex === -1 || heights[i] > heights[largestIndex])) {
        largestIndex = i;
      }
    }
    if (largestIndex === -1) break;
    heights[largestIndex]--;
    totalRounded--;
  }

  // Build segments from bottom to top.
  const segments: StackedSegment[] = [];
  let currentY = chartHeight;
  for (let i = 0; i < heights.length; i++) {
    if (heights[i] <= 0) continue;
    currentY -= heights[i];
    segments.push({ tone: sanitized[i].tone, y: currentY, height: heights[i] });
  }

  return segments;
}
