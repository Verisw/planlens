/**
 * An AI tool tells the programs it starts which session they belong to: its number, its project,
 * how to reach it, the terminal it sits in. What PlanLens starts for the owner is no part of that
 * session and may outlive it. A check that believes it would judge another project, and an AI would
 * take itself for a helper of whoever opened the service.
 *
 * Only what is known to belong to a session goes. The account, the provider and the model are what
 * the owner has chosen, and without them an AI could not even sign in.
 */
const OF_A_SESSION = new RegExp(
  `^(?:${[
    "CLAUDECODE",
    "CLAUDE_(?:PID|EFFORT|JOB_DIR|ENV_FILE|PROJECT_DIR|PLUGIN_(?:ROOT|DATA|OPTION_.*))",
    "CLAUDE_CODE_(?:ENTRYPOINT|EXECPATH|REMOTE)",
    "CLAUDE_CODE_(?:SESSION|CHILD|BRIDGE_SESSION|REMOTE_SESSION|MESSAGING|STARTER)_.*",
    "CODEX_(?:SANDBOX|SANDBOX_.*|SESSION_ID|THREAD_ID|TOOL_CALL_ID|VERSION|CI|SHELL)",
    "CODEX_(?:PERMISSION_PROFILE|APPLY_PATCH_.*|INTERNAL_.*|MANAGED_.*)",
    "CURSOR_(?:AGENT|TRACE_ID|CONVERSATION_ID|PROJECT_DIR|PLUGIN_ROOT|TRANSCRIPT_PATH)",
    "CURSOR_(?:VERSION|USER_EMAIL|CODE_REMOTE|INVOKED_AS|EXTENSION_HOST_ROLE)",
    "GEMINI_(?:CLI|PROJECT_DIR|SESSION_ID|CWD|PLANS_DIR)",
    "ANTIGRAVITY_(?:AGENT|PROJECT_DIR|SESSION_ID|CONVERSATION_ID)",
    "ORCA_(?:TERMINAL_HANDLE|PANE_KEY|TAB_ID|WORKTREE_ID|WORKSPACE_ID|AGENT_.*)",
    "(?:AI_)?AGENT",
    "PLANLENS_DISPATCH",
  ].join("|")})$`,
);

/** The environment as the owner's own terminal has it. */
export const ownerEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !OF_A_SESSION.test(name)));
