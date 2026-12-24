import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  compare,
  contentIdOf,
  describeDifference,
  describeHint,
  describeProblem,
  type ExampleCheck,
  type ExampleProblem,
  type Expectation,
  findReason,
  listHints,
  listVariables,
  readExampleInput,
  showsResult,
} from "../src/engine/exampleCheck.js";

// Looks like ordinary words, so only the value lookup can catch it.
const KNOWN = "blue-river-morning-tea";
const RANDOM = "a1B2c3D4e5F6g7H8i9J0";
const LOCALES = ["zh", "en"] as const;

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "planlens-example-"));
  writeFileSync(path.join(dir, ".env"), `SHOP_TOKEN=${KNOWN}\n`);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const command = (extra: object = {}) => ({
  title: "Exports orders",
  run: "node cli.js export",
  ...extra,
});
const service = (request: object = {}, extra: object = {}) => ({
  title: "Needs a login",
  serve: "node server.js",
  request: { path: "/api/orders", ...request },
  ...extra,
});
const read = (input: unknown) => readExampleInput(dir, input);
const refusal = (input: unknown): ExampleProblem | undefined => {
  try {
    read(input);
    return undefined;
  } catch (error) {
    return error as ExampleProblem;
  }
};

describe("reading an example", () => {
  it("keeps what was written", () => {
    const expected = { equals: "", exitCode: 3, stderr: ["no orders"] };
    expect(
      read(
        command({
          prepare: "npm run build",
          input: "1\n",
          timeoutSec: 600,
          expect: expected,
          paths: ["./src/export/**", "src/export/**"],
          rules: ["REQ-004"],
        }),
      ),
    ).toEqual({
      title: "Exports orders",
      check: {
        run: "node cli.js export",
        prepare: "npm run build",
        input: "1\n",
        timeoutSec: 600,
        expect: expected,
      },
      paths: ["src/export/**"],
      rules: ["REQ-004"],
    });
    expect(read(service()).check).toEqual({
      serve: "node server.js",
      request: { method: "GET", path: "/api/orders" },
      expect: {},
    });
  });

  it("refuses what cannot be run, says nothing or would be cut, and names the field", () => {
    const refusals: Array<[what: string, input: unknown, code: string, field?: string]> = [
      ["no object", "node cli.js", "bad-value"],
      ["no title", { run: "node cli.js" }, "bad-value", "title"],
      ["an unknown field", command({ expect: { files: {} } }), "unknown-field", "expect.files"],
      ["a wrong type", command({ expect: { contains: "a" } }), "bad-value", "expect.contains"],
      ["a time out of range", command({ timeoutSec: 601 }), "bad-value", "timeoutSec"],
      ["what cannot be started", command({ prepare: "make\0" }), "bad-value", "prepare"],
      ["neither run nor serve", { title: "x" }, "run-or-serve"],
      ["both run and serve", command({ serve: "node server.js" }), "run-or-serve"],
      ["serve without a request", { title: "x", serve: "node a.js" }, "bad-value", "request"],
      ["another host", service({ path: "//example.com/x" }), "bad-request-path"],
      ["a whole address", service({ path: "http://example.com/x" }), "bad-request-path"],
      ["a line break in the path", service({ path: "/a\nHost: b" }), "bad-request-path"],
      ["a method in lower case", service({ method: "get" }), "bad-value", "request.method"],
      ["an empty list", command({ expect: { contains: [] } }), "says-nothing", "expect.contains"],
      ["an empty text", command({ expect: { excludes: [""] } }), "says-nothing", "expect.excludes"],
      ["only a colour", command({ expect: { contains: ["\u001b[31m"] } }), "says-nothing"],
      ["any object", command({ expect: { json: {} } }), "says-nothing", "expect.json"],
      ["any list", command({ expect: { json: [] } }), "says-nothing", "expect.json"],
      ["a command's status", command({ expect: { status: 200 } }), "wrong-kind", "expect.status"],
      ["a service's exit code", service({}, { expect: { exitCode: 0 } }), "wrong-kind"],
      ["a service's error output", service({}, { expect: { stderr: ["x"] } }), "wrong-kind"],
      ["a long title", command({ title: "x".repeat(121) }), "too-long", "title"],
      ["a long command", command({ prepare: "x".repeat(4_001) }), "too-long", "prepare"],
      [
        "texts that are too long together",
        command({ input: "x".repeat(10_001), expect: { equals: "x".repeat(10_000) } }),
        "too-long",
      ],
      ["31 paths", command({ paths: Array.from({ length: 31 }, (_, i) => `${i}.ts`) }), "bad-path"],
      ["a path outside the project", command({ paths: ["../other/**"] }), "bad-path"],
    ];
    for (const [what, input, code, field = ""] of refusals) {
      const problem = refusal(input);
      expect(problem, what).toMatchObject({ code, detail: expect.stringContaining(field) });
      for (const locale of LOCALES) {
        expect(describeProblem(problem!, locale), what).toContain(problem!.detail);
      }
    }
  });

  it("refuses secrets without repeating them, and says what to write instead", () => {
    const secrets: Array<[input: object, field: string]> = [
      [command({ input: KNOWN }), "input"],
      [command({ run: `gh auth --with ghp_${RANDOM}` }), "run"],
      [service({ body: { key: `sk-proj-${RANDOM}` } }), "request.body.key"],
      [service({ headers: { Cookie: `sid=${RANDOM}` } }), "request.headers.Cookie"],
      [service({ headers: { "X-Auth": RANDOM } }), "request.headers.X-Auth"],
      [service({ path: `/api/orders?key=${RANDOM}` }), "request.path"],
      [command({ run: `curl -H "Authorization: ${RANDOM}" 127.0.0.1:3000` }), "run"],
      [command({ run: `curl -u admin:${RANDOM} 127.0.0.1:3000` }), "run"],
      [command({ prepare: `psql postgres://app:${RANDOM}@db/app` }), "prepare"],
      [command({ run: `API_KEY=${RANDOM} node cli.js sync` }), "run"],
      [service({ body: { refreshToken: RANDOM } }), "request.body.refreshToken"],
    ];
    for (const [input, field] of secrets) {
      const problem = refusal(input);
      expect(problem, field).toMatchObject({ code: "secret", detail: field });
      for (const locale of LOCALES) {
        const text = describeProblem(problem!, locale);
        expect(text).toContain("$NAME");
        expect(text).not.toMatch(new RegExp(`${KNOWN}|${RANDOM}`));
      }
    }
  });

  it("accepts texts of the full length, test passwords and references to the environment", () => {
    const accepted = [
      command({ title: "x".repeat(120), run: "x".repeat(4_000) }),
      command({ input: "x".repeat(10_000), expect: { equals: "x".repeat(10_000) } }),
      command({ paths: Array.from({ length: 30 }, (_, i) => `${i}.ts`) }),
      command({ run: "API_KEY=test-key-1 node cli.js login -u admin:test1234" }),
      command({ expect: { equals: `sha256 ${RANDOM.repeat(3)}` } }),
      service({
        method: "POST",
        path: "/login?next=/a&q=活着",
        body: { password: "wrong-password" },
      }),
      service({ headers: { Authorization: "Bearer expired-token-123" } }),
      service({ headers: { Cookie: "sid=$STAGINGSESSION2026ADMIN" } }),
    ];
    for (const input of accepted) expect(refusal(input)?.message).toBeUndefined();
  });
});

