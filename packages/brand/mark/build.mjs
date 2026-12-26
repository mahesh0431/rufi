// The Rufi mark. Not under the Apache License: the Rufi name and everything in
// packages/brand/mark/ belong to mahesh0431. All rights reserved. See TRADEMARKS.md.

// Makes assets/ from the one source: the files people use without running code.
// Run after changing rufi.js or motion.css: pnpm --filter @rufi/brand regenerate
// (assets/ is kept in git; never edit it by hand). The PNGs need Chromium through
// Playwright; without it this stops before it touches assets/. Everything is made
// in a new folder first and takes the place of assets/ only when all of it is made; meanwhile the old assets/ waits
// beside it as assets.old-<pid>, so a build stopped halfway leaves it there to put back. Last, the iPhone app's pictures
// (assets/ios/) are copied into its asset catalogue, which can only read files of its own.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Rufi from './rufi.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, 'assets');
const NEW = path.join(here, `assets.new-${process.pid}`);
const CATALOGUE = path.join(here, '../../../apps/ios/Rufi/Assets.xcassets');
const NOTE = '<!-- The Rufi mark. Not under the Apache License: all rights reserved by mahesh0431. See TRADEMARKS.md. -->';

function fail(message, cause) {
  console.error(`No assets made: ${message}`);
  if (cause) console.error(cause);
  fs.rmSync(NEW, { recursive: true, force: true });
  process.exit(1);
}

// The renderer first: nothing is written or removed before it runs.
let browser;
try {
  const { chromium } = await import('@playwright/test');
  browser = await chromium.launch();
} catch (cause) {
  fail('Playwright\'s Chromium could not start. Run `pnpm install`, then `pnpm exec playwright install chromium`, and try again.', cause);
}

const css = fs.readFileSync(path.join(here, 'motion.css'), 'utf8');
const write = (f, s) => { fs.mkdirSync(path.dirname(path.join(NEW, f)), { recursive: true }); fs.writeFileSync(path.join(NEW, f), NOTE + '\n' + s + '\n'); };
// a moving SVG carries its own motion rules, so it works on its own (in a browser, or an <img>)
const moving = (s) => s.replace(/(<svg[^>]*>)/, `$1<style>${css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')}</style>`);
const still = (o) => Rufi.svg({ motion: false, ...o });

