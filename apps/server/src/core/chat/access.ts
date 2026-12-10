// Whether the AI's scripts run inside each provider's sandbox (default) or
// with full access to this Mac (Settings › Advanced).
import { AgentAccess } from "@rufi/contracts";
import { Option, Schema } from "effect";

/** The setting that keeps the AI's access mode. */
export const AGENT_ACCESS_SETTING = "agent_access";

/** The person's setting, as Settings keeps it; sandboxed until they choose. */
export async function agentAccessOf(
  setting: (key: string) => Promise<string | undefined>,
): Promise<AgentAccess> {
  return Schema.decodeUnknownOption(AgentAccess)(
    await setting(AGENT_ACCESS_SETTING),
  ).pipe(Option.getOrElse(() => "sandboxed" as const));
}