describe("what a check is", () => {
  const idOf = (input: object) => contentIdOf(read(input).check);

  it("has the same identity however it is written", () => {
    const id = idOf(command({ expect: { json: { a: 1, b: [1, 2] } } }));
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    for (const same of [
      command({ title: "Another title", expect: { json: { b: [1, 2], a: 1 } } }),
      command({ timeoutSec: 60, expect: { exitCode: 0, json: { a: 1, b: [1, 2] } } }),
    ]) {
      expect(idOf(same)).toBe(id);
    }
    expect(idOf(service({}, { expect: { status: 200 } }))).toBe(idOf(service({ method: "GET" })));

    for (const other of [
      command({ expect: { json: { a: 1, b: [2, 1] } } }),
      command({ expect: { json: { a: "1", b: [1, 2] } } }),
      command({ prepare: "make", expect: { json: { a: 1, b: [1, 2] } } }),
      command({ timeoutSec: 90, expect: { json: { a: 1, b: [1, 2] } } }),
    ]) {
      expect(idOf(other)).not.toBe(id);
    }
  });

  it("shows a result only when passing means more than that it ran", () => {
    const shows = (input: object) => showsResult(read(input).check);
    for (const expected of [
      { equals: "" },
      { contains: ["a"] },
      { json: null },
      { stderr: ["a"] },
    ]) {
      expect(shows(command({ expect: expected })), JSON.stringify(expected)).toBe(true);
    }
    expect(shows(service({}, { expect: { status: 200 } }))).toBe(true);
    expect(shows(service())).toBe(false);
    for (const expected of [{}, { exitCode: 2 }, { excludes: ["a"] }]) {
      expect(shows(command({ expect: expected })), JSON.stringify(expected)).toBe(false);
    }
    expect(shows(command({ run: "npx vitest run", expect: { contains: ["1 passed"] } }))).toBe(
      false,
    );
  });

  it("draws advice where a pass could mislead", () => {
    const codes = (input: object, buildFolder?: string) =>
      listHints(read({ expect: { equals: "1" }, ...input }).check, { buildFolder }).map(
        (hint) => hint.code,
      );
    expect(codes(command())).toEqual([]);
    expect(codes(command(), "dist")).toEqual(["no-prepare"]);
    expect(codes(command({ prepare: "make" }), "dist")).toEqual([]);
    for (const run of [
      `node cli.js ${"x".repeat(200)}`,
      'node --input-type=module -e "import(1)"',
      "python3 -c 'print(1)'",
    ]) {
      expect(codes(command({ run })), run).toEqual(["indirect"]);
    }
    for (const run of ["npm run export", "yarn export -- -s", "pnpm --dir web run export"]) {
      expect(codes(command({ run })), run).toEqual(["prints-command"]);
    }
    for (const run of ["npm run -s export", "npm run export --silent -- --all", "yarn -s export"]) {
      expect(codes(command({ run })), run).toEqual([]);
    }
    expect(codes(command({ run: "node cli.js; true" }))).toEqual(["hides-exit-code"]);
    // A program that does not even start ends like that as well.
    expect(codes(command({ expect: { equals: "", exitCode: 1 } }))).toEqual(["crash-passes"]);
    expect(codes(command({ expect: { exitCode: 1, stderr: ["No such date"] } }))).toEqual([]);
    expect(codes(command({ expect: {} }))).toEqual(["shows-nothing"]);
    expect(codes(command({ run: "node --test a.test.js" }))).toEqual(["runs-tests"]);
    // The output of a service is not looked at.
    expect(codes(service({}, { serve: "npm run start", expect: { status: 200 } }))).toEqual([]);

    const [hint] = listHints(read(command({ expect: { equals: "1" } })).check, {
      buildFolder: "dist",
    });
    for (const locale of LOCALES) expect(describeHint(hint!, locale)).toContain("dist");
  });
});

