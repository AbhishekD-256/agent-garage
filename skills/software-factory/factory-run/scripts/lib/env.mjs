// The environment the factory hands to verify commands and agents.
//
// cleanEnv: when the factory is itself started under `node --test`, NODE_TEST_CONTEXT is set, and a nested
// `node --test` (a project's own test command) then runs nothing and exits 0: a failing test would look
// green. Dropping it keeps the project's checks honest.
export function cleanEnv(base = process.env) {
  const env = { ...base };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

// agentEnv: the same, plus the markers of the Claude session that launched the factory. When Claude runs
// the factory for you, its own session variables (CLAUDECODE, CLAUDE_CODE_*, CLAUDE_AGENT_SDK_*) are in the
// environment. A nested `claude -p` that inherits them could behave as a child of that session. The
// factory's model calls must run as the signed-in CLI itself, so those are dropped. Login, provider and
// config-location settings are kept.
const HOST_SESSION = /^(CLAUDECODE|CLAUDE_AGENT_SDK_.*|CLAUDE_CODE_.*)$/;
const KEEP = /^CLAUDE_CODE_(USE_|OAUTH|SKIP_|API_KEY)/;

export function agentEnv(base = process.env) {
  const env = cleanEnv(base);
  for (const key of Object.keys(env)) {
    if (HOST_SESSION.test(key) && !KEEP.test(key)) delete env[key];
  }
  return env;
}
