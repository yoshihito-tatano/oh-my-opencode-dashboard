/**
 * Canonicalization of oh-my-openagent / OpenCode agent names into role slugs,
 * plus stable chart-slot assignment for dynamic per-role series.
 *
 * Agent names appear in several shapes across OpenCode versions:
 *   "Sisyphus - ultraworker", "Hephaestus - Deep Agent", "Sisyphus-Junior",
 *   "oracle", "explore", "build", ...
 * The slug is the lowercased name with any " - <tagline>" suffix removed.
 */

const ROLE_SLUG_MAX = 40

/** Fixed chart slots (1..8) reserved for well-known oh-my-openagent roles. */
export const KNOWN_ROLE_SLOTS: ReadonlyMap<string, number> = new Map([
  ["sisyphus", 1],
  ["prometheus", 2],
  ["metis", 3],
  ["hephaestus", 4],
  ["oracle", 5],
  ["atlas", 6],
  ["momus", 7],
  ["sisyphus-junior", 8],
])

export const ROLE_SLOT_COUNT = 8

/** Slot 0 is the fold-in bucket for roles without a free chart slot. */
export const OTHER_ROLE_SLUG = "other"

export function canonicalizeRoleSlug(agent: unknown): string | null {
  if (typeof agent !== "string") return null
  let name = agent.trim()
  if (!name) return null

  // Drop " - <tagline>" suffixes ("Sisyphus - ultraworker" -> "Sisyphus").
  const dashIndex = name.indexOf(" - ")
  if (dashIndex > 0) name = name.slice(0, dashIndex)

  const slug = name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
  if (!slug) return null
  if (KNOWN_ROLE_SLOTS.has(slug)) return slug

  // Fold variants of known roles ("sisyphus-v2", "sisyphus-junior-fast")
  // into the longest matching known role.
  let folded: string | null = null
  for (const known of KNOWN_ROLE_SLOTS.keys()) {
    if (slug.startsWith(`${known}-`) && (!folded || known.length > folded.length)) {
      folded = known
    }
  }
  if (folded) return folded

  return slug.length <= ROLE_SLUG_MAX ? slug : slug.slice(0, ROLE_SLUG_MAX)
}

export function roleLabel(slug: string): string {
  if (slug === OTHER_ROLE_SLUG) return "Other"
  return slug
    .split("-")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join("-")
}

/**
 * Assign chart slots (1..8) to the given role slugs.
 *
 * Known roles keep their reserved slot so a role's color never changes between
 * renders or sessions ("color follows the entity"). Unknown roles fill the
 * remaining free slots in alphabetical order. Roles that don't fit map to
 * slot 0 (fold into "other").
 */
export function assignRoleSlots(slugs: Iterable<string>): Map<string, number> {
  const unique = Array.from(new Set(Array.from(slugs).filter((s) => s && s !== OTHER_ROLE_SLUG)))
  const out = new Map<string, number>()
  const usedSlots = new Set<number>()

  for (const slug of unique) {
    const slot = KNOWN_ROLE_SLOTS.get(slug)
    if (slot !== undefined) {
      out.set(slug, slot)
      usedSlots.add(slot)
    }
  }

  const unknown = unique.filter((slug) => !out.has(slug)).sort((a, b) => a.localeCompare(b))
  let nextSlot = 1
  for (const slug of unknown) {
    while (nextSlot <= ROLE_SLOT_COUNT && usedSlots.has(nextSlot)) nextSlot++
    if (nextSlot > ROLE_SLOT_COUNT) {
      out.set(slug, 0)
      continue
    }
    out.set(slug, nextSlot)
    usedSlots.add(nextSlot)
  }

  return out
}