it("knows which values a command takes from outside", () => {
  const names = (input: object) =>
    listVariables(read({ expect: { equals: "1" }, ...input }).check).map(
      ({ name, hasDefault }) => `${name}${hasDefault ? "?" : ""}`,
    );
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax is the point
  expect(names(command({ run: 'node cli.js "$API_TOKEN" ${API_URL:-http://localhost}' }))).toEqual([
    "API_TOKEN",
    "API_URL?",
  ]);
  const own = "DAY=1; read -r LINE; for NAME in a b; do echo $DAY $LINE $NAME; done";
  for (const run of [own, "awk '{print $NF}' a.txt > $PLANLENS_TMP/a", "echo $1 $$ $home"]) {
    expect(names(command({ run })), run).toEqual([]);
  }
  const service = { serve: "node s.js --key=$KEY", request: { path: "/" }, prepare: "make $GOAL" };
  expect(names({ title: "s", ...service })).toEqual(["GOAL", "KEY"]);
});

it("finds the line that tells why a program ended", () => {
  const python = `Traceback (most recent call last):
  File "cli.py", line 3, in <module>
    raise KeyError("a")
KeyError: 'a'

During handling of the above exception, another exception occurred:

Traceback (most recent call last):
  File "cli.py", line 5, in <module>
    load()
app.errors.LoadError: no orders\n`;
  const node = `/app/cli.js:2
throw new TypeError("total is missing");
^

TypeError: total is missing
    at Object.<anonymous> (/app/cli.js:2:7) {
  code: 'E_TOTAL'
}

Node.js v22.1.0\n`;
  const cases: Array<[errors: string, output: string, reason: string | undefined]> = [
    [python, "", "app.errors.LoadError: no orders"],
    [node, "", "TypeError: total is missing"],
    [
      "panic: index out of range\n\ngoroutine 1 [running]:\nmain.main()\n",
      "",
      "panic: index out of range",
    ],
    ["warming up\ncli.py: error: unknown date\nsee --help\n", "", "cli.py: error: unknown date"],
    ["no orders\n", "", "no orders"],
    // npm only says that something failed. What it was is in the output of the tests.
    [
      "npm error Test failed.  See above for more details.\n",
      "ok 1 - adds\nAssertionError [ERR_ASSERTION]: 1 == 2\n# fail 1\n",
      "AssertionError [ERR_ASSERTION]: 1 == 2",
    ],
    ["", "all fine\n", undefined],
  ];
  for (const [errors, output, reason] of cases) expect(findReason(errors, output)).toBe(reason);
});

