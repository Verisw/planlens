import {
  AreaProblem,
  type AreaProblemCode,
  type AreaTarget,
  mergeAreas,
  removeArea,
  renameArea,
} from "../engine/areaStore.js";
import type { CardLayout } from "../engine/areas.js";
import { type Answer, BadField, fieldsOf, refuse } from "./ruleTable.js";

const STATUS: Partial<Record<AreaProblemCode, number>> = {
  unknown: 404,
  empty: 400,
  "too-long": 400,
};

function targetOf(raw: unknown): AreaTarget {
  const fields = fieldsOf(raw);
  return { id: fields.text("id") ?? "", base: fields.text("base") ?? "" };
}

function apply(cwd: string, layout: Pick<CardLayout, "areas">, submitted: unknown): void {
  const body = fieldsOf(submitted);
  const name = body.text("name");
  switch (body.text("action")) {
    case "rename":
      renameArea(cwd, layout, { ...targetOf(submitted), name: name ?? "" });
      return;
    case "merge":
      mergeAreas(cwd, layout, { items: body.items("items").map(targetOf), name });
      return;
    case "remove":
      removeArea(cwd, layout, targetOf(submitted));
      return;
    default:
      throw new BadField("action must be one of: rename, merge, remove");
  }
}

/**
 * What the owner does with the cards that no milestone covers; `layout` is how they are now.
 * Returns nothing when it is done. Refusals carry a `code` the page explains.
 */
export function changeArea(
  cwd: string,
  layout: Pick<CardLayout, "areas">,
  submitted: unknown,
): Answer | undefined {
  try {
    apply(cwd, layout, submitted);
    return undefined;
  } catch (error) {
    if (error instanceof BadField) return refuse(400, error.message);
    if (!(error instanceof AreaProblem)) throw error;
    const { code, detail, message } = error;
    return { status: STATUS[code] ?? 409, body: { error: message, code, detail } };
  }
}
