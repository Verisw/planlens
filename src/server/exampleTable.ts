import { describeProblem, ExampleProblem, readExampleInput } from "../engine/exampleCheck.js";
import { type ExampleState, loadResults, resultKey } from "../engine/exampleResults.js";
import type { ExampleItem } from "../engine/exampleRunner.js";
import {
  changeExample,
  confirmExamples,
  dropExample,
  loadExamples,
  proposeExamples,
  setManualOnly,
} from "../engine/exampleStore.js";
import { type Example, findExample } from "../engine/examples.js";
import { type ExampleView, loadExampleViews } from "../engine/exampleViews.js";
import { maskKnownSecrets } from "../engine/knownSecrets.js";
import { listWordings } from "../engine/queuedChecks.js";
import { loadBlueprintFromDisk } from "../engine/workspace.js";

export interface ExampleTable {
  /** Without those the owner took away. */
  examples: ExampleView[];
  /** Files that cannot be read, so the table may be incomplete. */
  warnings: string[];
}

export interface ExampleOptions {
  locale: "zh" | "en";
  planPath?: string;
  isReadonly?: boolean;
}

export interface ExampleAnswer {
  status: number;
  body: unknown;
  /** What to run without making the answer wait: what was just confirmed or set. */
  toRun?: ExampleItem[];
  /** What the owner asked to run; the answer comes when that is over. */
  asked?: ExampleItem[];
}

export async function loadExampleTable(
  cwd: string,
  options: ExampleOptions,
): Promise<ExampleTable> {
  const { views, warnings } = await loadExampleViews(cwd, options);
  return { examples: views, warnings };
}

class BadField extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function textOf(fields: Record<string, unknown>, name: string): string | undefined {
  const value = fields[name];
  if (value === undefined || typeof value === "string") return value;
  throw new BadField(`${name} must be a string`);
}

const targetOf = (fields: Record<string, unknown>) => ({
  id: textOf(fields, "id") ?? "",
  base: textOf(fields, "base"),
});

const inForce = (examples: Example[]): ExampleItem[] =>
  examples.map((example) => ({ example, version: example.current }));

const describeSame = ({ label, current }: Example, locale: "zh" | "en"): string =>
  locale === "zh" ? `${label}「${current.title}」` : `${label} "${current.title}"`;

/** A new example or the next wording of one; what the owner writes is in force at once. */
function set(
  cwd: string,
  { action, id, base, nodeId, ...content }: Record<string, unknown>,
  { locale, planPath }: ExampleOptions,
): Example {
  const source = "human" as const;
  if (id !== undefined) {
    // `nodeId` only makes sense for a new one, so here it is refused like any unknown field.
    const input = readExampleInput(cwd, nodeId === undefined ? content : { ...content, nodeId });
    const target = targetOf({ id, base });
    return changeExample(cwd, { ...input, ...target, source }, { planPath });
  }
  const input = readExampleInput(cwd, content);
  let about: { nodeId: string; title: string; expectedFiles: string[] } | undefined;
  if (nodeId !== undefined) {
    const { nodes } = loadBlueprintFromDisk(cwd, planPath);
    const node = nodes.find((entry) => entry.id === nodeId);
    if (!node) throw new ExampleProblem("unknown", String(nodeId));
    about = { nodeId: node.id, title: node.title, expectedFiles: node.expectedFiles };
  }
  const [added] = proposeExamples(cwd, [{ ...input, about, source }], { planPath });
  const { example, isNew } = added!;
  if (!isNew) throw new ExampleProblem("unchanged", describeSame(example, locale));
  return example;
}

/** Without ids: what has no result for the code as it is, unless running it changes something. */
async function listAsked(
  cwd: string,
  ids: unknown,
  options: ExampleOptions,
): Promise<ExampleItem[]> {
  const { examples } = loadExamples(cwd);
  if (ids !== undefined) {
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
      throw new BadField("ids must be an array of strings");
    }
    return ids.flatMap((id) => {
      const example = findExample(examples, id);
      if (!example || example.isRetired) throw new ExampleProblem("unknown", id);
      return listWordings(example);
    });
  }
  const { views } = await loadExampleViews(cwd, options);
  const isBehind = ({ state, isEarlier }: ExampleState): boolean =>
    state === "changed" || state === "not-run" || isEarlier === true;
  const results = loadResults(cwd);
  return views.flatMap((view) => {
    const example = findExample(examples, view.exampleId)!;
    return listWordings(example).filter(({ version }) => {
      const shown = version === example.current ? view : view.proposal!;
      const { writes, touches } = results.get(resultKey(version)) ?? {};
      return isBehind(shown) && !writes?.length && !touches?.length;
    });
  });
}

const STATUS: Partial<Record<ExampleProblem["code"], number>> = {
  unknown: 404,
  "unknown-rule": 400,
  "bad-value": 400,
  "unknown-field": 400,
  "run-or-serve": 400,
  "wrong-kind": 400,
  "bad-request-path": 400,
  "says-nothing": 400,
  "too-long": 400,
  "bad-path": 400,
  secret: 400,
};

const refuse = (status: number, error: string): ExampleAnswer => ({ status, body: { error } });

/** What the owner does with examples on the page. Refusals carry a `code` the page explains. */
export async function changeExampleTable(
  cwd: string,
  body: unknown,
  options: ExampleOptions,
): Promise<ExampleAnswer> {
  const { locale, planPath } = options;
  const answer = async (
    rest: Pick<ExampleAnswer, "toRun" | "asked"> = {},
  ): Promise<ExampleAnswer> => ({
    status: 200,
    body: await loadExampleTable(cwd, options),
    ...rest,
  });
  try {
    if (!isObject(body)) throw new BadField("Invalid request payload: expected object");
    switch (body.action) {
      case "set":
        return answer({ toRun: inForce([set(cwd, body, options)]) });
      case "confirm": {
        const { items } = body;
        if (!Array.isArray(items) || items.length === 0 || !items.every(isObject)) {
          throw new BadField("items must be a non-empty array of { id, base }");
        }
        const targets = items.map((item) => {
          const { id, base = "" } = targetOf(item);
          return { id, base };
        });
        return answer({ toRun: inForce(confirmExamples(cwd, targets, { planPath })) });
      }
      case "drop": {
        const what = textOf(body, "what");
        if (what !== "proposal" && what !== "example") {
          throw new BadField('what must be "proposal" or "example"');
        }
        const reason = textOf(body, "reason");
        dropExample(cwd, {
          ...targetOf(body),
          what,
          reason: reason && maskKnownSecrets(cwd, reason),
          source: "human",
        });
        return answer();
      }
      case "manual-only": {
        const { value } = body;
        if (typeof value !== "boolean") throw new BadField("value must be a boolean");
        setManualOnly(cwd, { ...targetOf(body), value });
        return answer();
      }
      case "run":
        return { status: 200, body: null, asked: await listAsked(cwd, body.ids, options) };
      default:
        return refuse(400, "action must be one of: set, confirm, drop, manual-only, run");
    }
  } catch (error) {
    if (error instanceof BadField) return refuse(400, error.message);
    if (!(error instanceof ExampleProblem)) throw error;
    const { code, detail } = error;
    const message = describeProblem(error, locale);
    return { status: STATUS[code] ?? 409, body: { error: message, code, detail } };
  }
}
