/** Who is running a command: a person, or an agent in a particular session. */
export interface Actor {
  /** `human`, or `<tool>/<model>` such as `claude-code/claude-opus-5-6`. */
  name: string;
  /** Tells apart two sessions of the same model. Empty for people. */
  session: string;
}

export const HUMAN: Actor = { name: "human", session: "" };

export function detectActor(as: string | undefined, env: NodeJS.ProcessEnv = process.env): Actor {
  const harness = env.ANTIGRAVITY_CONVERSATION_ID
    ? { name: "antigravity", session: env.ANTIGRAVITY_CONVERSATION_ID }
    : env.CLAUDECODE
      ? { name: "claude-code", session: env.CLAUDE_CODE_SESSION_ID ?? "" }
      : env.CODEX_THREAD_ID
        ? { name: "codex", session: env.CODEX_THREAD_ID }
        : HUMAN;
  const name = (as || env.HIVE_ACTOR || harness.name).trim().replace(/\s+/g, "-").replace(/:+$/, "");
  return { name, session: name === HUMAN.name ? "" : harness.session.slice(0, 8) };
}
