/**
 * Which plans were saved in this browser. The server never lists saved plans:
 * they can contain amounts and holdings, and the site has no accounts. A plan
 * can still be opened by anyone who is given its link.
 */
const KEY = "pieradar.savedPlans";
export const MAX_SAVED = 50;
export const PLAN_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function savedPlanIds(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && PLAN_ID.test(x)).slice(0, MAX_SAVED) : [];
  } catch {
    return [];
  }
}

/** False when this browser doesn't allow storage, so the plan won't be listed later. */
export function rememberPlan(id: string): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify([id, ...savedPlanIds().filter((x) => x !== id)].slice(0, MAX_SAVED)));
    return true;
  } catch {
    return false;
  }
}
