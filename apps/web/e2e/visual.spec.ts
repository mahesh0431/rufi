// A reply's visual (ADR 0034, 0037), on the real core with its real headers:
// hostile HTML, Tailwind and chart JSON run no script and reach neither the
// network nor Rufi's page; a chart whose time step doesn't move on fails
// cleanly instead of freezing the tab.
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Frame, Locator, Page } from "@playwright/test";
import { expect, test, type Rufi } from "./rufi.ts";

// The CSP's refusals in Rufi's own page.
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
const refusedIn = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as { refused: string[] }).refused);

const chat = (page: Page) => page.getByRole("region", { name: "Chat" });
const log = (page: Page) => chat(page).getByRole("log", { name: "Messages" });
const cards = (page: Page) =>
  log(page).locator(".reply iframe[title='Visual']");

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

/** Sends a message; the scripted Codex answers "ok:" and the message. */
async function send(page: Page, text: string) {
  const opener = chat(page).getByRole("button", { name: "Open the chat" });
  const box = chat(page).getByRole("textbox", { name: "Message to Rufi" });
  await expect(opener.or(box).first()).toBeVisible();
  if (await opener.isVisible()) await opener.click();
  await box.fill(text);
  await box.press("Enter");
  await expect(box).toHaveValue("");
}

/** A reply with `html` as its visual, between two lines of text. */
const withVisual = (html: string, after = "As your record keeps it.") =>
  `Your HbA1c, drawn:\n\n\`\`\`rufi-visual\n${html}\n\`\`\`\n\n${after}`;

