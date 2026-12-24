import { describe, expect, it } from "vitest";
import { createDemoSnapshot } from "../src/engine/demoData.js";
import { FINDING_TEXTS } from "../src/engine/findingTexts.js";
import {
  buildMapPrompt,
  buildNodeDispatchPrompt,
  buildRequirementPrompt,
  inferRequirementRelation,
  listAvailableRunners,
} from "../src/engine/runners.js";
import { planlensCommand } from "../src/engine/selfCommand.js";
import {
  DEMO_DEFAULT_GENERAL_NOTES_EN,
  DEMO_ZH_OVERLAY,
  getDemoAssumptionStatement,
  getDemoBlueprintText,
  getDemoEdgeLabel,
  getDemoExamples,
  getDemoGeneralNotes,
  getDemoNodeSummary,
  getDemoNodeTitle,
  getDemoOptionLabel,
  MESSAGES,
  resolveInitialLocale,
} from "../ui/src/i18n.js";

describe("i18n", () => {
  it("keeps exact key parity and non-empty strings across en and zh", () => {
    const enKeys = Object.keys(MESSAGES.en).sort();
    const zhKeys = Object.keys(MESSAGES.zh).sort();
    expect(zhKeys).toEqual(enKeys);

    for (const key of enKeys) {
      const enVal = MESSAGES.en[key as keyof typeof MESSAGES.en];
      const zhVal = MESSAGES.zh[key as keyof typeof MESSAGES.zh];
      expect(typeof enVal).toBe("string");
      expect(typeof zhVal).toBe("string");
      expect(enVal.trim().length, `en.${key} must be non-empty`).toBeGreaterThan(0);
      expect(zhVal.trim().length, `zh.${key} must be non-empty`).toBeGreaterThan(0);
    }
  });

  const allTexts = (locale: "en" | "zh"): string[] => [
    ...Object.values(MESSAGES[locale]),
    ...Object.values(FINDING_TEXTS[locale]).flat(),
  ];

  it("uses no word that only somebody who writes PlanLens would know", () => {
    const inside = /baseRef|verifyCmd|expectedFiles|\bHEAD\b|\b[Dd]iff\b/;
    const words = {
      zh: /兵团|舰队|蓝图|节点|漂移|幻觉|诚信|诚实|验真|落盘|基线|假设|派单|契约|\b[Aa]gent\b/,
      en: /[Ff]leet|[Bb]lueprint|\b[Nn]odes?\b|[Dd]rift|[Hh]onesty|[Hh]allucinat|[Aa]ssumption|\b[Aa]gents?\b/,
    };
    for (const locale of ["zh", "en"] as const) {
      const strange = (text: string) => inside.test(text) || words[locale].test(text);
      expect(allTexts(locale).filter(strange)).toEqual([]);
    }
  });

  it("sends nobody to a button or a place that does not exist", () => {
    for (const locale of ["zh", "en"] as const) {
      const names = new Set(allTexts(locale).map((text) => text.replace(/[\s:：]+$/, "")));
      const quoted = allTexts(locale).flatMap((text) => text.match(/(?<=“)[^”{}]+(?=”)/g) ?? []);
      expect(quoted).not.toEqual([]);
      expect(quoted.filter((name) => !names.has(name))).toEqual([]);
    }
  });

  it("resolves initial locale with query > storage > navigator > en priority", () => {
    expect(
      resolveInitialLocale({
        search: "?lang=zh",
        stored: "en",
        navigatorLanguage: "en-US",
      }),
    ).toBe("zh");
    expect(
      resolveInitialLocale({
        search: "?lang=en",
        stored: "zh",
        navigatorLanguage: "zh-CN",
      }),
    ).toBe("en");
    expect(
      resolveInitialLocale({
        search: "?lang=fr",
        stored: "zh",
        navigatorLanguage: "en-US",
      }),
    ).toBe("zh");
    expect(
      resolveInitialLocale({
        search: "",
        stored: "invalid",
        navigatorLanguage: "zh-TW",
      }),
    ).toBe("zh");
    expect(
      resolveInitialLocale({
        search: "",
        stored: null,
        navigatorLanguage: "ja-JP",
      }),
    ).toBe("en");
    expect(resolveInitialLocale()).toBe("en");
  });

  it("covers every built-in demo string in DEMO_ZH_OVERLAY", () => {
    const snapshot = createDemoSnapshot();

    for (const text of [snapshot.blueprint.title, snapshot.blueprint.goal!]) {
      expect(DEMO_ZH_OVERLAY.blueprintTexts[text]).toBeTruthy();
    }
    expect(getDemoBlueprintText(snapshot.blueprint.title, true, "zh")).toBe(
      DEMO_ZH_OVERLAY.blueprintTitle,
    );
    expect(getDemoBlueprintText(snapshot.blueprint.title, false, "zh")).toBe(
      snapshot.blueprint.title,
    );

    for (const node of snapshot.nodes) {
      const overlay = DEMO_ZH_OVERLAY.nodes[node.id];
      expect(overlay, `missing node overlay for ${node.id}`).toBeDefined();
      expect(overlay.title.trim().length).toBeGreaterThan(0);
      expect(overlay.summary.trim().length).toBeGreaterThan(0);
      expect(getDemoNodeTitle(node.id, node.title, true, "zh")).toBe(overlay.title);
      expect(getDemoNodeSummary(node.id, node.summary, true, "zh")).toBe(overlay.summary);
      expect(getDemoNodeTitle(node.id, node.title, true, "en")).toBe(node.title);

      for (const assumption of node.assumptionStates) {
        const stmt = DEMO_ZH_OVERLAY.assumptions[assumption.id];
        expect(stmt, `missing assumption overlay for ${assumption.id}`).toBeTruthy();
        expect(getDemoAssumptionStatement(assumption.id, assumption.statement, true, "zh")).toBe(
          stmt,
        );

        for (const opt of assumption.options ?? []) {
          const optZh = DEMO_ZH_OVERLAY.options[opt];
          expect(optZh, `missing option overlay for "${opt}"`).toBeTruthy();
          expect(getDemoOptionLabel(opt, true, "zh")).toBe(optZh);
          expect(getDemoOptionLabel(opt, false, "zh")).toBe(opt);
        }
      }
    }

    for (const edge of snapshot.edges) {
      if (!edge.label) continue;
      const edgeZh = DEMO_ZH_OVERLAY.edges[edge.label];
      expect(edgeZh, `missing edge overlay for "${edge.label}"`).toBeTruthy();
      expect(getDemoEdgeLabel(edge.label, true, "zh")).toBe(edgeZh);
      expect(getDemoEdgeLabel(edge.label, true, "en")).toBe(edge.label);
    }

    for (const example of getDemoExamples(snapshot.examples ?? [], true, "zh")) {
      const { title, result, caught, blocked, proposal } = example;
      const explained = [result, caught, blocked, proposal?.result].map((run) => run?.explanation);
      for (const text of [title, proposal?.title, proposal?.quote, ...explained]) {
        if (text) expect(text, `missing example overlay for "${text}"`).toMatch(/[\u4e00-\u9fff]/);
      }
    }

    expect(snapshot.review?.generalNotes).toBe(DEMO_DEFAULT_GENERAL_NOTES_EN);
    expect(getDemoGeneralNotes(snapshot.review?.generalNotes ?? "", true, "zh")).toBe(
      DEMO_ZH_OVERLAY.generalNotes,
    );
    expect(getDemoGeneralNotes("Custom user note", true, "zh")).toBe("Custom user note");
  });

  it("produces zero CJK characters in English backend runners and prompts", () => {
    const cjkRe = /[\u4e00-\u9fff]/;
    const runners = listAvailableRunners(process.cwd(), 1, true, "en");
    for (const r of runners) {
      expect(cjkRe.test(r.label), `EN runner label leaked CJK: ${r.label}`).toBe(false);
      expect(cjkRe.test(r.description), `EN runner desc leaked CJK: ${r.description}`).toBe(false);
    }

    const blueprint = {
      version: "1",
      title: "Sample App",
      goal: "Ship clean features",
      baseRef: "abc1234",
      nodes: [
        {
          id: "n1",
          title: "Auth Service",
          summary: "Handles login and tokens",
          expectedFiles: ["src/auth.ts"],
        },
      ],
      edges: [],
    };
    const rel = inferRequirementRelation(blueprint, {
      title: "Fix token refresh bug",
      expectedOutcome: "Refresh token should rotate cleanly",
      dependsOnNodeIds: [],
      locale: "en",
    });
    expect(cjkRe.test(rel.label)).toBe(false);
    expect(cjkRe.test(rel.rationale)).toBe(false);

    // Prompts quote this checkout's path, which may itself contain CJK folder names.
    const withoutInstallPath = (text: string) => text.replaceAll(planlensCommand(), "planlens");
    const reqPrompt = buildRequirementPrompt({
      projectRoot: "/tmp/sample-app",
      blueprint,
      locale: "en",
      request: {
        id: "req-en-1",
        title: "Add export CSV",
        expectedOutcome: "Export monthly billing rows as CSV",
        dependsOnNodeIds: ["n1"],
        runnerId: "inbox-only",
        runnerLabel: "Inbox Only",
        status: "queued",
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    });
    expect(cjkRe.test(withoutInstallPath(reqPrompt))).toBe(false);

    const dispatchPrompt = buildNodeDispatchPrompt({
      projectRoot: "/tmp/sample-app",
      blueprint,
      locale: "en",
      node: {
        id: "n1",
        title: "Auth Service",
        summary: "Handles login and tokens",
        expectedFiles: ["src/auth.ts"],
        verifyCmd: "npm test",
      },
    });
    expect(cjkRe.test(withoutInstallPath(dispatchPrompt))).toBe(false);

    const mapPrompt = buildMapPrompt({
      projectRoot: "/tmp/sample-app",
      headSha: "def5678",
      nodes: blueprint.nodes,
      locale: "en",
    });
    expect(cjkRe.test(withoutInstallPath(mapPrompt))).toBe(false);
  });
});
