import type { DashboardPart, DashboardView } from "../../src/widgets/contracts";

// null: a part this page doesn't know how to draw.
export type ScreenPart = DashboardView | null;

// Which parts to ask for when the period changes: the ones the model asked for,
// as it sent them. A host that didn't pass the arguments on leaves only what is
// on the screen, which is the same list without its limits.
export function partsToAskFor(input: Record<string, unknown> | null, shown: ScreenPart[]): DashboardPart[] {
  if (Array.isArray(input?.parts) && input.parts.length > 0) return input.parts as DashboardPart[];
  return shown.flatMap((part) => (part === null ? [] : [part.type === "kpi" ? { type: "kpi" as const } : ({ type: part.type, show: part.show } as DashboardPart)]));
}
