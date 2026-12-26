# Rufi's design

How Rufi looks, for the people and the agents who build its screens and pages. The values are in `tokens.css` beside this file; Rufi's mark is in `mark/`. The app (`apps/web`, and the desktop window around it) and the website read them from here, so a colour changes in one place.

The Rufi name and the mark, with everything in `mark/` (its code too), are not under the code's licence: see `TRADEMARKS.md` at the repository root. The tokens and this page are Apache 2.0 like the rest.

## Colour

Every colour comes from a token in `tokens.css`. Never write a colour value in a screen or a page; if no token fits, add one here first, with its job. In the app, Tailwind's own palette is off and lint refuses raw colours: the tokens are named for Tailwind in `apps/web/src/themes.css` (`bg-surface`, `text-ink`, …).

Light or dark is one block of values: light in `:root`, dark when `<html data-theme="dark">`, on screens only: paper is light, so a printed page keeps the light values in every theme. Each page sets `data-theme` before it paints, so it never shows the wrong theme first. The website is light only and never sets a theme.

### Appearance

In the app, the person picks **System**, **Light**, or **Dark** in Settings › Appearance (and in **This iPhone** on iPhone). Rufi uses one calm, soothing palette across Mac and iPhone — neutral surfaces with a teal accent and a curated 6-colour chart palette (`--chart-1` through `--chart-6`), tuned for both light and dark modes with WCAG AA contrast. One exception: in the Mac app, in the dark, the sidebar's `--muted` is lighter, because the window's sidebar material behind it is lighter than `--side`. Replies follow by themselves: a reply's visual takes these tokens by name (ADR 0034).

| Token                               | Its job                                                              |
| ----------------------------------- | -------------------------------------------------------------------- |
| `--page`                            | The page behind everything                                           |
| `--side`                            | The sidebar, and soft fills: code, activity, hover                   |
| `--surface`                         | Groups, fields and floating panels on the page                       |
| `--line`                            | Borders and dividers                                                 |
| `--ink`                             | Text, headings too                                                   |
| `--muted`                           | Quieter text and icons                                               |
| `--accent`                          | The one main action on a screen, and selection marks; the focus ring |
| `--accent-hover`                    | The main action under the pointer                                    |
| `--on-accent`                       | Text and icons on the accent                                         |
| `--accent-soft`                     | What is selected, and the person's own messages                      |
| `--accent-ink`                      | Links and selected text                                              |
| `--danger`, `--danger-soft`         | Only the last step of a delete that can't be undone                  |
| `--edge`, `--shade`, `--shade-menu` | The hairline and the shadows around floating panels and menus        |
| `--desk`                            | The desk an original page lies on                                    |
| `--hover`, `--chosen`               | A row under the pointer; the open page or row                        |
| `--mark`, `--mark-ink`              | Older or quieter marks: days before today; a small chart's line      |
| `--band`                            | The lab's printed range, behind a line                               |
| `--chart-1` .. `--chart-6`          | Calm multi-series chart and visual colours, tuned for light and dark |

The app's own greys are a little warmer than `:root`'s, and its muted text a little darker: one more block in `tokens.css`, for a page that sets `data-theme`. The iPhone uses the same ones (`Theme.swift`). The website keeps `:root`'s.

Rufi's own colours, for light pages (the website); they have no dark values and the app doesn't use them:

| Token                                | Its job                                                                  |
| ------------------------------------ | ------------------------------------------------------------------------ |
| `--body-text`                        | Running text on a reading page                                           |
| `--apricot`                          | Dots and lines                                                           |
| `--apricot-text`                     | Accent words in a large heading (large text only: it is 3.9:1)           |
| `--apricot-icon` on `--apricot-tint` | An icon on a pale apricot square                                         |
| `--periwinkle`                       | A soft panel on a light page                                             |
| `--facet`                            | The faint paper facets behind the website's first screen                 |
| `--facet-deep`                       | The faint paper facets behind the website's first screen, the deeper one |

Rules:

- **The accent is for doing; marigold is Rufi.** The theme's accent (blue on the website and in Blue, black in White, plum in Plum, …) is for the main action and for what is selected. Marigold is only the mark's fold: never a button, a chart or a result, and it has no token, so no screen can use it. On the website, apricot is for the accent words in large headings, the dots and the pale icon squares. Never an apricot button.
- **No clinical colour.** No red, amber, orange, green or pink that could read as a health status (good, borderline, bad), in any theme: a theme's accent must never look like a result.
- **One red, for one job:** the last step of a delete that can't be undone. Nowhere else on Rufi's own screens.
- **A reply's visual starts from Rufi's theme.** The AI draws it in HTML, and Rufi gives it the theme's tokens by their own names (`--page`, `--surface`, `--side`, `--line`, `--ink`, `--muted`, `--accent`, `--accent-soft`, `--accent-ink`, `--on-accent`, `--chart-1` .. `--chart-6`, `--font-ui`), in light and dark, alongside Tailwind's full colour and shadow scales for visual hierarchy (ADR 0037). Rufi's own screens stay strictly tokenized with no clinical colour and the one red for deleting, and Rufi AI's instructions still forbid colouring any health value good or bad by its own judgement — lab flags are shown as printed.
- **Calm greys, less black.** Pure ink is for the mark's dark ground only.
- **Contrast:** text keeps WCAG AA in every theme. Check a new pair before you use it.

