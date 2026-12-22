import { expect, test } from "vitest";
import { css } from "./colors.ts";

test("only a colour is let into the CSS", () => {
  expect(css("accent", "soft")).toBe("light-dark(#1f7a8c, #5ac8d8)");
  for (const other of [
    "linear-gradient(red, blue)",
    "accent), url(x",
    "red",
    "—",
  ]) {
    expect(css(other, "soft")).toBe(css("soft"));
  }
});