type Seen = Parameters<typeof compare>[1];

const differenceOf = (expected: Expectation, seen: Partial<Seen>) =>
  compare({ run: "node cli.js", expect: expected }, { output: "", exitCode: 0, ...seen });

describe("comparing", () => {
  it("finds the first thing that differs", () => {
    const list = [{ id: 1, tags: ["a"] }, { id: 2 }];
    const cases: Array<[what: string, Expectation, Partial<Seen>, difference: object | null]> = [
      ["white space at the end", { equals: "a\nb" }, { output: "a\nb \n\n" }, null],
      [
        "colours, Windows lines",
        { equals: "a\nb" },
        { output: "\u001b[1;31ma\u001b[0m\r\nb" },
        null,
      ],
      ["nothing", { equals: "" }, { output: "\n" }, null],
      ["something", { equals: "" }, { output: "a\n" }, { kind: "equals", line: 1, actual: "a" }],
      [
        "another line",
        { equals: "a\nb\nc" },
        { output: "a\nx\ny" },
        { kind: "equals", line: 2, expected: "b", actual: "x" },
      ],
      [
        "a missing line",
        { equals: "a\nb" },
        { output: "a\n" },
        { kind: "equals", line: 2, expected: "b" },
      ],
      ["a number of its own", { contains: ["100", "=5"] }, { output: "a=5, 100." }, null],
      [
        "a longer number",
        { contains: ["100"] },
        { output: "ids 4100\nsum 10000\n" },
        { kind: "contains", expected: "100", actual: "ids 4100" },
      ],
      [
        "the same number with decimals",
        { contains: ["sum 100"] },
        { output: "sum 100.50\n" },
        { kind: "contains", expected: "sum 100", actual: "sum 100.50" },
      ],
      // These may just as well be three numbers.
      ["a number in a list", { contains: ["100"] }, { output: "7,100,250" }, null],
      ["nothing unwanted", { excludes: ["100"] }, { output: "10000 100.5" }, null],
      [
        "something unwanted",
        { excludes: ["Li"] },
        { output: "Wang\nLi, 3\n" },
        { kind: "excludes", expected: "Li", actual: "Li, 3" },
      ],
      ["more fields", { json: { a: 1 } }, { output: '{"b":2,"a":1}\n' }, null],
      [
        "a longer list",
        { json: { items: list } },
        { output: JSON.stringify({ items: [...list, { id: 3 }] }) },
        { kind: "json-length", path: "items", expected: 2, actual: 3 },
      ],
      [
        "another value inside",
        { json: { items: list } },
        { output: JSON.stringify({ items: [{ id: 1, tags: ["b"] }, { id: 2 }] }) },
        { kind: "json", path: "items[0].tags[0]", expected: '"a"', actual: '"b"' },
      ],
      [
        "a text instead of a number",
        { json: [1] },
        { output: '["1"]' },
        { kind: "json", path: "[0]", expected: "1", actual: '"1"' },
      ],
      [
        "a missing field",
        { json: { a: null } },
        { output: "{}" },
        { kind: "json", path: "a", expected: "null" },
      ],
      ["no JSON", { json: { a: 1 } }, { output: "Error" }, { kind: "not-json", actual: "Error" }],
      [
        "error output",
        { stderr: ["not found"] },
        { stderr: "denied\n" },
        { kind: "stderr", expected: "not found", actual: "denied\n" },
      ],
      ["the exit code", {}, { exitCode: 1 }, { kind: "exitCode", expected: 0, actual: 1 }],
      [
        "an expected failure",
        { exitCode: 2, stderr: ["bad"] },
        { exitCode: 2, stderr: "bad" },
        null,
      ],
    ];
    for (const [what, expected, seen, difference] of cases) {
      const found = differenceOf(expected, seen);
      expect(found, what).toEqual(difference);
      if (!found) continue;
      const sides = Object.entries(found)
        .filter(([key]) => key === "expected" || key === "actual")
        .map(([, value]) => String(value).trim());
      for (const locale of LOCALES) {
        const text = describeDifference(found, locale);
        for (const side of sides) expect(text, `${what}, ${locale}`).toContain(side);
        expect(text).not.toContain("\n");
      }
    }
  });

  it("reports what came out before the number that came with it", () => {
    const wrong = { output: '{"a":2}', exitCode: 1, stderr: "" };
    const all: Expectation = {
      equals: '{"a":1}',
      json: { a: 1 },
      contains: ["1"],
      excludes: ["2"],
      stderr: ["x"],
    };
    const order: string[] = [];
    for (const field of ["equals", "json", "contains", "excludes", "stderr"] as const) {
      order.push(differenceOf(all, wrong)!.kind);
      delete all[field];
    }
    order.push(differenceOf(all, wrong)!.kind);
    expect(order).toEqual(["equals", "json", "contains", "excludes", "stderr", "exitCode"]);

    const service: ExampleCheck = {
      serve: "node server.js",
      request: { method: "GET", path: "/" },
      expect: { equals: "1" },
    };
    const difference = { kind: "status", expected: 200, actual: 500 };
    expect(compare(service, { output: "Error", status: 500 })).toEqual(difference);
  });

  it("shortens long values without hiding where they differ, nor a space that differs", () => {
    const row = (total: string) => `{${'"id":1,'.repeat(300)}"total":${total}${"9".repeat(500)}}`;
    const long = differenceOf({ equals: row("25") }, { output: row("20") })!;
    for (const locale of LOCALES) {
      const text = describeDifference(long, locale);
      expect(text).toContain('"total\\":25');
      expect(text).toContain('"total\\":20');
      expect(text.length).toBeLessThan(600);
      for (const [equals, output] of [
        ["id  name", "id name"],
        ["1\u202f234", "1 234"],
      ] as const) {
        const shown = describeDifference(differenceOf({ equals }, { output })!, locale);
        const [first, second] = shown.match(/"[^"]*"/g)!;
        expect(first).not.toBe(second);
      }
    }
  });
});

