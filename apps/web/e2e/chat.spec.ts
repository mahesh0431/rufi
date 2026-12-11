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
    page.getByRole("heading", { name: "Health record" }),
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
  await expect(receipt.locator("p strong")).toHaveText("Saved");
  await expect(receipt.getByRole("listitem")).toHaveText([
    "Added symptom Headache",
  ]);
  await expect(log(chat(page)).locator(".reply")).toHaveText("ok:drip");

  await page.reload();
  await opener(chat(page)).click();
  await expect(receipt.getByRole("listitem")).toHaveText([
    "Added symptom Headache",
  ]);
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