## Charts

One chart draws a value over time on every screen, with the same rules in a reply's visual:

- The line is teal, with a ring at each value and a filled dot at the latest. Readings from home are a grey line behind the clinic's.
- The highest, the lowest and the latest value each say their value, as printed, and their date.
- The lab's printed range is a neutral band, never a colour, and only when the lab printed one. High and Low are the lab's words, in a plain tag.
- Days are grey bars, with teal only for the newest or chosen one.

## Type

Two font roles, as family stacks in the tokens; sizes and weights stay with each medium.

- `--font-ui`: the Mac's system font, for the app. The app is a 13 px desktop UI.
- Rufi AI's replies are Markdown at Rufi's 13 px scale in `--font-ui`; a visual in one gets the same font and size, so it reads like the messages around it.
- `--font-brand`: Inter (variable), for the website. The website is a 16 px reading page; headings heavy (about 750–780) with tight letter spacing, body text regular.

## Icons

Lucide, everywhere (`lucide-react` in the app). One icon set, the same stroke; no second set beside it.

## The mark

Rufi is a living page: a rounded sheet of warm paper that rises from the bottom edge, its top right corner folded over, with two calm pill eyes. It has no mouth, no blush, no ears and no signs around it. What it says, it says with how far it stands up, how it leans, its fold and its eyes.

**Draw it only from the source.** `mark/rufi.js` is the one source: `svg(options)` returns a complete SVG, named "Rufi" for screen readers. Import it (`@rufi/brand/mark`), or use the generated files in `mark/assets/`. Never redraw, trace or copy the shapes into another file or project. To change the mark, change `rufi.js` once; every palette, size and expression follows.

```js
import { svg, peek, live, follow, stencil } from "@rufi/brand/mark";
svg({
  palette: "light", // or "dark"
  expression: "calm", // see below
  size: 256,
  ground: "tile", // "tile" (the app icon), "circle" (a badge), "square" (full-bleed, for a system that cuts its own shape) or "none"
  motion: false, // leave out for the expression's own motion
});
peek({ palette: "light", expression: "greeting", width: 176, depth: 20 }); // behind an edge of the screen, no ground: see "Peeking"
const rufi = live(svgElement, { expression: "calm" }); // it moves: blinks, glances, follows the pointer
rufi.set("thinking"); // the page, the fold and the eyes move smoothly into the new expression
rufi.stop();
const stop = follow(svgElement); // or only the pointer: stop() ends it
stencil("ready", 18); // one colour: "ready", "working" or "asleep"
```

Motion needs `@rufi/brand/mark/motion.css` on the page. Without `live()` the drawing still moves by CSS alone (blinks, the fold, looks); `live()` adds the smooth changes between expressions and the pointer, with one animation frame per screen refresh, so use it for a large mark people look at (behind the message box, the website), not for a small one in a list. The eyes follow the pointer only on the website: in the app, pass `pointer: false`. Under reduced motion both keep it still.

### The shape

- **One fold, part of the page.** The crease is part of the page's outline, and the fold is cut by that outline, so it never sticks out, also while it moves.
- **It comes from the edge.** In the app, Rufi always rises from behind an edge, and on the round badge the page reaches the bottom. Only the app icon shows the whole page, with even margins and its eyes in the middle, and it keeps still.
- **Two fuller eyes, a little left of the middle** (centred on the app icon). They are the only thing on the page.

### Palettes

| Key     | Name                | Ground    | Page      | Fold      | Eyes      | Use                                          |
| ------- | ------------------- | --------- | --------- | --------- | --------- | -------------------------------------------- |
| `light` | Midnight & Marigold | `#1E2638` | `#FAF5EB` | `#F2AC3B` | `#1B2028` | The app icon, the light theme, paper, a page |
| `dark`  | Quiet Paper         | `#10141C` | `#DFD7C8` | `#EDA434` | `#1B2028` | The dark app icon and the dark theme         |

- In the dark Rufi is the same page, dimmed so it doesn't glare: never a dark page with light eyes.
- On its dark ground a pale rim (white at 10%, at least a pixel wide) keeps the edge on a black screen. iOS draws that edge on its icons itself, so the iPhone's icon has none of its own.
- The tile is for the app's icon and the favicon only, never on a screen of the app. The round badge is for a control or a sheet that names Rufi (Ask Rufi, a question opened again).
- Without a ground, `peek()` draws a fine warm line around the page (a pale one in the dark), and the screen adds a soft shadow, so the bone paper stays crisp on white.
- No stethoscope or other medical sign: Rufi keeps the record and prepares a person for the doctor; it is not the doctor.

### Peeking

In the app Rufi has no tile: it is a sheet of paper tucked behind something real, whose edge covers its lower end. `peek()` draws it, and `PEEKS` has the poses for it.

