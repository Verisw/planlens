/**
 * Not all that arrives as a prompt was typed by the owner. One agent can lead others and send them
 * their work, and the program between them puts notices into their terminals. Taken for the owner's
 * words, that would become their rules and their requests.
 *
 * It goes by the words with which Orca hands over a task. What an agent types into another terminal
 * by hand looks like anybody's.
 */

/** A task that another agent has sent. */
export interface Order {
  /** By which the one that keeps book of it knows it. */
  id?: string;
  /** The first line that says what it is about. */
  text: string;
}

/** Instructions PlanLens wrote itself, handed to the agent as if someone had typed them. */
const OWN_RE = /^\s*# PlanLens /;
/** Mail between agents, word that there is some, and what the program itself has to say. */
const NOTICE_RE =
  /^\s*(?:\[Orca\b|─{2,} From: |You have (?:\d+ )?(?:new )?orchestration messages?\b|Continue work from the prior Orca session\b)/;
const LEAD_IN_RE = /^\s*Please carry out this task from my Orca coordinator\b/;
/** Near the beginning: further down somebody may only be talking about it. */
const BRIEF_RE = /^[\s\S]{0,400}?\bYou are a dispatched worker\b/;
const TASK_ID_RE = /\btask_[0-9a-z]{6,}\b/;
const TASK_RE = /^=== TASK ===[ \t]*$/m;
/** Says who the agent is to be, not what it is to do. */
const ROLE_RE = /^(?:你是|你现在是|(?:you are|you're|act as)\b)/i;
/** "# Mission" and "背景：" only say what kind of text follows. */
const HEADING_RE = /^\s*#|[：:]\s*$/;

/** Says what a task is about: its name, or else the first line that says more than who is to do it. */
export function nameOfTask(name: string, task: string): string {
  if (name && !ROLE_RE.test(name)) return name;
  const lines = task
    .split("\n")
    .filter((line) => !HEADING_RE.test(line))
    .map((line) => line.replace(/^[\s>*\-\d.、)）]+|[*`]/g, "").trim())
    .filter((line) => line.length >= 4);
  return lines.find((line) => !ROLE_RE.test(line)) ?? (name || lines[0] || "");
}

/** Undefined for what the owner has written. Without an order there is nothing in it to be done. */
export function readForeignPrompt(prompt: string): { order?: Order } | undefined {
  if (OWN_RE.test(prompt) || NOTICE_RE.test(prompt)) return {};
  // Without a task somebody is only asking about those words.
  const at = BRIEF_RE.test(prompt) && TASK_RE.exec(prompt);
  if (!at) return LEAD_IN_RE.test(prompt) ? {} : undefined;
  const text = nameOfTask("", prompt.slice(at.index + at[0].length));
  const id = TASK_ID_RE.exec(prompt)?.[0];
  return { order: { ...(id ? { id } : {}), text } };
}
