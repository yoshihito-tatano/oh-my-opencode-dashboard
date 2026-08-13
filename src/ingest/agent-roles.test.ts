import { describe, expect, it } from "vitest"
import { assignRoleSlots, canonicalizeRoleSlug, roleLabel } from "./agent-roles"

describe("canonicalizeRoleSlug", () => {
  it("strips tagline suffixes and lowercases", () => {
    expect(canonicalizeRoleSlug("Sisyphus - ultraworker")).toBe("sisyphus")
    expect(canonicalizeRoleSlug("Hephaestus - Deep Agent")).toBe("hephaestus")
    expect(canonicalizeRoleSlug("Atlas - Plan Executor")).toBe("atlas")
  })

  it("keeps hyphenated names intact", () => {
    expect(canonicalizeRoleSlug("Sisyphus-Junior")).toBe("sisyphus-junior")
    expect(canonicalizeRoleSlug("multimodal-looker")).toBe("multimodal-looker")
  })

  it("normalizes plain lowercase agents", () => {
    expect(canonicalizeRoleSlug("oracle")).toBe("oracle")
    expect(canonicalizeRoleSlug("  build  ")).toBe("build")
  })

  it("collapses inner whitespace to hyphens", () => {
    expect(canonicalizeRoleSlug("Plan Consultant")).toBe("plan-consultant")
  })

  it("returns null for empty or non-string input", () => {
    expect(canonicalizeRoleSlug("")).toBeNull()
    expect(canonicalizeRoleSlug("   ")).toBeNull()
    expect(canonicalizeRoleSlug(null)).toBeNull()
    expect(canonicalizeRoleSlug(42)).toBeNull()
  })

  it("clamps very long slugs", () => {
    const slug = canonicalizeRoleSlug("x".repeat(200))
    expect(slug).toHaveLength(40)
  })
})

describe("roleLabel", () => {
  it("capitalizes hyphen-separated parts", () => {
    expect(roleLabel("sisyphus")).toBe("Sisyphus")
    expect(roleLabel("sisyphus-junior")).toBe("Sisyphus-Junior")
    expect(roleLabel("other")).toBe("Other")
  })
})

describe("assignRoleSlots", () => {
  it("keeps reserved slots for known roles", () => {
    const slots = assignRoleSlots(["atlas", "sisyphus", "oracle"])
    expect(slots.get("sisyphus")).toBe(1)
    expect(slots.get("oracle")).toBe(5)
    expect(slots.get("atlas")).toBe(6)
  })

  it("fills free slots with unknown roles alphabetically", () => {
    const slots = assignRoleSlots(["sisyphus", "explore", "build"])
    // sisyphus reserves slot 1; unknown roles take 2, 3 alphabetically.
    expect(slots.get("sisyphus")).toBe(1)
    expect(slots.get("build")).toBe(2)
    expect(slots.get("explore")).toBe(3)
  })

  it("folds overflow roles into slot 0", () => {
    const known = ["sisyphus", "prometheus", "metis", "hephaestus", "oracle", "atlas", "momus", "sisyphus-junior"]
    const slots = assignRoleSlots([...known, "librarian"])
    expect(slots.get("librarian")).toBe(0)
  })

  it("is stable regardless of input order", () => {
    const a = assignRoleSlots(["explore", "build", "sisyphus"])
    const b = assignRoleSlots(["sisyphus", "build", "explore"])
    expect(Array.from(a.entries()).sort()).toEqual(Array.from(b.entries()).sort())
  })
})
