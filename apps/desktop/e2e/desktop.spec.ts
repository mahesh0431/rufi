/// <reference lib="dom" />
// The Rufi app on the real `rufi start`: foreign home refusal, clean boot and
// ⌘Q shutdown, and the Electron window security guards (preload/permission
// isolation, download blocking, navigation/iframe/redirect/scheme lock).
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import {
  alive,
  type App,
  type Desktop,
  expect,
  rufiStarts,
  test,
} from "./app.ts";

/** The first run's welcome: the page loaded and its session works. */
const working = (page: Page) =>
  expect(page.getByRole("heading", { name: "Welcome to Rufi" })).toBeVisible();

/** The app's only `rufi start`, which runs its Rufi. */
async function core(desktop: Desktop, app: App): Promise<number> {
  const found = await rufiStarts(app.process.pid);
  expect(found).toHaveLength(1);
  const pid = found[0] ?? 0;
  desktop.cores.add(pid);
  return pid;
}

test("refuses a foreign ~/.rufi path without writing or locking it", async ({
  desktop,
}) => {
  const root = join(desktop.userHome, ".rufi");
  await mkdir(join(root, "records"), { recursive: true });
  await writeFile(join(root, "rufi.db"), "the older app's fictional record");
  desktop.remembered();

  const app = await desktop.launch();
  expect(await app.exited).toBe(0);
  expect(app.told).toEqual([
    {
      kind: "dialog",
      value: {
        message: "Rufi couldn't start",
        detail: `${root} holds files that aren't this Rufi's home, perhaps from an older Rufi app. Rufi changed nothing there. Move that folder away (for example to ${root}-old), then start Rufi again.`,
      },
    },
  ]);
  expect((await readdir(root)).sort()).toEqual(["records", "rufi.db"]);
  expect(await readFile(join(root, "rufi.db"), "utf8")).toBe(
    "the older app's fictional record",
  );
  expect(await desktop.running()).toBe(false);
});

test("boots the Rufi it starts and ⌘Q stops it cleanly, even when the page asks to stay", async ({
  desktop,
}) => {
  const app = await desktop.launch();
  const page = await app.electron.firstWindow();
  await working(page);
  expect(await desktop.running()).toBe(true);
  const pid = await core(desktop, app);

  // A page may ask to stay ("Leave site?") once the person has used it,
  // and the answer is Stay.
  page.on("dialog", (dialog) => void dialog.dismiss());
  await page.evaluate(() => {
    addEventListener("beforeunload", (event) => {
      event.preventDefault();
    });
  });
  await page.getByLabel("I understand Rufi is not a doctor").click();

  await app.electron.evaluate(({ app }) => {
    app.quit();
  });
  // The app waits for Rufi: it has stopped when the app has quit.
  await app.exited;
  expect(alive(pid)).toBe(false);
  // Rufi removes core.json only when it stops in order.
  expect(await desktop.running()).toBe(false);
  expect(app.told).toEqual([]);
});

