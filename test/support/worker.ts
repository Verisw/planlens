import { afterEach } from "vitest";

/**
 * A worker of Vitest does not end with the main process. Nobody answers it any more, so it runs in
 * circles and takes memory until the computer stands still.
 */
process.once("disconnect", () => process.kill(process.pid, "SIGKILL"));

/**
 * Tests that start one program after the other never let the worker read what the main process
 * answers. After a minute it takes that for lost, and the run fails although every test has passed.
 */
afterEach(() => new Promise((resolve) => setImmediate(resolve)));
