import type { Status } from "@rufi/contracts";
import { describe, expect, it } from "vitest";
import { pickerModels } from "./model-picker.ts";

const signedIn = { state: "signed_in", account: null, text: null } as const;
const signedOut = { state: "signed_out", account: null, text: null } as const;
const unavailable = {
  state: "unavailable",
  account: null,
  text: "Not installed",
} as const;

describe("pickerModels", () => {
  it("shows all models enabled before provider status loads", () => {
    const items = pickerModels(undefined, null);
    expect(items.length).toBe(6);
    expect(items.every((m) => !m.disabled)).toBe(true);
  });

  it("hides signed-out and unavailable providers on a new chat", () => {
    const status: Status = {
      codex: signedOut,
      claude: unavailable,
      antigravity: signedIn,
    };
    expect(pickerModels(status, null)).toEqual([
      { id: "gemini-4-carbon", name: "Gemini 4 Carbon", disabled: false },
      { id: "gemini-4-neon", name: "Gemini 4 Neon", disabled: false },
    ]);
  });

  it("keeps only the active model disabled if its provider signed out", () => {
    const status: Status = {
      codex: signedOut,
      claude: signedOut,
      antigravity: signedIn,
    };
    expect(pickerModels(status, "claude-opus-5-5")).toEqual([
      { id: "claude-opus-5-5", name: "Claude Opus 5.5", disabled: true },
      { id: "gemini-4-carbon", name: "Gemini 4 Carbon", disabled: false },
      { id: "gemini-4-neon", name: "Gemini 4 Neon", disabled: false },
    ]);
  });

  it("returns empty when all providers are signed out and no model is chosen", () => {
    const status: Status = {
      codex: signedOut,
      claude: signedOut,
      antigravity: signedOut,
    };
    expect(pickerModels(status, null)).toEqual([]);
    expect(pickerModels(status, "gpt-6-astra")).toEqual([
      { id: "gpt-6-astra", name: "GPT-6-Astra", disabled: true },
    ]);
  });
});
