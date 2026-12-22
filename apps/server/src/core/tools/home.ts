import {
  HOME_KINDS,
  HOME_WIDGETS,
  HOME_METRICS,
  HomeBlockInput,
  type HomeLayoutProposal,
} from "@rufi/contracts/home";
import { Schema } from "effect";
import {
  getHomeLayout,
  InvalidLayout,
  LayoutConflict,
} from "../home/layout.ts";
import { defineTool, NoInput, Refusal } from "./registry.ts";

export const getHome = defineTool({
  name: "get_home",
  description:
    "Read the person's Focus revision, ordered blocks (including hidden ones) and supported kinds and signal metrics.",
  input: NoInput,
  callers: "model",
  readOnly: true,
  destructive: false,
  examples: [{}],
  run: async (_, { store, personId, chatId }) => {
    if (!store || !personId || !chatId)
      throw new Refusal("Open the person's chat to read Focus.");
    const { revision, layout } = await getHomeLayout(store, personId);
    return {
      revision,
      blocks: layout.blocks,
      catalog: {
        kinds: HOME_KINDS,
        widgets: HOME_WIDGETS,
        metrics: HOME_METRICS,
      },
    };
  },
});

const ProposalInput = Schema.Struct({
  base_revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  blocks: Schema.Array(HomeBlockInput),
});
export type ProposalInput = typeof ProposalInput.Type;

export const proposalResult = (preview: HomeLayoutProposal) => ({
  proposal_id: preview.id,
  base_revision: preview.baseRevision,
  diff_summary: preview.diffSummary,
  blocks: preview.layout.blocks,
});

export const proposeHome = defineTool({
  name: "propose_home",
  description:
    "Preview a complete ordered Focus layout from get_home. Signals take metric, compact (Small, default) or wide (Medium) size and when (default always). Doses and widgets take wide (Medium, default) or large size. Widgets take widgetId. Choose visual or minimal style for widgets (default visual), Sleep and doses (default minimal). Preserve all unchanged blocks and settings, including custom widget IDs. The user applies it.",
  input: ProposalInput,
  callers: "model",
  readOnly: false,
  destructive: false,
  activitySummary: true,
  examples: [
    {
      base_revision: 0,
      blocks: [
        { kind: "doses" },
        { kind: "signal", metric: "steps", size: "wide" },
      ],
    },
  ],
  run: async (input, { proposeHome: stage, callId }) => {
    if (!stage || !callId)
      throw new Refusal("Propose Focus changes in the person's chat.");
    try {
      return proposalResult(await stage(input, callId));
    } catch (error) {
      if (error instanceof InvalidLayout || error instanceof LayoutConflict)
        throw new Refusal(error.message);
      throw error;
    }
  },
});