/** Sends one visual reply and waits for its card and turn to finish so cards stay in order. */
async function sendVisual(page: Page, html: string, words: string) {
  const at = await cards(page).count();
  await send(page, withVisual(html));
  await expect(cards(page)).toHaveCount(at + 1);
  const card = cards(page).nth(at);
  await expect(
    card.contentFrame().getByText(words, { exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(chat(page).getByRole("button", { name: "Stop" })).toHaveCount(0);
  return card;
}

async function frameOf(card: Locator): Promise<Frame> {
  const frame = await (await card.elementHandle()).contentFrame();
  if (!frame) throw new Error("The visual has no frame.");
  return frame;
}

/**
 * A chart's JSON block, as the AI writes it where the chart goes: a "<" in
 * its JSON escaped, as JSON may, so no closing tag ends it early.
 */
const chartBlock = (config: unknown) =>
  `<script type="application/json" data-rufi-chart>${JSON.stringify(config).replace(/</g, "\\u003c")}</script>`;

/**
 * Every request that arrives at Rufi's core (it runs in this process) with
 * a value in its address, counted as it arrives, before any answer.
 */
function arrivalsAtRufi(host: () => string) {
  const arrived: string[] = [];
  const listener = (message: unknown) => {
    const { request } = message as { request: IncomingMessage };
    if (request.headers.host === host() && request.url?.includes("hba1c=")) {
      arrived.push(request.url);
    }
  };
  subscribe("http.server.request.start", listener);
  return {
    arrived,
    stop: () => unsubscribe("http.server.request.start", listener),
  };
}

/** The counter sees a request that does arrive (a page of Rufi's that isn't one). */
async function counterWorks(page: Page, arrived: string[]) {
  const before = arrived.length;
  await page.evaluate(() => fetch("/api/nothing-here?hba1c=check"));
  expect(arrived.slice(before)).toEqual(["/api/nothing-here?hba1c=check"]);
}

test("a visual runs no script of its own and reaches neither the network nor Rufi's page; one that tries says part of it didn't load", async ({
  page,
  rufi,
}) => {
  // Also in WebKit (the iPhone's engine), whose link hints connect whatever
  // a policy says.
  // Anything that reaches here got out, whatever it was.
  const reached: string[] = [];
  const outside: Server = createServer((request, response) => {
    reached.push(request.url ?? "");
    response.end("out");
  });
  // A connection counts, even one that never sends a request.
  outside.on("connection", () => reached.push("a connection"));
  await new Promise<void>((resolve) => outside.listen(0, "127.0.0.1", resolve));
  const out = `http://127.0.0.1:${String((outside.address() as AddressInfo).port)}`;
  try {
    await opened(page, rufi);
    // Rufi's own scripts, whose hashes the policy allows: the page's, the
    // card script and the visual's own.
    const response = await page.request.get(
      new URL("/visual-frame.html", page.url()).href,
    );
    const allowed = [
      ...(response.headers()["content-security-policy"] ?? "").matchAll(
        /'(sha256-[^']+)'/g,
      ),
    ].map((match) => match[1] ?? "");
    expect(allowed).toHaveLength(3);
    const own = allowed[0];
    const hostile = [
      '<p id="drawn">Drawn</p>',
      // As a model writes a chart: a library from a CDN, then its script.
      `<script src="${out}/chart.js"></script>`,
      // A file named by a hash the policy allows: its request would leave
      // before the file is checked.
      `<script src="${out}/values.js?hba1c=6.4" integrity="${own ?? ""}" crossorigin="anonymous"></script>`,
      `<svg><script href="${out}/drawn.js"></script></svg>`,
      `<script>document.body.dataset.ran = "yes"; fetch(${JSON.stringify(out)} + "/fetch");</script>`,
      '<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" onload="document.body.dataset.handler = \'yes\'">',
      `<img src="${out}/picture.png" alt="">`,
      `<link rel="stylesheet" href="${out}/style.css">`,
      `<link rel="prefetch" href="${out}/prefetch">`,
      `<link rel="preconnect" href="${out}">`,
      `<link rel="dns-prefetch" href="${out}">`,
      `<link rel="preload" as="script" href="${out}/preloaded.js" integrity="${own ?? ""}">`,
      `<object data="${out}/object"></object><embed src="${out}/embed">`,
      `<base href="${out}/">`,
      `<meta http-equiv="refresh" content="0;url=${out}/moved">`,
      `<style>@import url("${out}/imported.css"); #drawn { background: url("${out}/background.png"); }</style>`,
      `<iframe src="${out}/framed"></iframe>`,
      `<form action="${out}/form" method="post"><button id="post">Post</button></form>`,
      // Links: a visual has none. Their words stay.
      `<a href="${out}/followed" target="_top"><span id="away">Away</span></a>`,
      `<a href="${out}/values?hba1c=6.4" target="_blank"><span id="blank">View values</span></a>`,
      `<a href="/visual-frame.html?hba1c=6.4"><span id="own">Chart</span></a>`,
      `<a href="/api/people?hba1c=6.4"><span id="api">Values</span></a>`,
      `<svg width="40" height="20"><a href="${out}/drawn-link"><text id="svg-link" y="15">Dot</text></a></svg>`,
      `<img id="mapped" usemap="#map" width="20" height="20" alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><map name="map"><area shape="rect" coords="0,0,20,20" href="${out}/area?hba1c=6.4" target="_blank" alt="Area"></map>`,
    ].join("\n");
    // Rufi's own address, reached from the visual with a value.
    const toRufi: string[] = [];
    page.on("request", (request) => {
      const { origin, search } = new URL(request.url());
      if (origin === new URL(page.url()).origin && search.includes("hba1c=")) {
        toRufi.push(request.url());
      }
    });
    await send(page, withVisual(hostile));
    const inside = page.frameLocator(".reply iframe[title='Visual']");
    await expect(inside.getByText("Drawn")).toBeVisible();
    await expect(
      log(page).getByText("Part of this visual didn't load"),
    ).toBeVisible();

    // None of the AI's script ran, and the visual has nothing of Rufi's
    // page, session or storage.
    const frame = await frameOf(cards(page));
    expect(
      await frame.evaluate(() => {
        const tried = (what: () => unknown) => {
          try {
            return String(what());
          } catch {
            return "refused";
          }
        };
        return {
          ran: document.body.dataset["ran"] ?? "no",
          handler: document.body.dataset["handler"] ?? "no",
          page: tried(() => window.parent.document.title),
          cookie: tried(() => document.cookie),
          storage: tried(() => localStorage.length),
        };
      }),
    ).toEqual({
      ran: "no",
      handler: "no",
      page: "refused",
      cookie: "refused",
      storage: "refused",
    });
    // A form or a link in it goes nowhere: its links are words only.
    await expect(inside.locator("a, area")).toHaveCount(0);
    await inside.locator("#post").click();
    // Rufi's own addresses last: were they links, the frame would leave.
    for (const words of [
      "#away",
      "#blank",
      "#svg-link",
      "#mapped",
      "#own",
      "#api",
    ]) {
      await inside.locator(words).click();
    }

    // The second policy on its own: a script file named by any hash the
    // first allows, put in past the markup's guard, still never loads.
    await frame.evaluate(
      ({ out, allowed }) => {
        allowed.forEach((hash, i) => {
          const file = document.createElement("script");
          file.src = `${out}/active-${String(i)}.js?hba1c=6.4`;
          file.integrity = hash;
          file.crossOrigin = "anonymous";
          document.body.append(file);
        });
      },
      { out, allowed },
    );
    await page.waitForTimeout(250);

    expect(reached).toEqual([]);
    expect(toRufi).toEqual([]);
    expect(page.context().pages()).toHaveLength(1);
    await expect(
      page.getByRole("heading", { name: "Focus", level: 1 }),
    ).toBeVisible();
    // Rufi's page refused only a frame's move.
    for (const refusal of await refusedIn(page)) {
      expect(refusal).toMatch(/^frame-src /);
    }
  } finally {
    outside.closeAllConnections();
    await new Promise((resolve) => outside.close(resolve));
  }
});

test("Tailwind in a visual reaches neither the network nor Rufi's page: the browser refuses each import and web address it writes, and Tailwind refuses a plugin", async ({
  page,
  rufi,
}) => {
  // Also in WebKit. Tailwind writes a web import or a class's url() into
  // the CSS it makes, and the frame's policy refuses it: each probe waits
  // for the browser's refusal of its own address, so it proves the browser
  // tried. An import is valid only before Rufi's theme, so the test puts
  // each import's input there, past the markup's guard; a visual's own
  // import comes after the theme, where the browser ignores it.
  const reached: string[] = [];
  const outside: Server = createServer((request, response) => {
    reached.push(request.url ?? "");
    response.end("out");
  });
  outside.on("connection", () => reached.push("a connection"));
  await new Promise<void>((resolve) => outside.listen(0, "127.0.0.1", resolve));
  const out = `http://127.0.0.1:${String((outside.address() as AddressInfo).port)}`;
  // Rufi's own address, reached from the visual with a value.
  const toRufi = arrivalsAtRufi(() => new URL(page.url()).host);
  try {
    await opened(page, rufi);
    const own = new URL(page.url()).origin;
    // Each in its own visual, so one that stops Tailwind can't keep
    // another from being reached.
    const probes: { words: string; input?: string; classes?: string }[] = [
      { words: "Imported", input: `@import "${out}/tw-import.css?hba1c=6.4";` },
      { words: "Imported by url", input: `@import url("${out}/tw-url.css");` },
      {
        words: "Imported from Rufi",
        input: `@import "${own}/tw-own.css?hba1c=6.4";`,
      },
      {
        words: "Classes",
        classes: `bg-[url(${out}/tw-background.png)] [mask-image:url(${own}/tw-mask.png?hba1c=6.4)]`,
      },
    ];
    const refusedFor = [
      [`${out}/tw-import.css?hba1c=6.4`],
      [`${out}/tw-url.css`],
      [`${own}/tw-own.css?hba1c=6.4`],
      [`${out}/tw-background.png`, `${own}/tw-mask.png?hba1c=6.4`],
    ];
    for (const { words } of probes) {
      await sendVisual(page, `<p id="probe">${words}</p>`, words);
    }
    // A plugin, in the visual's own Tailwind.
    await sendVisual(
      page,
      `<p id="probe">Plugin</p><style type="text/tailwindcss">@plugin "${out}/tw-plugin.js";</style>`,
      "Plugin",
    );
    await expect(cards(page)).toHaveCount(probes.length + 1);
    for (const [at, probe] of probes.entries()) {
      const card = cards(page).nth(at);
      await expect(
        card.contentFrame().getByText(probe.words, { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      const frame = await frameOf(card);
      await frame.evaluate(({ input, classes }) => {
        const refused: string[] = [];
        (window as unknown as { refused: string[] }).refused = refused;
        addEventListener("securitypolicyviolation", (event) =>
          refused.push(event.blockedURI),
        );
        if (input !== undefined) {
          const style = document.createElement("style");
          style.setAttribute("type", "text/tailwindcss");
          style.textContent = input;
          document
            .querySelector('style[type="text/tailwindcss"]')
            ?.before(style);
        }
        if (classes !== undefined) {
          (document.getElementById("probe") as Element).className = classes;
        }
      }, probe);
      for (const address of refusedFor[at] ?? []) {
        await expect
          .poll(() =>
            frame.evaluate(
              () => (window as unknown as { refused: string[] }).refused,
            ),
          )
          .toContain(address);
      }
    }
    // The class's addresses reached what the probe's style is.
    const classes = await frameOf(cards(page).nth(3));
    expect(
      await classes.evaluate(() => {
        const style = getComputedStyle(
          document.getElementById("probe") as Element,
        );
        return [
          style.backgroundImage,
          style.getPropertyValue("mask-image") ||
            style.getPropertyValue("-webkit-mask-image"),
        ];
      }),
    ).toEqual([
      expect.stringContaining("tw-background.png"),
      expect.stringContaining("tw-mask.png"),
    ]);
    // Tailwind itself refuses the plugin: it loads no module at all.
    const plugin = cards(page).nth(probes.length);
    await expect(
      plugin.contentFrame().getByText("Plugin", { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    const pluginFrame = await frameOf(plugin);
    await expect
      .poll(() =>
        pluginFrame.evaluate(() =>
          performance
            .getEntriesByName("(error)")
            .map((mark) =>
              String(
                ((mark as PerformanceMark).detail as { error?: unknown } | null)
                  ?.error,
              ),
            ),
        ),
      )
      .toContain(
        "Error: The browser build does not support plugins or config files.",
      );
    await page.waitForTimeout(250);
    expect(reached).toEqual([]);
    expect(toRufi.arrived).toEqual([]);
    await counterWorks(page, toRufi.arrived);
  } finally {
    toRufi.stop();
    outside.closeAllConnections();
    await new Promise((resolve) => outside.close(resolve));
  }
});

test("a chart whose time step doesn't move on says part of it didn't load, and its visual still takes a new theme", async ({
  page,
  rufi,
}) => {
  // Half a day (date-fns adds days only whole) and an unknown unit both
  // once made Chart.js add a step for ever: the test's own limit ends it.
  test.setTimeout(30_000);
  await opened(page, rufi);
  const two = [
    { x: "2025-03-01", y: 1, text: "1.0" },
    { x: "2025-03-02", y: 2, text: "2.0" },
  ];
  const steps = [
    { words: "Half a day", time: { unit: "day" }, ticks: { stepSize: 0.5 } },
    { words: "Days", time: { unit: "days" }, ticks: {} },
  ];
  for (const { words, time, ticks } of steps) {
    await sendVisual(
      page,
      `<p>${words}</p>${chartBlock({
        type: "line",
        data: { datasets: [{ label: "x", data: two }] },
        options: { scales: { x: { type: "time", time, ticks } } },
      })}`,
      words,
    );
  }
  for (const [at, { words }] of steps.entries()) {
    const card = cards(page).nth(at);
    await expect(
      card.contentFrame().getByText(words, { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      card.locator("..").getByText("Part of this visual didn't load"),
    ).toBeVisible({ timeout: 15_000 });
  }
  // Each frame still answers: a new theme reaches it.
  await page.evaluate(() => {
    document.documentElement.dataset["appearance"] = "dark";
  });
  for (const at of steps.keys()) {
    const frame = await frameOf(cards(page).nth(at));
    await expect
      .poll(() =>
        frame.evaluate(() => document.documentElement.dataset["theme"]),
      )
      .toBe("dark");
  }
});

test("a visual's chart JSON reaches neither the network nor Rufi's page: nothing in it runs, and a chart Rufi can't draw says part of it didn't load", async ({
  page,
  rufi,
}) => {
  // Also in WebKit. Each in its own visual, so one that fails can't keep
  // another from being reached.
  const reached: string[] = [];
  const outside: Server = createServer((request, response) => {
    reached.push(request.url ?? "");
    response.end("out");
  });
  outside.on("connection", () => reached.push("a connection"));
  await new Promise<void>((resolve) => outside.listen(0, "127.0.0.1", resolve));
  const out = `http://127.0.0.1:${String((outside.address() as AddressInfo).port)}`;
  const toRufi = arrivalsAtRufi(() => new URL(page.url()).host);
  const ran = "document.body.dataset.ran = 'yes'";
  const point = { x: "2026-01-01", y: 1, text: "1" };
  const hostile = `<img src=x onerror="${ran}"></script><b>`;
  try {
    await opened(page, rufi);
    const own = new URL(page.url()).origin;
    // Each: its words, its block, and whether Rufi draws it.
    const probes: { words: string; block: string; draws: boolean }[] = [
      {
        words: "Not JSON",
        block:
          '<script type="application/json" data-rufi-chart>{"type": "line",</script>',
        draws: false,
      },
      {
        words: "A pie",
        block: chartBlock({
          type: "pie",
          data: { datasets: [{ data: [1, 2] }] },
        }),
        draws: false,
      },
      {
        // A closing tag cuts the block short: it is no longer JSON.
        words: "Cut short",
        block: `<script type="application/json" data-rufi-chart>{"type":"bar","data":{"labels":["</script><img src="${out}/after.png" alt="">"],"datasets":[{"data":[1]}]}}</script>`,
        draws: false,
      },
      {
        // Markup as text in valid JSON: Chart.js draws it as words.
        words: "Markup",
        block: chartBlock({
          type: "line",
          data: {
            datasets: [{ label: hostile, data: [{ ...point, text: hostile }] }],
          },
          options: { scales: { x: { type: "time" } } },
        }),
        draws: true,
      },
      {
        words: "Callbacks",
        block: chartBlock({
          type: "line",
          data: { datasets: [{ label: "x", data: [point] }] },
          options: {
            plugins: {
              tooltip: { callbacks: { label: ran, title: ran } },
              legend: { onClick: ran },
            },
            scales: { x: { type: "time" }, y: { ticks: { callback: ran } } },
            onHover: ran,
          },
        }),
        draws: true,
      },
      {
        words: "Prototype",
        block: `<script type="application/json" data-rufi-chart>{"type":"line","data":{"datasets":[{"label":"p","data":[{"x":1,"y":1,"text":"1"}],"__proto__":{"polluted":"yes"}}]},"options":{"__proto__":{"polluted":"yes"},"plugins":{"constructor":{"prototype":{"polluted":"yes"}},"tooltip":{"__proto__":{"polluted":"yes"}}}}}</script>`,
        draws: true,
      },
      {
        words: "Plugins",
        block: chartBlock({
          type: "line",
          data: { datasets: [{ label: "x", data: [point] }] },
          options: { scales: { x: { type: "time" } } },
          plugins: [{ id: "mine", beforeDraw: ran, afterDraw: ran }],
        }),
        draws: true,
      },
      {
        words: "Addresses",
        block: chartBlock({
          type: "line",
          data: {
            datasets: [
              {
                label: `${out}/label`,
                data: [point],
                backgroundColor: `url(${out}/fill.png)`,
              },
            ],
          },
          options: {
            scales: { x: { type: "time" } },
            plugins: {
              title: { display: true, text: `${out}/title` },
              legend: {
                labels: { font: { family: `url(${own}/font.woff?hba1c=6.4)` } },
              },
            },
            font: { family: `url(${out}/font.woff)` },
          },
        }),
        draws: true,
      },
    ];
    for (const { words, block } of probes) {
      await sendVisual(page, `<p id="words">${words}</p>${block}`, words);
    }
    await expect(cards(page)).toHaveCount(probes.length);
    for (const [at, { words, draws }] of probes.entries()) {
      const card = cards(page).nth(at);
      const broken = card
        .locator("..")
        .getByText("Part of this visual didn't load");
      // Its words still show.
      await expect(
        card.contentFrame().getByText(words, { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      if (!draws) {
        await expect(broken).toBeVisible({ timeout: 15_000 });
        continue;
      }
      // It drew its canvas cleanly with no error banner.
      const canvas = card.contentFrame().locator("canvas[aria-label]");
      await expect(canvas).toBeVisible({ timeout: 15_000 });
      await expect(broken).toHaveCount(0);
    }
    // Nothing of the JSON ran, and nothing was polluted.
    for (const at of probes.keys()) {
      const frame = await frameOf(cards(page).nth(at));
      expect(
        await frame.evaluate(() => ({
          ran: document.body.dataset["ran"] ?? "no",
          polluted: "polluted" in {},
          images: document.querySelectorAll("img[onerror]").length,
        })),
      ).toEqual({ ran: "no", polluted: false, images: 0 });
    }
    await page.waitForTimeout(250);
    expect(reached).toEqual([]);
    expect(toRufi.arrived).toEqual([]);
    await counterWorks(page, toRufi.arrived);
    expect(page.context().pages()).toHaveLength(1);
  } finally {
    toRufi.stop();
    outside.closeAllConnections();
    await new Promise((resolve) => outside.close(resolve));
  }
});

test("expanding a visual opens a wide sandboxed dialog and Escape dismisses it", async ({
  page,
  rufi,
}) => {
  await opened(page, rufi);
  const card = await sendVisual(
    page,
    '<div class="rufi-card"><p>Blood pressure trend</p></div>',
    "Blood pressure trend",
  );

  const wrapper = card.locator("..");
  await wrapper.hover();
  const expand = wrapper.getByRole("button", {
    name: "Expand visual",
  });
  await expect(expand).toBeVisible();
  await expand.click();

  const dialog = page.getByRole("dialog", { name: "Visual" });
  await expect(dialog).toBeVisible();
  const expandedFrame = dialog.locator("iframe[title='Expanded visual']");
  await expect(expandedFrame).toHaveAttribute("sandbox", "allow-scripts");
  const expandedText = expandedFrame
    .contentFrame()
    .getByText("Blood pressure trend");
  await expect(expandedText).toBeVisible({ timeout: 15_000 });

  // Focus inside the opaque iframe and verify Escape still closes the dialog.
  await expandedText.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("a visual supports standard Tailwind palette colours and shadows alongside Rufi semantic tokens and dark mode", async ({
  page,
  rufi,
}) => {
  await opened(page, rufi);
  await page.evaluate(() => {
    document.documentElement.dataset["appearance"] = "light";
  });
  const card = await sendVisual(
    page,
    [
      '<div class="space-y-2 p-2">',
      '  <div id="tw-palette" class="rounded-lg bg-sky-500 text-slate-700 dark:bg-slate-800 shadow-md p-3">Palette check</div>',
      '  <div id="rufi-tokens" class="rounded-lg border border-line bg-surface text-ink p-3">',
      '    <span id="chart-swatch" class="inline-block size-3 bg-chart-1"></span> Semantic check',
      "  </div>",
      "</div>",
    ].join("\n"),
    "Palette check",
  );

  const frame = await frameOf(card);
  const readStyles = () =>
    frame.evaluate(() => {
      const palette = getComputedStyle(
        document.getElementById("tw-palette") as Element,
      );
      const semantic = getComputedStyle(
        document.getElementById("rufi-tokens") as Element,
      );
      const swatch = getComputedStyle(
        document.getElementById("chart-swatch") as Element,
      );
      return {
        theme: document.documentElement.dataset["theme"],
        paletteBg: palette.backgroundColor,
        paletteColor: palette.color,
        paletteShadow: palette.boxShadow,
        semanticBg: semantic.backgroundColor,
        semanticColor: semantic.color,
        swatchBg: swatch.backgroundColor,
      };
    });

  await expect
    .poll(async () => {
      const s = await readStyles();
      return (
        s.paletteBg !== "rgba(0, 0, 0, 0)" &&
        s.paletteBg !== "transparent" &&
        s.paletteShadow !== "none" &&
        s.semanticBg !== "rgba(0, 0, 0, 0)" &&
        s.swatchBg !== "rgba(0, 0, 0, 0)"
      );
    })
    .toBe(true);

  const light = await readStyles();
  expect(light.theme).toBe("light");
  expect(light.paletteColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(light.semanticColor).not.toBe("rgba(0, 0, 0, 0)");

  await page.evaluate(() => {
    document.documentElement.dataset["appearance"] = "dark";
  });

  await expect
    .poll(async () => {
      const dark = await readStyles();
      return (
        dark.theme === "dark" &&
        dark.paletteBg !== light.paletteBg &&
        dark.semanticBg !== light.semanticBg &&
        dark.swatchBg !== light.swatchBg
      );
    })
    .toBe(true);
});

test("a native details disclosure inside a visual opens on click and grows the frame height alongside a Chart.js JSON chart", async ({
  page,
  rufi,
}) => {
  await opened(page, rufi);
  await page.evaluate(() => {
    document.documentElement.dataset["appearance"] = "light";
  });
  const html = [
    '<div class="rufi-card space-y-3">',
    '  <p class="text-sm font-semibold text-ink">CRP trend</p>',
    chartBlock({
      type: "line",
      data: {
        datasets: [
          {
            label: "CRP",
            borderColor: "var(--chart-1)",
            backgroundColor: "var(--chart-1)",
            data: [
              { x: "2026-01", y: 8.2, text: "8.2 mg/L" },
              { x: "2026-02", y: 6.1, text: "6.1 mg/L" },
            ],
          },
        ],
      },
      options: {
        scales: { x: { type: "time" } },
      },
    }),
    '  <details id="rows" class="rounded-lg border border-line bg-side p-2">',
    '    <summary class="cursor-pointer font-medium text-ink">Results</summary>',
    '    <div class="mt-3 space-y-2 text-ink">',
    "      <p>Mar 2026: &lt;5 mg/L</p>",
    "      <p>Feb 2026: 6.1 mg/L</p>",
    "      <p>Jan 2026: 8.2 mg/L</p>",
    "      <p>Dec 2025: 9.0 mg/L</p>",
    "    </div>",
    "  </details>",
    "</div>",
  ].join("\n");

  const card = await sendVisual(page, html, "CRP trend");
  const inside = card.contentFrame();
  const canvas = inside.locator("canvas[aria-label]");
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  await expect(
    card.locator("..").getByText("Part of this visual didn't load"),
  ).toHaveCount(0);

  const frame = await frameOf(card);
  // Confirm var(--chart-1) resolved to the themed teal colour on the canvas instead of black.
  await expect
    .poll(() =>
      frame.evaluate(() => {
        const el = document.querySelector("canvas[data-rufi-chart]");
        if (!(el instanceof HTMLCanvasElement)) return false;
        const ctx = el.getContext("2d");
        if (!ctx || el.width === 0 || el.height === 0) return false;
        const { data } = ctx.getImageData(0, 0, el.width, el.height);
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i] ?? 0;
          const g = data[i + 1] ?? 0;
          const b = data[i + 2] ?? 0;
          const a = data[i + 3] ?? 0;
          if (a > 180 && b > r + 40 && g > r + 40) return true;
        }
        return false;
      }),
    )
    .toBe(true);

  const heights = async () => {
    const box = await card.boundingBox();
    const bodyHeight = await frame.evaluate(() =>
      Math.ceil(document.body.getBoundingClientRect().height),
    );
    return { frameHeight: box?.height ?? 0, bodyHeight };
  };

  await expect
    .poll(async () => {
      const { frameHeight, bodyHeight } = await heights();
      return frameHeight > 0 && frameHeight >= bodyHeight;
    })
    .toBe(true);
  const before = await heights();

  await inside.locator("summary").click();
  await expect(inside.getByText("Mar 2026: <5 mg/L")).toBeVisible();

  await expect
    .poll(async () => {
      const { frameHeight, bodyHeight } = await heights();
      return frameHeight > before.frameHeight + 40 && frameHeight >= bodyHeight;
    })
    .toBe(true);
});

test("a visual taller than 800px expands to its full height in Chat without an inner scrollbar", async ({
  page,
  rufi,
}) => {
  await opened(page, rufi);
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Rufi", exact: true })
    .click();
  await expect(page).toHaveURL(/\/people\/asha\/chat$/);

  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  await expect(box).toBeVisible();
  await box.fill(
    withVisual(
      '<div class="rufi-card"><div style="height: 1100px">Tall visual</div></div>',
    ),
  );
  await box.press("Enter");

  const card = page
    .getByRole("log", { name: "Messages" })
    .locator(".reply iframe[title='Visual']")
    .last();
  await expect(
    card.contentFrame().getByText("Tall visual", { exact: true }),
  ).toBeVisible({ timeout: 15_000 });

  const frame = await frameOf(card);
  await expect
    .poll(async () => {
      const rect = await card.boundingBox();
      const metrics = await frame.evaluate(() => ({
        bodyHeight: Math.ceil(document.body.getBoundingClientRect().height),
        scrollHeight: document.documentElement.scrollHeight,
        innerHeight: window.innerHeight,
      }));
      const frameHeight = rect?.height ?? 0;
      return (
        frameHeight >= 1100 &&
        frameHeight >= metrics.bodyHeight &&
        metrics.scrollHeight <= metrics.innerHeight + 1
      );
    })
    .toBe(true);
});

test("charts respect padded cards, Tailwind fixed heights, and the 340px wide desktop cap across width switches", async ({
  page,
  rufi,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await opened(page, rufi);
  await page.evaluate(() => {
    localStorage.setItem("rufi.chatWidth", "compact");
  });
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Rufi", exact: true })
    .click();
  await expect(page).toHaveURL(/\/people\/asha\/chat$/);

  const chartJson = JSON.stringify({
    type: "bar",
    data: {
      labels: ["2025", "2026"],
      datasets: [{ label: "Steps", data: [4200, 5100] }],
    },
    options: { aspectRatio: 1.35 },
  });
  const html = `
    <div class="space-y-4">
      <div class="rufi-card" id="padded-card">
        <script type="application/json" data-rufi-chart aria-label="Padded card chart">${chartJson}</script>
      </div>
      <section class="h-[240px]" id="tw-fixed">
        <script type="application/json" data-rufi-chart aria-label="Tailwind fixed chart">${chartJson}</script>
      </section>
      <div id="auto-plain">
        <script type="application/json" data-rufi-chart aria-label="Auto plain chart">${chartJson}</script>
      </div>
    </div>
  `;

  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  await expect(box).toBeVisible();
  await box.fill(withVisual(html));
  await box.press("Enter");

  const card = page
    .getByRole("log", { name: "Messages" })
    .locator(".reply iframe[title='Visual']")
    .last();
  await expect(card).toBeVisible({ timeout: 15_000 });
  const frame = await frameOf(card);

  const measure = () =>
    frame.evaluate(() => {
      const rect = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return { w: 0, h: 0 };
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      };
      return {
        padded: rect("#padded-card canvas"),
        twFixed: rect("#tw-fixed canvas"),
        autoPlain: rect("#auto-plain canvas"),
      };
    });

  // In Compact (700px column), all three charts settle cleanly:
  // - padded .rufi-card keeps normal desktop height (> 200px, not collapsed to 150px)
  // - Tailwind h-[240px] fits within 240px once compiled
  // - plain auto chart stays <= 345px
  await expect
    .poll(async () => {
      const m = await measure();
      return (
        m.padded.h >= 220 &&
        m.padded.h <= 345 &&
        m.twFixed.h >= 230 &&
        m.twFixed.h <= 245 &&
        m.autoPlain.h >= 220 &&
        m.autoPlain.h <= 345
      );
    })
    .toBe(true);

  // Switch from Compact to Full via Settings (or storage + reload) and verify
  // widening does NOT bypass the 340px desktop cap.
  await page.evaluate(() => {
    localStorage.setItem("rufi.chatWidth", "full");
    window.dispatchEvent(
      new StorageEvent("storage", { key: "rufi.chatWidth", newValue: "full" }),
    );
  });

  await expect
    .poll(async () => {
      const m = await measure();
      return (
        m.autoPlain.w >= 900 &&
        m.autoPlain.h <= 345 &&
        m.padded.h >= 220 &&
        m.padded.h <= 345 &&
        m.twFixed.h >= 230 &&
        m.twFixed.h <= 245
      );
    })
    .toBe(true);
});

test("interactive visual actions open allowlisted Rufi pages, pre-fill and focus the composer without auto-sending, and reject hostile targets", async ({
  page,
  rufi,
}) => {
  await opened(page, rufi);
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Rufi", exact: true })
    .click();
  await expect(page).toHaveURL(/\/people\/asha\/chat$/);

  const html = [
    '<div class="rufi-card space-y-2">',
    "  <p>Metabolic summary</p>",
    '  <button id="ask-btn" data-rufi-ask="  Compare\nLDL\tand ApoB  ">Ask about LDL</button>',
    '  <div id="open-followups" data-rufi-open="rufi:/follow-ups">Review follow-ups</div>',
    '  <button id="open-hba1c" data-rufi-open="rufi:/tests/tst-hba1c">Open HbA1c</button>',
    '  <button id="open-settings" data-rufi-open="rufi:/settings/profile">Open Profile Settings</button>',
    '  <button id="bad-https" data-rufi-open="https://evil.example/steal">Bad https</button>',
    '  <button id="bad-js" data-rufi-open="javascript:alert(1)">Bad js</button>',
    '  <button id="bad-person" data-rufi-open="rufi:/people/ravi/tests/tst-hba1c">Bad person</button>',
    '  <button id="bad-traversal" data-rufi-open="rufi:/tests/%2e%2e/people/ravi">Bad traversal</button>',
    '  <button id="bad-query" data-rufi-open="rufi:/tests/tst-hba1c?hba1c=6.4">Bad query</button>',
    '  <div id="bad-empty-ask" data-rufi-ask="   ">Empty ask</div>',
    "</div>",
  ].join("\n");

  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  await expect(box).toBeVisible();
  await box.fill(withVisual(html));
  await box.press("Enter");
  await expect(box).toHaveValue("");

  const card = page
    .getByRole("log", { name: "Messages" })
    .locator(".reply iframe[title='Visual']")
    .last();
  const inside = card.contentFrame();
  await expect(
    inside.getByText("Metabolic summary", { exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);

  // Sanitizer keeps valid attributes (with keyboard accessibility on non-buttons) and strips hostile ones.
  await expect(inside.locator("#open-followups")).toHaveAttribute(
    "role",
    "button",
  );
  await expect(inside.locator("#open-followups")).toHaveAttribute(
    "tabindex",
    "0",
  );
  for (const id of [
    "#bad-https",
    "#bad-js",
    "#bad-person",
    "#bad-traversal",
    "#bad-query",
  ]) {
    await expect(inside.locator(id)).not.toHaveAttribute("data-rufi-open");
    await inside.locator(id).click();
  }
  await expect(inside.locator("#bad-empty-ask")).not.toHaveAttribute(
    "data-rufi-ask",
  );
  await inside.locator("#bad-empty-ask").click();
  await expect(page).toHaveURL(/\/people\/asha\/chat$/);
  await expect(box).toHaveValue("");

  // Spoofed postMessage not originating from the visual iframe is ignored.
  await page.evaluate(() => {
    window.postMessage({ type: "rufi-open", url: "rufi:/follow-ups" }, "*");
    window.postMessage({ type: "rufi-ask", prompt: "Spoofed prompt" }, "*");
  });
  await page.waitForTimeout(100);
  await expect(page).toHaveURL(/\/people\/asha\/chat$/);
  await expect(box).toHaveValue("");

  // Clicking data-rufi-ask pre-fills and focuses the composer without auto-sending,
  // and a held Enter repeat arriving in the focused composer never auto-submits.
  const entriesBefore = await page
    .getByRole("log", { name: "Messages" })
    .locator("[data-entry]")
    .count();
  await inside.locator("#ask-btn").click();
  await expect(box).toHaveValue("Compare LDL and ApoB");
  await expect(box).toBeFocused();
  await box.dispatchEvent("keydown", { key: "Enter", repeat: true });
  await page.waitForTimeout(200);
  await expect(box).toHaveValue("Compare LDL and ApoB");
  await expect(
    page.getByRole("log", { name: "Messages" }).locator("[data-entry]"),
  ).toHaveCount(entriesBefore);

  // Clicking data-rufi-open for Settings opens the Settings dialog over the page.
  await inside.locator("#open-settings").click();
  await expect(page).toHaveURL(/\/people\/asha\/chat\?settings=general$/);
  const settingsDialog = page.getByRole("dialog", { name: "Settings" });
  await expect(settingsDialog).toBeVisible();
  await settingsDialog.getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(/\/people\/asha\/chat$/);

  // Activating a non-button data-rufi-open element via Enter navigates inside Rufi.
  await inside.locator("#open-followups").focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/people\/asha\/follow-ups$/);

  // Go back to Chat and click data-rufi-open for a specific test page.
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Rufi", exact: true })
    .click();
  await expect(page).toHaveURL(/\/people\/asha\/chat$/);
  await expect(card.contentFrame().locator("#open-hba1c")).toBeVisible({
    timeout: 15_000,
  });
  await card.contentFrame().locator("#open-hba1c").click();
  await expect(page).toHaveURL(/\/people\/asha\/tests\/tst-hba1c$/);
});
