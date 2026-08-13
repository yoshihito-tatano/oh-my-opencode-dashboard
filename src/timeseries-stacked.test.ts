import { describe, expect, it } from "vitest";
import { computeStackedSegments, StackedSegmentInput } from "./timeseries-stacked";

function mkInputs(counts: number[]): StackedSegmentInput[] {
  return counts.map((count, i) => ({ tone: `role${i + 1}`, count }));
}

describe("computeStackedSegments", () => {
  describe("edge cases", () => {
    it("returns empty array when chartHeight <= 0", () => {
      const inputs = mkInputs([5, 3, 2]);
      expect(computeStackedSegments(inputs, 20, 0)).toEqual([]);
      expect(computeStackedSegments(inputs, 20, -5)).toEqual([]);
    });

    it("returns empty array when scaleMax <= 0", () => {
      const inputs = mkInputs([5, 3, 2]);
      expect(computeStackedSegments(inputs, 0, 100)).toEqual([]);
      expect(computeStackedSegments(inputs, -10, 100)).toEqual([]);
    });

    it("returns empty array when all counts are zero", () => {
      expect(computeStackedSegments(mkInputs([0, 0, 0]), 20, 100)).toEqual([]);
    });

    it("treats invalid counts as zero", () => {
      const inputs: StackedSegmentInput[] = [
        { tone: "role1", count: NaN },
        { tone: "role2", count: Infinity },
        { tone: "role3", count: -5 },
      ];
      expect(computeStackedSegments(inputs, 20, 100)).toEqual([]);
    });

    it("keeps valid counts when mixed with invalid ones", () => {
      const inputs: StackedSegmentInput[] = [
        { tone: "role1", count: 10 },
        { tone: "role2", count: NaN },
      ];
      const result = computeStackedSegments(inputs, 20, 100);
      expect(result).toEqual([{ tone: "role1", y: 50, height: 50 }]);
    });
  });

  describe("stacking", () => {
    it("stacks segments bottom-to-top in input order", () => {
      const result = computeStackedSegments(mkInputs([10, 20, 20]), 50, 100);
      expect(result.map((s) => s.tone)).toEqual(["role1", "role2", "role3"]);
      // Bottom segment starts highest y (SVG coordinates).
      expect(result[0].y).toBe(80);
      expect(result[0].height).toBe(20);
      expect(result[1].y).toBe(40);
      expect(result[1].height).toBe(40);
      expect(result[2].y).toBe(0);
      expect(result[2].height).toBe(40);
    });

    it("skips zero segments but keeps order for the rest", () => {
      const result = computeStackedSegments(mkInputs([10, 0, 20]), 30, 90);
      expect(result.map((s) => s.tone)).toEqual(["role1", "role3"]);
    });

    it("keeps tiny non-zero segments visible at 1px minimum", () => {
      const result = computeStackedSegments(mkInputs([1, 999]), 1000, 100);
      expect(result[0].height).toBeGreaterThanOrEqual(1);
    });

    it("never exceeds chartHeight after rounding", () => {
      const result = computeStackedSegments(mkInputs([33, 33, 34]), 100, 5);
      const totalHeight = result.reduce((acc, s) => acc + s.height, 0);
      expect(totalHeight).toBeLessThanOrEqual(5);
    });

    it("is deterministic", () => {
      const inputs = mkInputs([13, 17, 23, 7]);
      expect(computeStackedSegments(inputs, 60, 100)).toEqual(computeStackedSegments(inputs, 60, 100));
    });

    it("supports an arbitrary number of segments", () => {
      const result = computeStackedSegments(mkInputs([5, 5, 5, 5, 5, 5, 5, 5]), 40, 80);
      expect(result).toHaveLength(8);
      const totalHeight = result.reduce((acc, s) => acc + s.height, 0);
      expect(totalHeight).toBeLessThanOrEqual(80);
    });
  });
});