test.describe("the page", () => {
  test("has nothing of Node or Electron, and may only write the clipboard", async ({
    desktop,
  }) => {
    const app = await desktop.launch();
    const page = await app.electron.firstWindow();
    await working(page);
    expect(
      await page.evaluate(() => [
        typeof (window as { require?: unknown }).require,
        typeof (window as { process?: unknown }).process,
        typeof (window as { module?: unknown }).module,
      ]),
    ).toEqual(["undefined", "undefined", "undefined"]);
    // Asked, and only looked up.
    expect(await page.evaluate(() => Notification.requestPermission())).toBe(
      "denied",
    );
    expect(
      await page.evaluate(async () => [
        Notification.permission,
        (await navigator.permissions.query({ name: "geolocation" })).state,
      ]),
    ).toEqual(["denied", "denied"]);
    // Copy works; reading what else is on the clipboard doesn't.
    expect(
      await page.evaluate(async () => {
        await navigator.clipboard.writeText("Fictional brief");
        return navigator.clipboard.readText().then(
          () => "read",
          (error: unknown) => (error as Error).name,
        );
      }),
    ).toBe("NotAllowedError");
  });

  test("saves no download", async ({ desktop }) => {
    const app = await desktop.launch();
    const page = await app.electron.firstWindow();
    await working(page);
    // A same-origin file that the network sends as an attachment.
    await page.route("**/results.txt", (route) =>
      route.fulfill({
        headers: { "content-disposition": "attachment; filename=results.txt" },
        body: "fictional results",
      }),
    );
    // Should a download get through, it goes to the test's folder, so it
    // shows as a file there instead of a Mac save dialog.
    const saved = join(desktop.folder, "results.txt");
    await app.electron.evaluate(({ session }, saved) => {
      session.fromPartition("rufi").on("will-download", (_event, item) => {
        item.setSavePath(saved);
        item.once("done", (_done, state) => {
          console.log(`rufi-test download ${JSON.stringify(state)}`);
        });
      });
    }, saved);
    await page.evaluate(() => {
      const a = document.createElement("a");
      a.href = "/results.txt";
      a.textContent = "a test link";
      a.style.cssText = "position: fixed; top: 120px; left: 320px";
      document.body.append(a);
    });
    await page.mouse.click(324, 124);

    await expect
      .poll(() => app.told)
      .toEqual([{ kind: "download", value: "cancelled" }]);
    expect(existsSync(saved)).toBe(false);
  });

  test("keeps Rufi in the window and sends web links to the browser", async ({
    desktop,
  }) => {
    const app = await desktop.launch();
    const page = await app.electron.firstWindow();
    await working(page);
    const home = page.url();
    // A same-origin path that the network answers with a redirect away.
    await page.route("**/away", (route) =>
      route.fulfill({
        status: 302,
        headers: { location: "https://example.com/redirected" },
      }),
    );
    /** Clicks a link with the mouse, then takes it away. */
    const link = async (href: string, target = "") => {
      await page.evaluate(
        ([href, target]) => {
          const a = document.createElement("a");
          a.href = href ?? "";
          a.target = target ?? "";
          a.textContent = "a test link";
          a.style.cssText = "position: fixed; top: 120px; left: 320px";
          document.body.append(a);
        },
        [href, target],
      );
      // Playwright's locators would wait for the navigation the app refuses.
      await page.mouse.click(324, 124);
      await page.evaluate(() => {
        for (const a of document.querySelectorAll("a")) {
          if (a.textContent === "a test link") a.remove();
        }
      });
    };

    // Rufi has no frames, and its pages can't be framed, but a frame made
    // without a page has a blank one. That page can try to open a link, or
    // to take the window to one: neither opens anything.
    expect(
      await page.evaluate(() => {
        const frame = document.createElement("iframe");
        document.body.append(frame);
        const inside = frame.contentDocument;
        if (!frame.contentWindow || !inside?.body) return false;
        frame.contentWindow.open("https://example.com/opened-by-frame");
        const a = inside.createElement("a");
        a.href = "https://example.com/followed-by-frame";
        a.target = "_top";
        inside.body.append(a);
        a.click();
        return true;
      }),
    ).toBe(true);
    await page.evaluate(() => {
      for (const frame of document.querySelectorAll("iframe")) frame.remove();
    });

    // Web links that the page follows or opens go to the browser, once each,
    // also while a reply's visual shows: its frame can't open anything.
    await page.evaluate(() => {
      const visual = document.createElement("iframe");
      visual.src = "/visual-frame.html";
      visual.sandbox.add("allow-scripts");
      document.body.append(visual);
    });
    await expect
      .poll(() =>
        page
          .frames()
          .some((frame) => frame.url().endsWith("/visual-frame.html")),
      )
      .toBe(true);
    await link("https://example.com/clicked");
    await link("https://example.com/new-tab", "_blank");
    // Another kind of link, a web link with a name and password in it, and a
    // link to Rufi that the network sends away, don't. (No link here ever
    // names a scheme the Mac itself would open.)
    await page.evaluate(() => {
      for (const frame of document.querySelectorAll("iframe")) frame.remove();
      window.open("data:text/plain,not-for-the-browser");
    });
    await link("https://someone:secret@example.com/with-password");
    await link("/away");

    await expect
      .poll(() => app.told)
      .toEqual([
        { kind: "browser", value: "https://example.com/clicked" },
        { kind: "browser", value: "https://example.com/new-tab" },
      ]);
    // A same-origin page that the network sends without Rufi's CSP, with a
    // frame of a page elsewhere: only the window's own rules meet that frame,
    // and it loads nothing and opens nothing.
    await page.route("**/without-csp", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<iframe src="https://example.com/in-a-frame"></iframe>',
      }),
    );
    await page.goto(new URL("/without-csp", home).href);
    expect(page.frames().map((frame) => frame.url())).not.toContain(
      "https://example.com/in-a-frame",
    );
    expect(app.told).toHaveLength(2);
    await page.goBack();

    // No other window opened, not even for a moment.
    expect(
      await app.electron.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
      ),
    ).toBe(1);
    expect(page.url()).toBe(home);
    await working(page);
  });
});
