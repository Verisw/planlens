import { describe, expect, it } from "vitest";
import { mergeAreas, removeArea, renameArea } from "../src/engine/areaStore.js";
import { type Attachment, areaBase, type CardLayout, layOutCards } from "../src/engine/areas.js";
import { addDeadEnd } from "../src/engine/deadEnds.js";
import { type AreaEvent, readJournal } from "../src/engine/journal.js";
import { withoutText } from "../src/engine/memoryPurge.js";
import { setRule } from "../src/engine/ruleStore.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { examplesOf } from "./support/examples.js";
import { createProject } from "./support/project.js";

type Plan = Array<{ id: string; expectedFiles: string[] }>;

const rule = (id: string, ...paths: string[]): Attachment => ({ kind: "rule", id, paths });

const layOut = (
  attachments: Attachment[],
  files: string[],
  milestones: Plan = [],
  areaEvents: AreaEvent[] = [],
): CardLayout => layOutCards({ attachments, files, milestones, areaEvents });

/** Name of each card and the rules on it. */
const cards = ({ areas }: CardLayout) =>
  Object.fromEntries(areas.map((area) => [area.name, area.attached.rules]));

const SCRIPTS = ["crawl.py", "clean.py", "report.py", "upload.py"];
const PACKAGES = [
  "packages/api/src/server.ts",
  "packages/api/src/routes.ts",
  "packages/web/src/app.ts",
  "packages/web/src/page.ts",
  "packages/cli/index.ts",
  "README.md",
];

