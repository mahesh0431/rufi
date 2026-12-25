import type { Brief } from "@rufi/contracts/briefs";
import { expect, it } from "vitest";
import { briefText } from "./brief-text.ts";

const brief: Brief = {
  id: "brief-1",
  createdAt: "2026-10-04T04:30:00Z",
  origin: "Prepared by Rufi (AI) on 4 Oct 2026 from Asha Fictional's records",
  markdown: "## For the visit\n\n- Vitamin D3 2000 IU",
  changedSince: false,
  sources: [
    {
      kind: "Medicine use",
      what: "Vitamin D3 2000 IU · current",
      whatToShare: "Vitamin D3 2000 IU · current",
      from: "Your message, 4 Oct 2026: “Started it after arguing with my manager”",
      fromToShare: "Your message, 4 Oct 2026 (chat #1)",
      changedSince: false,
      record: null,
    },
  ],
};

it("copies where a record came from, never the chat's words", () => {
  const text = briefText(brief);
  expect(text).toContain(
    "- Medicine use: Vitamin D3 2000 IU · current (Your message, 4 Oct 2026 (chat #1))",
  );
  expect(text).not.toContain("manager");
  expect(text).not.toContain("changed since");
});

it("copies a visit by its date, never by the person's words for it", () => {
  const text = briefText({
    ...brief,
    sources: brief.sources.map((s) => ({
      ...s,
      kind: "Visit",
      what: "I hid this appointment from my manager · 2 Oct 2026",
      whatToShare: "2 Oct 2026",
    })),
  });
  expect(text).toContain("- Visit: 2 Oct 2026 (");
  expect(text).not.toContain("manager");
});

it("says the record changed before the brief itself, and which source did", () => {
  const text = briefText({
    ...brief,
    changedSince: true,
    sources: brief.sources.map((s) => ({ ...s, changedSince: true })),
  });
  const notice = text.indexOf("The record changed since this brief was made.");
  expect(notice).toBeGreaterThan(text.indexOf(brief.origin));
  expect(notice).toBeLessThan(text.indexOf(brief.markdown));
  expect(text).toContain("Vitamin D3 2000 IU · current, changed since (");
});
