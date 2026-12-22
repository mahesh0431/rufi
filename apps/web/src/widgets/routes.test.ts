import { expect, it } from "vitest";
import { placeOf } from "./routes.ts";

it("turns a widget's link into a page of Rufi", () => {
  expect(placeOf("rufi://medicines")).toEqual({ page: "medicines" });
  expect(placeOf("rufi://follow-ups")).toEqual({ page: "follow-ups" });
  expect(placeOf("rufi://signals")).toEqual({ page: "signals" });
  for (const url of ["rufi://signal/sleep", "rufi://signals/sleep"]) {
    expect(placeOf(url)).toEqual({ page: "signal", metric: "sleep" });
  }
  expect(placeOf("rufi://chat")).toEqual({ page: "chat", prompt: "" });
  expect(placeOf("rufi://chat?prompt=Morning%20brief")).toEqual({
    page: "chat",
    prompt: "Morning brief",
  });
});

it("refuses a link widgets can't have", () => {
  for (const url of [
    "https://example.com",
    "rufi://settings",
    "rufi://signal/../medicines",
    "rufi://signals/unknown",
    "rufi://chat?prompt=a&send=1",
    "",
  ]) {
    expect(placeOf(url)).toBeNull();
  }
});