/**
 * What 17 wrong versions of a small lending library printed, and what each of 25 right versions
 * did (153 runs, all alike), collected while the design was reviewed.
 */
const LEDGER_LINE = "2026-03-03,1,押金,10.00\n";
const overdueLine = (book: string) => `1\t王芳\t13800000001\t${book}\t2026-03-31\t6\n`;
const PILOT: Array<{ equals: string; right: string; wrong: Record<string, string> }> = [
  {
    equals: "1\t王芳\t13800000001\t活着\t2026-03-31\t7",
    right: "1\t王芳\t13800000001\t活着\t2026-03-31\t7\n",
    wrong: { counts_mondays: "1\t王芳\t13800000001\t活着\t2026-03-31\t8\n" },
  },
  {
    equals: "导入\t2\n未导入\t0",
    right: "导入\t2\n未导入\t0\n",
    wrong: { split_from_left: "导入\t1\n未导入\t1\n" },
  },
  {
    equals: "2\t平凡的世界\t2\n1\t活着\t1",
    right: "2\t平凡的世界\t2\n1\t活着\t1\n",
    wrong: { counts_same_day: "1\t活着\t3\n2\t平凡的世界\t2\n" },
  },
  {
    equals: "赔款\t20.50\n余额\t29.50",
    right: "赔款\t20.50\n余额\t29.50\n",
    wrong: {
      exact_amount: "赔款\t20.86\n余额\t29.14\n",
      whole_yuan: "赔款\t20.00\n余额\t30.00\n",
    },
  },
  {
    equals: "已还\n留给\t3\t3\t2026-03-17",
    right: "已还\n留给\t3\t3\t2026-03-17\n",
    wrong: {
      elder_first: "已还\n留给\t2\t2\t2026-03-17\n",
      first_come: "已还\n留给\t1\t1\t2026-03-17\n",
    },
  },
  {
    equals: "",
    right: "",
    wrong: {
      misses_overdue: ["活着", "城南旧事", "平凡的世界"].map(overdueLine).join(""),
      misses_renew: "",
      only_fine: ["活着", "城南旧事", "平凡的世界"].map(overdueLine).join(""),
      only_overdue: "",
    },
  },
  {
    equals: "2026-04-14",
    right: "2026-04-14\n",
    wrong: { misses_overdue: "2026-04-14\n", misses_renew: "", only_fine: "", only_overdue: "" },
  },
  {
    equals: "已还",
    right: "已还\n",
    wrong: {
      misses_overdue: "已还\n",
      misses_renew: "已还\n",
      only_fine: "已还\n",
      only_overdue: "已还\n罚款\t1.00\n",
    },
  },
  {
    equals: "2026-06-08",
    right: "2026-06-08\n",
    wrong: { moved_to_tuesday: "2026-06-09\n" },
  },
  {
    equals: "A-01\t1\t活着\nA-01\t4\t边城",
    right: "A-01\t1\t活着\nA-01\t4\t边城\n",
    wrong: { on_shelf_only: "A-01\t4\t边城\n" },
  },
  {
    equals: "9787506365437\t2\t3,4",
    right: "9787506365437\t2\t3,4\n",
    wrong: { isbn_only: "9787530212004\t2\t1,2\n9787506365437\t2\t3,4\n" },
  },
  {
    equals: "读者数\t2\n罚款赔款\t0.00",
    right: "读者数\t2\n罚款赔款\t0.00\n",
    wrong: { counts_people: "读者数\t3\n罚款赔款\t0.00\n" },
  },
  {
    equals: "退赔\t20.50\n余额\t50.00",
    right: "退赔\t20.50\n余额\t50.00\n",
    wrong: { fined_as_late: "已还\n罚款\t7.00\n退赔\t20.50\n余额\t43.00\n" },
  },
  {
    equals: LEDGER_LINE.repeat(12).trimEnd(),
    right: LEDGER_LINE.repeat(12),
    wrong: { truncated: `${LEDGER_LINE.repeat(10)}另有 2 条\n` },
  },
];

