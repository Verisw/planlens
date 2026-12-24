import { maskKnownSecrets } from "../engine/knownSecrets.js";
import { redactSecrets } from "../engine/secretPatterns.js";

/** A tool that never ends a line would otherwise show nothing at all. */
const MAX_WAITING = 64 * 1024;
const OPEN_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----(?![\s\S]*-----END )/;

/**
 * Shows output while it is written, with the same things hidden as in what is stored. A secret can
 * be cut in two between two pieces, so a line is only shown once it is whole.
 */
export function showLive(cwd: string, show: (text: string) => void) {
  let waiting = "";
  const pass = (length: number): void => {
    const text = waiting.slice(0, length);
    waiting = waiting.slice(length);
    if (text) show(redactSecrets(maskKnownSecrets(cwd, text)));
  };
  return {
    add(text: string): void {
      waiting += text;
      const key = waiting.search(OPEN_KEY);
      const whole = waiting.lastIndexOf("\n", key < 0 ? undefined : key) + 1;
      pass(waiting.length - whole > MAX_WAITING ? waiting.length : whole);
    },
    end: (): void => pass(waiting.length),
  };
}