try {
  // both palettes: the page alone, the app tile, the round badge, and every expression moving
  for (const key of Object.keys(Rufi.PALETTES)) {
    write(`svg/${key}/mark.svg`, still({ palette: key, size: 512 }));
    write(`svg/${key}/app-icon.svg`, still({ palette: key, size: 1024, ground: 'tile' }));
    write(`svg/${key}/badge.svg`, still({ palette: key, size: 512, ground: 'circle' }));
    for (const ex of Object.keys(Rufi.EXPRESSIONS)) write(`svg/${key}/moving/${ex}.svg`, moving(Rufi.svg({ palette: key, expression: ex, size: 512 })));
  }
  write('favicon/favicon.svg', still({ size: 32, ground: 'tile' }));

  const page = await browser.newPage();
  // pad: the empty margin around the drawing, in pixels on each side; opaque: no see-through pixels, for an icon the system cuts itself
  async function png(svg, n, file, { pad = 0, opaque = false } = {}) {
    await page.setViewportSize({ width: n, height: n });
    await page.setContent(`<html><body style="margin:0;padding:${pad}px;background:transparent">${svg}</body></html>`);
    fs.mkdirSync(path.dirname(path.join(NEW, file)), { recursive: true });
    await page.screenshot({ path: path.join(NEW, file), omitBackground: !opaque, clip: { x: 0, y: 0, width: n, height: n } });
  }
  for (const n of [1024, 512, 256, 128, 64, 32, 16]) await png(still({ size: n, ground: 'tile' }), n, `png/app-icon-${n}.png`);
  for (const n of [1024, 512]) await png(still({ palette: 'dark', size: n, ground: 'tile' }), n, `png/app-icon-dark-${n}.png`);
  // the Mac's app icon: the tile on the Mac's icon grid (824 of 1024), so it sits in the Dock at the size of the others;
  // 512 px, the largest the Mac's own converter (sips) makes an .icns from
  await png(still({ size: 412, ground: 'tile' }), 512, 'png/mac-icon-512.png', { pad: 50 });
  for (const n of [16, 32, 48]) await png(still({ size: n, ground: 'tile' }), n, `favicon/favicon-${n}.png`);
  await png(still({ size: 180, ground: 'square' }), 180, 'favicon/apple-touch-icon.png', { opaque: true });

  // the stencil, for a menu bar or a control: 18 px, and twice that for a Retina screen
  for (const state of ['ready', 'working', 'asleep']) {
    write(`stencil/${state}.svg`, Rufi.stencil(state));
    await png(Rufi.stencil(state), 18, `stencil/${state}.png`);
    await png(Rufi.stencil(state, 36), 36, `stencil/${state}@2x.png`);
  }

  // the iPhone app. Its icon is square and full-bleed, as iOS cuts the shape: light, dark, and grey on nothing for iOS to tint
  await png(still({ size: 1024, ground: 'square' }), 1024, 'ios/AppIcon.appiconset/AppIcon.png', { opaque: true });
  await png(still({ palette: 'dark', size: 1024, ground: 'square' }), 1024, 'ios/AppIcon.appiconset/AppIcon-Dark.png', { opaque: true });
  const TINT = { bg: 'none', paper: '#F2F2F2', accent: '#A6A6A6', ink: '#1F1F1F', cast: '#000000', castAt: 0.35, foldAt: 0.3 };
  await png(still({ palette: TINT, size: 1024, ground: 'square' }), 1024, 'ios/AppIcon.appiconset/AppIcon-Tinted.png');
  // at the sizes and depths PeekingRufi.swift draws them
  const PEEKS = {
    PeekGreeting: { expression: 'greeting', width: 176, depth: 24 },
    PeekAsking: { expression: 'asking', width: 104, depth: 20 },
    PeekHanging: { expression: 'hanging', width: 104, hang: true },
  };
  for (const [key, end] of [['light', ''], ['dark', '-Dark']]) {
    write(`ios/Badge.imageset/Badge${end}.svg`, still({ palette: key, size: 32, ground: 'circle' }));
    // with no ground: resting on a line, and the peeks, each as the page and its eyes, so the app can blink them
    write(`ios/Resting.imageset/Resting${end}.svg`, Rufi.peek({ palette: key, expression: 'tucked', width: 72, depth: 0 }));
    for (const [name, o] of Object.entries(PEEKS)) for (const [part, more] of [['page', ''], ['eyes', 'Eyes']])
      write(`ios/${name}${more}.imageset/${name}${more}${end}.svg`, Rufi.peek({ palette: key, part, ...o }));
  }
} catch (cause) {
  await browser.close();
  fail('making them failed; assets/ is as it was.', cause);
}
await browser.close();

// The old assets/ steps aside, the new one moves in, and only then does the old one go; if the move fails, the old
// one comes back.
const OLD = path.join(here, `assets.old-${process.pid}`);
if (fs.existsSync(OUT)) fs.renameSync(OUT, OLD);
try {
  fs.renameSync(NEW, OUT);
} catch (cause) {
  if (fs.existsSync(OLD)) fs.renameSync(OLD, OUT);
  console.error(`No assets made: the new ones couldn't take the place of assets/, which is as it was. They are in ${NEW}.`);
  console.error(cause);
  process.exit(1);
}
fs.rmSync(OLD, { recursive: true, force: true });
fs.cpSync(path.join(OUT, 'ios'), CATALOGUE, { recursive: true });
console.log('assets/ written: svg/, png/, favicon/, stencil/, ios/ (and copied into the iPhone app)');