describe("cards for parts of the project that no milestone covers", () => {
  it("grows a card per script or folder, and none for what concerns the whole project", () => {
    const flat = layOut([rule("a", "crawl.py"), rule("b", "crawl.py", "clean.py")], SCRIPTS);
    expect(cards(flat)).toEqual({ "crawl.py": ["a", "b"] });
    expect(flat.areas[0]).toMatchObject({ paths: ["crawl.py"], isNamed: false });
    expect(flat.areas[0]?.id).toMatch(/^auto:/);

    const several = layOut(
      [
        rule("api", "packages/api/src/server.ts"),
        rule("web", "packages/web/src"),
        rule("web-glob", "packages/web/src/**/*.ts"),
        rule("gone", "tools/old.sh"),
      ],
      PACKAGES,
    );
    expect(cards(several)).toEqual({
      "packages/api/src": ["api"],
      "packages/web/src": ["web", "web-glob"],
      tools: ["gone"],
    });
    // Without git there is no list of files.
    const plain = layOut(
      [rule("a", "src/pay"), rule("b", "src/pay/a.ts"), rule("c", "run.sh")],
      [],
    );
    expect(cards(plain)).toEqual({ "run.sh": ["c"], "src/pay": ["a", "b"] });

    const nearlyAllSrc = ["src/a.ts", "src/b.ts", "src/c.ts", "README.md"];
    const wide = layOut(
      [rule("none"), rule("any", "**/*.ts"), rule("src", "src/**"), rule("one", "src/a.ts")],
      nearlyAllSrc,
    );
    expect(wide.areas).toEqual([]);
    expect(wide.project.rules).toEqual(["any", "none", "one", "src"]);
  });

  it("joins a thing with several anchors to cards without enlarging them, in any order", () => {
    const things = [
      rule("api", "packages/api/src/server.ts"),
      rule("web", "packages/web/src/app.ts"),
      rule(
        "both",
        "packages/api/src/routes.ts",
        "packages/web/src/page.ts",
        "packages/cli/index.ts",
      ),
      rule("chain-1", "d/x", "e/x"),
      rule("chain-2", "e/x", "f/x"),
      rule("chain-3", "f/x", "g/x"),
    ];
    const layout = layOut(things, PACKAGES);
    expect(cards(layout)).toEqual({
      "d + e": ["chain-1", "chain-2"],
      "f + g": ["chain-3"],
      "packages/api/src": ["api", "both"],
      "packages/web/src": ["both", "web"],
    });
    expect(layout.areas.map((area) => area.paths.length)).toEqual([2, 2, 1, 1]);
    expect(layOut([...things].reverse(), [...PACKAGES].reverse())).toEqual(layout);
  });

  it("hangs things on the milestones that cover them, and on cards once the plan is replaced", () => {
    const things: Attachment[] = [
      rule("covered", "packages/api/src/server.ts"),
      rule("half", "packages/api/src/server.ts", "packages/web/src/app.ts"),
      rule("planned", "tools/new.ts"),
      rule("not-there-yet", "packages/api/src/later.ts"),
      { kind: "example", id: "made-for", paths: ["packages/cli/index.ts"], nodeId: "m1" },
      { kind: "deadEnd", id: "old-node", paths: ["packages/web/src/app.ts"], nodeId: "gone" },
    ];
    const layout = layOut(things, PACKAGES, [
      { id: "m1", expectedFiles: ["packages/api/**"] },
      { id: "m2", expectedFiles: ["./tools/new.ts", "packages/api/src/server.ts"] },
    ]);
    expect(layout.milestones.get("m1")).toMatchObject({
      rules: ["covered", "not-there-yet"],
      examples: ["made-for"],
    });
    expect(layout.milestones.get("m2")?.rules).toEqual(["covered", "planned"]);
    expect(layout.areas.map((area) => area.attached.deadEnds)).toEqual([["old-node"]]);
    expect(cards(layout)).toEqual({ "packages/web/src": ["half"] });

    const replaced = layOut(things, PACKAGES, [{ id: "m9", expectedFiles: ["README.md"] }]);
    expect(replaced.areas.map((area) => area.name)).toEqual([
      "packages/api/src",
      "packages/cli",
      "packages/web/src",
      "tools",
    ]);
  });

  it("hangs on a milestone only what lies inside of its files", () => {
    const files = ["src/pay/a.ts", "src/b.ts", "docs/c.md", "docs/d.md", "docs/e.md"];
    const table: Array<[path: string, planned: string, isInside: boolean]> = [
      ["src/pay/a.ts", "src/pay/a.ts", true],
      ["src/pay/a.ts", "src/**/*.ts", true],
      ["src/pay", "src/pay/**", true],
      ["src/pay/", "./src/pay", true],
      ["src/pay/**", "src/**", true],
      ["src/pay/**/*.ts", "src/**/*.ts", true],
      ["src/**", "src/pay/**", false],
      ["src/pay", "src/pay/a.ts", false],
      ["src/pay/**", "src/pay/*", false],
      ["src/**/*.ts", "src/pay/**", false],
      ["src/pay/**", "src/pay/**/*.ts", false],
    ];
    for (const [path, planned, isInside] of table) {
      const plan = [{ id: "m", expectedFiles: [planned] }];
      const layout = layOut([rule("r", path)], files, plan);
      const held = [layout.milestones.get("m")?.rules, Object.values(cards(layout))];
      // What reaches further stays where its result can be seen.
      expect(held, `${path} in ${planned}`).toEqual(isInside ? [["r"], []] : [[], [["r"]]]);
    }
  });

  it("lays out ten thousand files and a hundred patterns quickly", () => {
    const files = Array.from({ length: 10_000 }, (_, i) => `src/m${i % 50}/f${i}.ts`);
    const things = Array.from({ length: 100 }, (_, i) => rule(`r${i}`, `src/m${i}/**/*.ts`));
    const started = Date.now();
    layOut(things, files, [{ id: "m", expectedFiles: ["src/m1/**"] }]);
    // About 100 ms alone; compiling the patterns for every file would take many seconds.
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("keeps everything on the right card through rename, merge and remove", () => {
    const project = createProject();
    try {
      const { dir } = project;
      const before = [
        rule("api", "packages/api/src/server.ts"),
        rule("web", "packages/web/src/app.ts"),
        rule("cli", "packages/cli/index.ts"),
      ];
      const later = [...before, rule("api-new", "packages/api/src/added.ts")];
      const now = (things = later) => {
        const events = readJournal(dir).events.filter((event) => event.kind === "area");
        return layOut(things, PACKAGES, [], events);
      };
      const card = (name: string) => {
        const found = now(before).areas.find((area) => area.name === name)!;
        return { id: found.id, base: found.base };
      };

      const grown = card("packages/api/src");
      const layout = now(before);
      renameArea(dir, layout, { ...grown, name: " 接口 " });
      expect(cards(now())).toMatchObject({ 接口: ["api", "api-new"] });
      // Somebody who still sees the card as it was gets nothing written.
      expect(() => renameArea(dir, layout, { ...grown, name: "again" })).toThrow("stale-base");

      const named = card("接口");
      renameArea(dir, now(before), { ...named, name: "API" });
      expect(() => renameArea(dir, now(before), { ...named, name: "x" })).toThrow("stale-base");
      expect(card("API").id).toBe(named.id);

      const items = [card("API"), card("packages/web/src")];
      mergeAreas(dir, now(before), { items });
      expect(cards(now())).toEqual({ API: ["api", "api-new", "web"], "packages/cli": ["cli"] });
      mergeAreas(dir, now(before), { items: [card("packages/cli"), card("API")], name: "All" });
      expect(cards(now())).toEqual({ All: ["api", "api-new", "cli", "web"] });

      removeArea(dir, now(before), card("All"));
      expect(cards(now())).toEqual({
        "packages/api/src": ["api", "api-new"],
        "packages/cli": ["cli"],
        "packages/web/src": ["web"],
      });

      const cli = card("packages/cli");
      const refused = (work: () => unknown) => expect(work);
      refused(() => renameArea(dir, now(), { ...cli, name: "  " })).toThrow("empty");
      refused(() => renameArea(dir, now(), { ...cli, name: "长".repeat(61) })).toThrow("too-long");
      refused(() => mergeAreas(dir, now(), { items: [cli, cli] })).toThrow("empty");
      refused(() => removeArea(dir, now(), cli)).toThrow("unknown");

      const { entries, events } = readJournal(dir);
      expect(entries).toEqual([]);
      const record = events.find((event) => event.kind === "area")!;
      expect(withoutText(record, "-")).toMatchObject({
        name: "-",
        paths: ["packages/api/src/**"],
      });
    } finally {
      project.remove();
    }
  });

  it("never loses a card because another one gets a name, and takes in what comes later", async () => {
    const project = createProject();
    const { dir, write } = project;
    try {
      const folders = ["api/src", "api/src/billing", "api/src/auth", "web/src", "docs", "ops"];
      for (const folder of folders) for (const i of [1, 2, 3]) write(`${folder}/f${i}.ts`, "1");
      const on: Record<string, string[]> = {};
      /** Writes something down and expects it on the card of that name. */
      const add = (card: string, kind: Attachment["kind"], ...paths: string[]) => {
        const text = `${kind} ${paths}`;
        const id =
          kind === "rule"
            ? setRule(dir, { text, paths, source: "human" }, { locale: "en" }).rule.ruleId
            : kind === "example"
              ? examplesOf(dir).propose(text, { paths }).exampleId
              : addDeadEnd(dir, { text, reason: "x", files: paths, source: "agent" }).event.id;
        on[card] = [...(on[card] ?? []), id].sort();
        return id;
      };
      const look = async () => {
        const { cards } = await loadWorkspaceSnapshot(dir);
        const held = cards.areas.map(({ name, attached }) => [
          name,
          Object.values(attached).flat().sort(),
        ]);
        const pick = (name: string) => {
          const { id, base, paths } = cards.areas.find((area) => area.name === name)!;
          return { id, base, paths };
        };
        return { cards, held: Object.fromEntries(held), pick };
      };

      add("api", "rule", "api/**");
      add("api", "example", "api/**");
      add("api/src/billing", "example", "api/src/billing/**");
      add("api/src/auth", "deadEnd", "api/src/auth/f1.ts");
      add("web/src", "rule", "web/src");
      on["web/src"]!.push(add("api/src/auth", "rule", "web/src/f1.ts", "api/src/auth/f2.ts"));
      on["web/src"]!.sort();
      const before = await look();
      expect(before.held).toEqual(on);

      for (const name of Object.keys(on)) {
        const card = before.pick(name);
        const { areaId } = renameArea(dir, before.cards, { ...card, name: "Mine" });
        const { [name]: own, ...others } = on;
        expect((await look()).held, name).toEqual({ ...others, Mine: own });
        removeArea(dir, before.cards, { id: areaId, base: areaBase("Mine", card.paths) });
      }

      renameArea(dir, before.cards, { ...before.pick("api"), name: "API" });
      on.API = on.api!;
      delete on.api;
      add("API", "rule", "api/src/jobs/new.ts");
      add("API", "example", "api/src/jobs/**");
      add("API", "deadEnd", "api/f9.ts");
      add("api/src/billing", "rule", "api/src/billing/f2.ts");
      const named = await look();
      expect(named.held).toEqual(on);

      // Neither another name nor putting two together moves what came in meanwhile.
      renameArea(dir, named.cards, { ...named.pick("API"), name: "Server" });
      const { cards, pick } = await look();
      mergeAreas(dir, cards, { items: [pick("Server"), pick("web/src")] });
      const { API, "web/src": web, ...others } = on;
      const all = Array.from(new Set([...API!, ...web!])).sort();
      expect((await look()).held).toEqual({ ...others, Server: all });
    } finally {
      project.remove();
    }
  });
});
