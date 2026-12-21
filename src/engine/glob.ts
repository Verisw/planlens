function normalizePosix(value: string): string {
  const slashed = value.replace(/\\/g, "/");
  return slashed.replace(/^(?:\.\/)+/, "");
}

function escapeRegexChar(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegExp(pattern: string): RegExp {
  const normalized = normalizePosix(pattern);
  let regex = "^";
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];

    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        const next = normalized[i + 2];
        if (next === "/") {
          // Match zero or more directory segments.
          regex += "(?:.*/)?";
          i += 3;
          continue;
        }
        // Match any remaining characters including slashes.
        regex += ".*";
        i += 2;
        continue;
      }
      // Single '*' matches any characters within a single path segment.
      regex += "[^/]*";
      i += 1;
      continue;
    }

    if (ch === "?") {
      regex += "[^/]";
      i += 1;
      continue;
    }

    regex += escapeRegexChar(ch);
    i += 1;
  }

  regex += "$";
  return new RegExp(regex);
}

export function matchGlob(pattern: string, filePath: string): boolean {
  const normalizedPattern = normalizePosix(pattern);
  const normalizedPath = normalizePosix(filePath);
  if (normalizedPattern.length === 0) {
    return false;
  }
  return globToRegExp(normalizedPattern).test(normalizedPath);
}
