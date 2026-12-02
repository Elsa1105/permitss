/**
 * Selectable "Description of Work" and "Type of Hazard" options for the
 * Lifting and Hazardous Work permits (24 Nov 2026 meeting: pick from a list
 * instead of typing; "Others" stays available).
 *
 * Edit the arrays below to change what applicants can pick. The chosen
 * options are stored as "A; B; C" in the existing description /
 * other_hazard_text columns, so no database change is needed.
 */

// FINAL: supplied by Ismail Siraji (FOI), 25 Nov 2026.
export const LIFTING_DESCRIPTIONS = [
  "Loading & unloading from/to trailers",
  "Lifting/shifting of wire drums & slings",
  "Anchor & anchor chain lifting and bundling",
  "Loading and unloading steel plates, pipes and structural materials",
  "Loading and unloading materials from containers",
] as const;

export const LIFTING_HAZARDS = [
  "Falling objects",
  "Struck-by moving loads",
  "Crushing, trapping and caught-between loads",
  "Crane boom collapse",
  "Mechanical failure",
] as const;

// DRAFT: FOI has not sent the final Hazardous Work lists yet. Description of
// Work mirrors the six agreed work types; hazards are a starting point.
// Replace with the final list once FOI confirms.
export const HAZARDOUS_DESCRIPTIONS = [
  "Spray painting",
  "Chemical cleaning",
  "Bunkering operation",
  "Ballasting / de-ballasting",
  "Grit blasting",
  "Pipe / valve dismantling and pressure testing",
] as const;

export const HAZARDOUS_HAZARDS = [
  "Fire",
  "Explosion",
  "Toxic gas / fume exposure",
  "Chemical exposure",
  "Drowning / man overboard",
  "Slips, trips and falls",
  "Oil / chemical spill",
] as const;

export const SELECTION_SEPARATOR = "; ";

export function joinSelection(picked: readonly string[], other: string) {
  return [...picked, other.trim()].filter(Boolean).join(SELECTION_SEPARATOR);
}

/** Inverse of joinSelection: known options -> picked, the rest -> other. */
export function splitSelection(text: string | null | undefined, options: readonly string[]) {
  const parts = (text ?? "").split(SELECTION_SEPARATOR).map((p) => p.trim()).filter(Boolean);
  const picked = parts.filter((p) => options.includes(p));
  const other = parts.filter((p) => !options.includes(p)).join(SELECTION_SEPARATOR);
  return { picked, other };
}