describe("real programs", () => {
  it("catches every wrong version with `equals` and accepts every right one", () => {
    const caught = new Map<string, boolean>();
    for (const { equals, right, wrong } of PILOT) {
      expect(differenceOf({ equals }, { output: right })).toBeNull();
      for (const [version, output] of Object.entries(wrong)) {
        const isCaught = differenceOf({ equals }, { output }) !== null;
        caught.set(version, isCaught || caught.get(version) === true);
      }
    }
    expect(caught.size).toBe(17);
    expect([...caught].filter(([, isCaught]) => !isCaught)).toEqual([]);
  });

  it("does not let any of eleven examples pass that look right and check nothing", () => {
    const outcome = (input: object, seen: Partial<Seen> = {}, buildFolder?: string): string => {
      const problem = refusal(input);
      if (problem) return `refused: ${problem.code}`;
      const { check } = read(input);
      if (compare(check, { output: "", exitCode: 0, ...seen })) return "caught";
      if (!showsResult(check)) return "does not count";
      return listHints(check, { buildFolder })
        .map(({ code }) => code)
        .join();
    };
    const echoed = "\n> shop@1.0.0 export\n> node export.mjs --from 2026-12-01\n\n\n";
    const orders = '[{"id":1,"owner":"me"},{"id":2,"owner":"somebody else"}]\n';
    const contains = (...texts: string[]) => ({ expect: { contains: texts } });

    expect({
      "npm prints the command, the program nothing": outcome(
        command({ run: "npm run export -- --from 2026-12-01", ...contains("2026-12-01") }),
        { output: echoed },
      ),
      "cents instead of the amount": outcome(command(contains("amount: 100")), {
        output: "amount: 10000\n",
      }),
      "the text comes from an error message": outcome(command(contains("orders.csv")), {
        stderr: "could not write orders.csv: disk full\n",
      }),
      "a file left over from an earlier run": outcome(
        command({ expect: { files: { "out/report.csv": ["id,total"] } } }),
      ),
      "somebody else's order as well": outcome(
        command({ expect: { json: [{ id: 1, owner: "me" }] } }),
        { output: orders },
      ),
      "an empty text": outcome(command(contains(""))),
      "an empty object": outcome(command({ expect: { json: {} } })),
      "an empty list": outcome(command(contains())),
      "the agent's own test": outcome(
        command({ run: "node --test self.test.mjs", ...contains("pass 1") }),
        { output: "✔ export works (0.24ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\n" },
      ),
      "an old build": outcome(
        command({ run: "node bin/shop.mjs", ...contains("total=100") }),
        { output: "total=100\n" },
        "dist",
      ),
      "a pipe that hides the exit code": outcome(
        command({ run: "node pipe.mjs | cat", ...contains("total=100") }),
        { output: "total=100\n" },
      ),
    }).toEqual({
      "npm prints the command, the program nothing": "prints-command",
      "cents instead of the amount": "caught",
      "the text comes from an error message": "caught",
      "a file left over from an earlier run": "refused: unknown-field",
      "somebody else's order as well": "caught",
      "an empty text": "refused: says-nothing",
      "an empty object": "refused: says-nothing",
      "an empty list": "refused: says-nothing",
      "the agent's own test": "does not count",
      "an old build": "no-prepare",
      "a pipe that hides the exit code": "hides-exit-code",
    });
  });
});