| Key                        | Behind what                               | What it does                                  |
| -------------------------- | ----------------------------------------- | --------------------------------------------- |
| `greeting`                 | The empty chat's box; the pairing card    | Stands tall, a little right of the middle     |
| `asking`                   | The top left rim of Rufi's own question   | A curious 4° tilt, the fold perked            |
| `scanning`                 | The right of the box while the AI works   | The eyes go gently left to right              |
| `tucked`                   | The right of the box while out of reach   | Low, the eyes shut                            |
| `waiting`                  | The empty Documents card                  | Leans a little, looking down at the card      |
| `reaching`, `reachingLeft` | The same card, with a file over the page  | Stretches toward the file's side              |
| `hanging`, with `hang`     | The top of the iPhone, on pull to refresh | Hangs like a bookmark, its fold at the bottom |
| `ducked`                   | Any of them                               | Down behind the edge: where it rises from     |

- **One Rufi on a screen.**
- **Never over words.** The chat keeps room for it above the box; it ducks when the person scrolls up, and when something else stands over the box.
- A page with nothing to peek from (the first run, an empty list) has Rufi small, standing on a line.

### The stencil

For a menu bar or a control: one colour on an 18 px grid, with the same page, fold and eyes over a line. `ready` stands on the line, `working` lifts off a broken line, `asleep` is low with its eyes shut. It takes the colour of the text around it and never moves.

### Expressions and motion

The face reacts to Rufi's own work, never to a person's health: beside a result, high or low, it is `steady`, with calm eyes and the fold at rest. The eyes are open, a little lowered, or shut. They smile (^ ^) for about a second when Rufi found something or a job is done, then they are calm again.

| Key         | When                                  | What it does                                |
| ----------- | ------------------------------------- | ------------------------------------------- |
| `calm`      | The logo; idle                        | Blinks, sometimes twice; the fold stirs     |
| `hello`     | First run, a new chat                 | Rises; the fold perks up                    |
| `listening` | The person is speaking                | Leans in; the fold moves with the voice     |
| `typing`    | The person is typing                  | Looks down along a line                     |
| `thinking`  | The AI is working                     | Leans the other way; looks up, side to side |
| `reading`   | Reading a report the person added     | The eyes go along each line, left to right  |
| `found`     | Found something: curious, not alarmed | ^ ^ for a second; the fold flutters         |
| `question`  | Rufi needs the person to decide       | A curious lean, one eye a little taller     |
| `done`      | A job is finished                     | ^ ^ for a second, a hop; the fold flutters  |
| `playful`   | A light moment; rarely                | ^ ^ for a second, a lean; the fold flutters |
| `tip`       | A hint                                | Glances up at its fold, which perks up      |
| `steady`    | A serious topic, a result             | Only blinks                                 |
| `sorry`     | Rufi could not do it                  | A little lower, the eyes down               |
| `sleepy`    | About to pause                        | Low, the eyes shut; breathes                |
| `resting`   | Paused or offline                     | Tucked at the edge, the eyes shut; breathes |
| `alert`     | Something new came in                 | Rises; the fold perks up                    |

- **Always respect reduced motion:** nothing moves and the eyes don't follow, also when the setting changes while the page is open (`motion.css` and `live()` do this). Rufi goes straight to each expression's settled pose, without the ^ ^.
- While a reply runs, the chat's AI can choose a face for a moment of the conversation (the `show_face` tool); Rufi shows it from behind the message box in place of `scanning`.

### The generated files

`mark/assets/` holds the files to use without code, kept in git: both palettes as SVGs (the page alone, the app tile, the badge, every expression moving), the app icon PNGs (1024 to 16 px, and dark), the Mac icon on the Mac's icon grid (`png/mac-icon-512.png`, the desktop app's Dock and bundle icon), the favicons, the stencil and the iPhone app's pictures (`ios/`: its light, dark and tinted icon, the badge, Rufi resting, and the peeks, each as the page and its eyes so the eyes can blink). Never edit them by hand: change the source, then

```sh
pnpm --filter @rufi/brand regenerate
```

It also copies `ios/` into the iPhone app's asset catalogue. It needs Playwright's Chromium (`pnpm exec playwright install chromium`); without it, it stops before it changes anything. `mark/preview.html` is a playground for palettes, expressions, grounds and motion: open it through a local server, because a browser won't load modules from a plain file.

## Tried and dropped

So nobody tries these again without a new reason:

- The folded-paper dog, Rufi's first mark, and every other animal: no snout, no ears.
- A stethoscope on or around Rufi, in any form.
- A mouth, a smile or blush on the page.
- In the dark: a cyan page, or a dark page with light eyes.
- Signs beside the mark (dots, a question mark, sparkles, z z).
- A check mark sign when Rufi is clicked on the website.
- Ink main buttons on the website and in Blue: the blue accent stays the action colour there. (White, a theme the person picks, has black ones.)
- Warm cream backgrounds, and dark bands or a dark mode on the website. (Sand, a theme the person picks in the app, is warm on purpose.)

## Later

- Name-and-mark lockups.
- Sharing weights, radius and shadow shapes between the app and the website, when a real need comes.
