/* planlens-ignore-file */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AddedLine } from "./gitInspector.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import { redactSecrets } from "./secretPatterns.js";

export interface HonestyFinding {
  path: string;
  line: number;
  marker: string;
  snippet: string;
}

interface MarkerRule {
  marker: string;
  pattern: RegExp;
}

const TEST_DIR_RE = /(^|\/)(test|tests|__tests__)\//;
const TEST_EXT_RE = /\.(test|spec|stories)\.[cm]?[jt]sx?$/;
const DOC_EXT_RE = /\.(md|mdx|txt|rst)$/i;

const MARKER_RULES: readonly MarkerRule[] = [
  { marker: "TODO", pattern: /\bTODO\b/ },
  { marker: "FIXME", pattern: /\bFIXME\b/ },
  { marker: "PLACEHOLDER", pattern: /\bPLACEHOLDER\b/ },
  { marker: "NotImplementedError", pattern: /\bNotImplementedError\b/ },
  { marker: "not implemented", pattern: /\bnot\s+implemented\b/i },
  {
    marker: "mock",
    pattern: /(?:\b(?:mock|Mock)[A-Z_]\w*|\bMOCK_[A-Z0-9_]*|\bmock\b|\bMock\b|\bMOCK\b)/,
  },
  {
    marker: "stub",
    pattern: /(?:\b(?:stub|Stub)[A-Z_]\w*|\bSTUB_[A-Z0-9_]*|\bstub\b|\bStub\b|\bSTUB\b)/,
  },
  {
    marker: "fake",
    pattern: /(?:\b(?:fake|Fake)[A-Z_]\w*|\bFAKE_[A-Z0-9_]*)/,
  },
  {
    marker: "empty-catch",
    pattern: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/,
  },
];

const TEST_SKIP_RULE: MarkerRule = {
  marker: "skipped-test",
  pattern:
    /(?:\b(?:it|test|describe)\.skip\s*\(|\b(?:xit|xtest|xdescribe)\s*\(|@pytest\.mark\.skip|\bpytest\.skip\s*\()/,
};

const MAX_SNIPPET_LENGTH = 200;
/** Of a line without end, such as minified code, the rest is never shown. */
const MAX_LINE_LENGTH = 4_000;

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

export function isTestFile(filePath: string): boolean {
  const normalized = normalizePath(filePath);
  return TEST_DIR_RE.test(normalized) || TEST_EXT_RE.test(normalized);
}

/** `hide` masks a line before it is cut: half a secret is no longer recognised. */
export function scanAddedLinesForFindings(
  filePath: string,
  lines: Array<{ line: number; text: string }>,
  hide: (text: string) => string = (text) => text,
): HonestyFinding[] {
  const normalized = normalizePath(filePath);
  if (DOC_EXT_RE.test(normalized)) {
    return [];
  }

  const snippetOf = (text: string) =>
    hide(text.trim().slice(0, MAX_LINE_LENGTH)).slice(0, MAX_SNIPPET_LENGTH);
  const testFile = isTestFile(normalized);
  const findings: HonestyFinding[] = [];
  for (const entry of lines) {
    if (entry.text.includes("planlens-ignore")) {
      continue;
    }
    if (testFile) {
      if (TEST_SKIP_RULE.pattern.test(entry.text)) {
        findings.push({
          path: normalized,
          line: entry.line,
          marker: TEST_SKIP_RULE.marker,
          snippet: snippetOf(entry.text),
        });
      }
      continue;
    }

    const matchedMarkers: string[] = [];
    for (const rule of MARKER_RULES) {
      if (rule.pattern.test(entry.text)) {
        matchedMarkers.push(rule.marker);
      }
    }
    if (matchedMarkers.length > 0) {
      findings.push({
        path: normalized,
        line: entry.line,
        marker: matchedMarkers.join(", "),
        snippet: snippetOf(entry.text),
      });
    }
  }
  return findings;
}

async function hasIgnoreFilePragma(cwd: string, relPath: string): Promise<boolean> {
  try {
    const content = await readFile(path.join(cwd, relPath), "utf8");
    return content.slice(0, 512).includes("planlens-ignore-file");
  } catch {
    return false;
  }
}

export async function scanChangedFiles(
  cwd: string,
  added: ReadonlyMap<string, AddedLine[]>,
): Promise<HonestyFinding[]> {
  const allFindings: HonestyFinding[] = [];
  const hide = (text: string) => redactSecrets(maskKnownSecrets(cwd, text));

  for (const [file, lines] of added) {
    if (DOC_EXT_RE.test(normalizePath(file))) continue;
    if (await hasIgnoreFilePragma(cwd, file)) continue;

    allFindings.push(...scanAddedLinesForFindings(file, lines, hide));
  }

  return allFindings;
}
