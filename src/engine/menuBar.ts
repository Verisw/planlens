import { execFile } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ownerEnv } from "./ownerEnv.js";

/**
 * The app in the menu bar of a Mac: how the projects stand, at a glance and without a browser. It is
 * built on this computer from the source that comes along. A finished one would have to be signed
 * by Apple before a Mac opens it.
 */

const run = promisify(execFile);
const NAME = "PlanLens.app";
const PROGRAM = "Contents/MacOS/PlanLens";
const BUILD_LIMIT_MS = 5 * 60_000;
/** How long the app may take to say whether it can be seen. */
const START_LIMIT_MS = 15_000;

export const menuBarApp = (): string => path.join(os.homedir(), "Applications", NAME);
/** Written by the app once it is there. */
const placeFile = (): string => path.join(os.homedir(), ".planlens", "menubar.json");

export type MenuBarResult =
  | { state: "installed"; isOpen: boolean; isVisible?: boolean }
  | { state: "removed" | "not-installed" | "not-a-mac" | "no-compiler" }
  | { state: "failed"; detail: string };

const works = (command: string, args: string[]): Promise<boolean> =>
  run(command, args, { env: ownerEnv() }).then(
    () => true,
    () => false,
  );

async function until(isDone: () => Promise<boolean>, limitMs: number): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline && !(await isDone())) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Only the one that runs from there, and not what has the same name. */
async function quit(app: string): Promise<void> {
  const running = `^${path.join(app, PROGRAM).replace(/[.[\]*^$+?(){}|\\]/g, "\\$&")}`;
  await works("pkill", ["-f", running]);
  await until(async () => !(await works("pgrep", ["-f", running])), 5_000);
}

/** `source`: the folder with the Swift file, the icon and Info.plist. */
export async function installMenuBar(
  source: string,
  { cli, lang }: { cli: string; lang: "zh" | "en" },
): Promise<MenuBarResult> {
  if (process.platform !== "darwin") return { state: "not-a-mac" };
  if (!(await works("xcrun", ["--find", "swiftc"]))) return { state: "no-compiler" };
  const app = menuBarApp();
  // Built beside the old one, which stays when something goes wrong.
  const fresh = `${app}.new`;
  try {
    rmSync(fresh, { recursive: true, force: true });
    mkdirSync(path.join(fresh, "Contents/MacOS"), { recursive: true });
    mkdirSync(path.join(fresh, "Contents/Resources"));
    copyFileSync(path.join(source, "Info.plist"), path.join(fresh, "Contents/Info.plist"));
    copyFileSync(
      path.join(source, "PlanLens.icns"),
      path.join(fresh, "Contents/Resources/PlanLens.icns"),
    );
    const setup = JSON.stringify({ node: process.execPath, cli, lang }, null, 2);
    writeFileSync(path.join(fresh, "Contents/Resources/planlens.json"), `${setup}\n`);
    await run(
      "xcrun",
      [
        ...["swiftc", "-O", "-swift-version", "5", "-parse-as-library"],
        ...["-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macosx14.0`],
        ...[path.join(source, "PlanLensBar.swift"), "-o", path.join(fresh, PROGRAM)],
      ],
      { timeout: BUILD_LIMIT_MS, maxBuffer: 16 * 1024 * 1024 },
    );
    await run("codesign", ["--force", "--sign", "-", fresh]);
    await quit(app);
    rmSync(app, { recursive: true, force: true });
    renameSync(fresh, app);
  } catch (err) {
    rmSync(fresh, { recursive: true, force: true });
    const { stderr, message } = err as Error & { stderr?: string };
    return { state: "failed", detail: (stderr || message).trim().slice(-1_500) };
  }
  // Seconds are all that some file systems keep.
  const openedMs = Math.floor(Date.now() / 1000) * 1000;
  // A new one in any case: for a moment, a Mac takes the one that has just ended for running.
  if (!(await works("open", ["-n", app]))) return { state: "installed", isOpen: false };
  return { state: "installed", isOpen: true, isVisible: await readPlace(openedMs) };
}

/** Where there is a notch and little room, a Mac leaves out what does not fit, without a word. */
async function readPlace(sinceMs: number): Promise<boolean | undefined> {
  const file = placeFile();
  const isNew = () => (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= sinceMs;
  await until(async () => isNew(), START_LIMIT_MS);
  try {
    return isNew()
      ? (JSON.parse(readFileSync(file, "utf8")) as { isVisible: boolean }).isVisible
      : undefined;
  } catch {
    return undefined;
  }
}

export async function removeMenuBar(): Promise<MenuBarResult> {
  if (process.platform !== "darwin") return { state: "not-a-mac" };
  const app = menuBarApp();
  if (!existsSync(app)) return { state: "not-installed" };
  // Or the Mac goes on listing it among what starts by itself.
  await works(path.join(app, PROGRAM), ["--not-at-login"]);
  await quit(app);
  rmSync(app, { recursive: true, force: true });
  rmSync(placeFile(), { force: true });
  return { state: "removed" };
}
