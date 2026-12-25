// The chat on the real core: happy-path send, streaming reply, save receipt,
// and reload persistence; plus Markdown XSS and person-scope traversal guards.
// Each test checks that the strict CSP refused nothing the screens need.
import type { Locator, Page } from "@playwright/test";
import { expect, FIRST_TURN_MS, test, type Rufi } from "./rufi.ts";

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    const refused: string[] = [];
    Object.assign(globalThis, { refused });
    (globalThis as unknown as EventTarget).addEventListener(
      "securitypolicyviolation",
      (event) => {
        const { violatedDirective, blockedURI } = event as Event & {
          violatedDirective: string;
          blockedURI: string;
        };
        refused.push(`${violatedDirective} ${blockedURI}`);
      },
    );
  });
});
test.afterEach(async ({ page }) => {
  for (const open of page.context().pages()) {
    expect(
      await open.evaluate(
        () => (globalThis as unknown as { refused: string[] }).refused,
      ),
    ).toEqual([]);
  }
});

const chat = (page: Page) => page.getByRole("region", { name: "Chat" });
const box = (scope: Page | Locator) =>
  scope.getByRole("textbox", { name: "Message to Rufi" });
const opener = (scope: Locator) =>
  scope.getByRole("button", { name: "Open the chat" });
const log = (scope: Page | Locator) =>
  scope.getByRole("log", { name: "Messages" });

async function opened(
  page: Page,
  rufi: Rufi,
  options?: Parameters<Rufi["start"]>[0],
) {
  await rufi.family();
  await rufi.start(options);
  await page.goto(rufi.link());
  await expect(
    page.getByRole("heading", { name: "Focus", level: 1 }),
  ).toBeVisible();
}

test("sending a message streams a reply, shows a save receipt, and persists after reload", async ({
  page,
  rufi,
}) => {
  await opened(page, rufi, {
    scenario: {
      calls: [
        {
          tool: "save_changes",
          arguments: {
            changes: [
              {
                kind: "symptom",
                action: "add",
                fields: { name: "Headache" },
              },
            ],
          },
        },
      ],
    },
  });
  await opener(chat(page)).click();
  await box(chat(page)).fill("drip: I have a headache");
  await box(chat(page)).press("Enter");

  const receipt = log(chat(page)).locator(".receipt");
  await expect(receipt).toBeVisible({ timeout: FIRST_TURN_MS });
  await expect(receipt).toHaveAttribute("data-receipt-card", "");
  await expect(receipt).toContainText("Saved");
  await expect(receipt.getByRole("listitem")).toHaveCount(1);
  await expect(receipt.getByRole("listitem").first()).toContainText("Headache");
  await expect(receipt.getByRole("listitem").first()).toContainText("Symptom");
  await expect(log(chat(page)).locator(".reply")).toHaveText("ok:drip");

  await page.reload();
  await opener(chat(page)).click();
  await expect(receipt.getByRole("listitem")).toHaveCount(1);
  await expect(receipt.getByRole("listitem").first()).toContainText("Headache");
  await expect(log(chat(page)).locator(".reply")).toHaveText("ok:drip");
});

