import { describe, expect, it } from "vitest";
import { createDemoSnapshot } from "../src/engine/demoData.js";
import {
  buildNodeDispatchPrompt,
  buildRequirementPrompt,
  buildSynthesizeBlueprintPrompt,
  inferRequirementRelation,
  listAvailableRunners,
} from "../src/engine/runners.js";
import {
  DEMO_DEFAULT_GENERAL_NOTES_EN,
  DEMO_ZH_OVERLAY,
  getDemoAssumptionStatement,
  getDemoBlueprintTitle,
  getDemoEdgeLabel,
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

    expect(DEMO_ZH_OVERLAY.blueprintTitlesByEn[snapshot.blueprint.title]).toBeTruthy();
    expect(getDemoBlueprintTitle(snapshot.blueprint.title, true, "zh")).toBe(
      DEMO_ZH_OVERLAY.blueprintTitle,
    );
    expect(getDemoBlueprintTitle(snapshot.blueprint.title, false, "zh")).toBe(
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

    const reqPrompt = buildRequirementPrompt({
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
    expect(cjkRe.test(reqPrompt)).toBe(false);

    const dispatchPrompt = buildNodeDispatchPrompt({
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
    expect(cjkRe.test(dispatchPrompt)).toBe(false);

    const synthPrompt = buildSynthesizeBlueprintPrompt({
      cwd: "/tmp/sample-app",
      blueprint,
      changedFiles: ["src/auth.ts"],
      headSha: "def5678",
      baseRef: "abc1234",
      locale: "en",
    });
    expect(cjkRe.test(synthPrompt)).toBe(false);
  });
});
