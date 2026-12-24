import path from "node:path";
import { expect } from "vitest";
import { createProject, type TestProject } from "./project.js";

export const PLAN = ".planlens/blueprint.json";
const PART = { summary: "One sentence.", existing: true };
export const LOGIN = { ...PART, id: "login", title: "登录", expectedFiles: ["src/login/**"] };
export const ORDERS = { ...PART, id: "orders", title: "订单", expectedFiles: ["src/orders/**"] };
export const MAP = {
  title: "订单后台",
  goal: "店长自己查单",
  nodes: [LOGIN, ORDERS, { id: "later", title: "报表", summary: "还没做。", existing: false }],
  edges: [{ from: "login", to: "orders", label: "先登录才能查单" }],
};

export interface MappedProject extends TestProject {
  commit: (message: string) => void;
  /** Stores a map as an agent does. */
  draw: (map?: object | string) => ReturnType<TestProject["cli"]>;
  head: () => string;
}

/** A project whose map was drawn a moment ago, and left out `scripts/`. */
export function createMappedProject(): MappedProject {
  const project = createProject();
  const commit = (message: string) => {
    project.git("add", ".");
    project.git("commit", "-q", "-m", message);
  };
  const draw = (map: object | string = MAP) => project.cli(["map", "set"], { input: map });
  project.write("src/login/index.ts", "export const login = 1;\n");
  project.write("src/orders/list.ts", "export const list = 1;\n");
  project.write("scripts/seed.ts", "export const seed = 1;\n");
  commit("login and orders");
  project.write(PLAN, { version: "1", title: path.basename(project.dir), nodes: [], edges: [] });
  expect(draw().status).toBe(0);
  return { ...project, commit, draw, head: () => project.git("rev-parse", "HEAD").trim() };
}