test("Markdown in a reply: tables and web links work, Rufi's own links open in place; HTML, images and other links do nothing", async ({
  page,
  rufi,
}) => {
  await opened(page, rufi);
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await opener(chat(page)).click();
  await box(chat(page)).fill(
    [
      "![pixel](http://127.0.0.1:9/pixel.png) <img src=http://127.0.0.1:9/x.png>",
      "[run](javascript:alert(1)) [inside](/settings) [web](https://example.com/page) [your follow-ups](rufi:/follow-ups) [data settings](rufi:/settings/data) [up](rufi:/../ravi/profile) [encoded](rufi:/%2e%2e/ravi/profile) [deeper](rufi:/documents/%2e%2e%2f..%2fravi)",
      "",
      "| Test | Value |",
      "|---|---|",
      "| TSH | 4.6 mIU/L |",
    ].join("\n"),
  );
  await box(chat(page)).press("Enter");
  const reply = log(chat(page)).locator(".reply");
  await expect(reply.getByRole("cell", { name: "4.6 mIU/L" })).toBeVisible({
    timeout: FIRST_TURN_MS,
  });

  await expect(reply.getByRole("link", { name: "web" })).toHaveAttribute(
    "href",
    "https://example.com/page",
  );
  // Every other link goes to a web page, outside Rufi; none other is a link.
  const own = reply.getByRole("link", { name: "your follow-ups" });
  await expect(own).not.toHaveAttribute("target");
  for (const link of await reply
    .getByRole("link")
    .filter({ hasNotText: /^(your follow-ups|data settings)$/ })
    .all()) {
    await expect(link).toHaveAttribute("href", /^https?:\/\//);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  }
  await expect(reply.locator("img")).toHaveCount(0);
  await expect(reply).toContainText(
    "run inside web your follow-ups data settings up encoded deeper",
  );
  // A Rufi link that would leave this person's pages is its words only.
  for (const name of ["up", "encoded", "deeper"]) {
    await expect(reply.getByRole("link", { name, exact: true })).toHaveCount(0);
  }

  const at = page.url();
  await reply.getByText("inside").click();
  await reply.getByText("run").click();
  expect(page.url()).toBe(at);
  expect(requests.filter((url) => url.includes("127.0.0.1:9"))).toEqual([]);

  // A link to Settings opens it at its group, over the chat.
  await reply.getByRole("link", { name: "data settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(
    settings.getByRole("tab", { name: "Data & Advanced", selected: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  expect(page.url()).toBe(at);
  // Rufi's own link opens the person's page in this window.
  await own.click();
  await expect(page).toHaveURL(/\/people\/[^/]+\/follow-ups$/);
  await expect(page.getByRole("heading", { name: "Follow-ups" })).toBeVisible();
  expect(page.context().pages()).toHaveLength(1);
});

test("Activity stays pinned above the reply, defaults to a collapsed 1-line summary while running and finished, and expands on click", async ({
  page,
  rufi,
}) => {
  await opened(page, rufi, {
    scenario: {
      answer: "All looks good.",
      reasoning: ["**Checking medications**\nReviewing current list."],
    },
  });
  await opener(chat(page)).click();

  // While running: collapsed 1-line Working · <clock> · <latest step>, expands on click.
  await box(chat(page)).fill("hang check my meds");
  await box(chat(page)).press("Enter");

  const transcript = log(chat(page));
  const runningActivity = transcript.locator("[data-activity]").first();
  const runningToggle = runningActivity.getByRole("button").first();
  await expect(runningToggle).toBeVisible({ timeout: FIRST_TURN_MS });
  await expect(runningToggle).toHaveAttribute("aria-expanded", "false");
  await expect(runningToggle).toHaveText(
    /^Working · \d+:\d{2} · Checking medications$/,
  );
  await expect(
    runningActivity.getByRole("list", { name: "Activity" }),
  ).toHaveCount(0);
  // Tail line never duplicates the top Activity row before a visible reply block renders.
  await expect(transcript.locator("[data-streaming-tail]")).toHaveCount(0);

  await runningToggle.click();
  await expect(runningToggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    runningActivity.getByRole("list", { name: "Activity" }),
  ).toContainText("Checking medications");

  // Stop the hanging turn cleanly before sending a turn that finishes.
  await chat(page).getByRole("button", { name: "Stop" }).click();
  await expect(runningToggle).toContainText(/^Activity · /, {
    timeout: FIRST_TURN_MS,
  });

  // Completed turn: Activity stays above the reply, starts collapsed, expands on click, and stays above after reload.
  await box(chat(page)).fill("finished check");
  await box(chat(page)).press("Enter");

  const reply = transcript.locator("[data-reply]").last();
  await expect(reply).toHaveText("All looks good.", {
    timeout: FIRST_TURN_MS,
  });
  await expect(transcript.locator("[data-streaming-tail]")).toHaveCount(0);

  const completedActivity = transcript.locator("[data-activity]").last();
  const completedToggle = completedActivity.getByRole("button").first();
  await expect(completedToggle).toHaveAttribute("aria-expanded", "false");
  await expect(
    completedActivity.getByRole("list", { name: "Activity" }),
  ).toHaveCount(0);

  const isAboveReply = () =>
    transcript.evaluate((container) => {
      const activity = [...container.querySelectorAll("[data-activity]")].at(
        -1,
      );
      const lastReply = [...container.querySelectorAll("[data-reply]")].at(-1);
      if (!activity || !lastReply) return false;
      return Boolean(
        activity.compareDocumentPosition(lastReply) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

  expect(await isAboveReply()).toBe(true);

  await completedToggle.click();
  await expect(completedToggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    completedActivity.getByRole("list", { name: "Activity" }),
  ).toContainText("Checking medications");

  await page.reload();
  await opener(chat(page)).click();
  await expect(reply).toHaveText("All looks good.", {
    timeout: FIRST_TURN_MS,
  });
  expect(await isAboveReply()).toBe(true);
  await expect(completedToggle).toHaveAttribute("aria-expanded", "false");
  await completedToggle.click();
  await expect(completedToggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    completedActivity.getByRole("list", { name: "Activity" }),
  ).toContainText("Checking medications");
});

test("Chat width defaults to Wide, switches immediately between Compact and Full, and persists across reload", async ({
  page,
  rufi,
}) => {
  await opened(page, rufi);
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Rufi", exact: true })
    .click();
  await expect(page).toHaveURL(/\/people\/asha\/chat$/);

  const composerBox = page.getByRole("textbox", { name: "Message to Rufi" });
  await expect(composerBox).toBeVisible();
  await composerBox.fill("hello width");
  await composerBox.press("Enter");
  await expect(log(page).locator(".reply")).toContainText("ok:hello width", {
    timeout: FIRST_TURN_MS,
  });

  const readWidths = () =>
    page.evaluate(() => {
      const messages = document.querySelector(
        '[role="log"][aria-label="Messages"]',
      );
      const transcriptInner = messages?.parentElement;
      const composer = document.querySelector(
        'textarea[aria-label="Message to Rufi"]',
      );
      const composerWrapper = composer?.closest(".px-gutter");
      return {
        transcript: transcriptInner
          ? getComputedStyle(transcriptInner).maxWidth
          : null,
        composer: composerWrapper
          ? getComputedStyle(composerWrapper).maxWidth
          : null,
      };
    });

  // Default is Wide (960px).
  expect(await readWidths()).toEqual({
    transcript: "960px",
    composer: "960px",
  });

  // Open Settings -> General and verify Wide is selected.
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Settings" })
    .click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const widthGroup = settings.getByRole("radiogroup", { name: "Chat width" });
  await expect(widthGroup.getByRole("radio", { name: "Wide" })).toBeChecked();

  // Switch to Compact: full-page Chat updates immediately behind Settings and persists after reload.
  await widthGroup.getByRole("radio", { name: "Compact" }).click();
  await expect(
    widthGroup.getByRole("radio", { name: "Compact" }),
  ).toBeChecked();
  expect(await readWidths()).toEqual({
    transcript: "700px",
    composer: "700px",
  });

  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await page.reload();
  await expect(log(page).locator(".reply")).toContainText("ok:hello width");
  expect(await readWidths()).toEqual({
    transcript: "700px",
    composer: "700px",
  });

  // Switch to Full: updates immediately and persists after reload.
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Settings" })
    .click();
  await expect(
    widthGroup.getByRole("radio", { name: "Compact" }),
  ).toBeChecked();
  await widthGroup.getByRole("radio", { name: "Full" }).click();
  await expect(widthGroup.getByRole("radio", { name: "Full" })).toBeChecked();
  expect(await readWidths()).toEqual({ transcript: "none", composer: "none" });

  await page.keyboard.press("Escape");
  await page.reload();
  await expect(log(page).locator(".reply")).toContainText("ok:hello width");
  expect(await readWidths()).toEqual({ transcript: "none", composer: "none" });
});
