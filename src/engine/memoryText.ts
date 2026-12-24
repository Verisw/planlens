/** Closing tags, and opening ones that hosts use to mark who is speaking. */
const UNSAFE_TAG =
  /<(?=\s*(?:[/!?]|(?:system|assistant|human|developer|tool|function|antml|planlens|untrusted)))/gi;

/**
 * Recorded text is replayed into prompts, so it is flattened to one line and stripped of
 * anything that could pass for a heading, code fence, or tag. Formats such as `key=<value>`
 * stay as written, because an agent may have to copy them.
 */
export function quoteMemoryText(text: string, max = 160, cutNote = ""): string {
  const flat = text
    .replace(/`{2,}|~{3,}/g, " ")
    .replace(UNSAFE_TAG, "‹")
    .replace(/\s+/g, " ")
    .replace(/^[\s#>*=-]+/, "")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…${cutNote}` : flat;
}

/** Ids come from files an AI may write, so nothing that could break out of a line survives. */
export function safeId(id: string): string {
  return id.replace(/[^\p{L}\p{N}._:-]+/gu, "_").slice(0, 80);
}

export function choiceText(
  value: { action: string; selectedOption?: string; note?: string },
  locale: "zh" | "en",
): string {
  const zh = locale === "zh";
  const verb =
    value.action === "reject"
      ? zh
        ? "驳回"
        : "rejected"
      : value.action === "override"
        ? zh
          ? "改选"
          : "chose instead"
        : zh
          ? "同意"
          : "approved";
  const rest = [value.selectedOption, value.note].filter((part) => part && part.length > 0);
  return rest.length > 0 ? `${verb}${zh ? "：" : ": "}${rest.join(zh ? "；" : "; ")}` : verb;
}
