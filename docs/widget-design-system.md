# Rufi widget design system

Use these six rules for built-in and custom widgets. They apply Apple’s [widget design guidance](https://developer.apple.com/design/human-interface-guidelines/widgets) to Rufi’s layouts. The dimensions below are Rufi’s reference sizes in points. WidgetKit provides the actual space on each device.

## 1. Give each size a limit

A zone is a group of information someone can read at a glance. A value, its chart and a short comparison can share one zone. Home Screen previews have a 12 pt margin on each side. A design starts at the top of that area. Focus uses the same sizes, with a 24 pt corner.

| Family                  | Preview   | Usable area       | What fits                                                        |
| ----------------------- | --------- | ----------------- | ---------------------------------------------------------------- |
| Small                   | 158 × 158 | 134 × 134         | One zone with one visual, one value and at most one quiet line   |
| Medium                  | 338 × 158 | 314 × 134         | Up to two zones, side by side or a short strip above a main area |
| Large                   | 338 × 354 | 314 × 330         | Up to three zones with space between them                        |
| Lock Screen rectangular | 158 × 72  | 158 × 72          | One focus, either two short lines or one dose with its action    |
| Lock Screen circular    | 64 × 64   | Inside the circle | One mark and a short value, inset from the mask                  |
| Lock Screen inline      | 158 × 20  | 158 × 20          | One icon and a short phrase                                      |

The Lock Screen has one design per widget, because iOS draws it in one tint.

## 2. Use one layer of cards

Minimal uses a single flat surface. Start lists at the top even when there’s only one dose. Set counts in plain text, underline the active tab and leave the page arrows unboxed. Only Take and Undo use filled capsules.

Visual can use background art. The widget already provides a surface. Put titles and readings directly on its background when contrast allows. Use at most one layer of frosted or tonal cards. Group related rows on a single surface and reserve capsules for controls.

## 3. Align curves and leave space

Subtract the outer padding from the outer corner radius. With a 24 pt preview radius and 12 pt padding, use an 11–12 pt radius for the inner card. Leave 8–12 pt between zones and 10–12 pt inside cards. Keep rings, marker dots, icons and shadows at least 3–4 pt inside their bounds. Check the ends of an arc with its marker visible.

## 4. Keep three levels of type

- Use 20–28 pt bold rounded type for the main reading.
- Use 13–14 pt semibold type for names, headings and secondary readings.
- Use 10.5–11.5 pt medium type for times, averages, differences and weekday labels.

Each signal keeps one hue in both styles and in the app: Sleep teal, Steps indigo, Resting HR coral and HRV green. Use the `sleep`, `steps`, `restingHr` and `hrv` colour tokens, and `sleepQuiet` or `stepsQuiet` for the days before. Differences from an average stay in the quiet ink, never green or orange.

Draw daily totals (Sleep and Steps) as bars from zero and Resting HR and HRV as lines. Place lab results by date and mark each one. Draw the printed range behind them as a neutral grey band, never in a colour that could read as good or bad. Draw pairs such as blood pressure as bars from the low end to the high end. The Sleep ring runs from 0 to 10 hours with a tick at the seven-day average.

Show each unit once. For example, a reading labelled “Steps” needs only “8,420” beside it.

## 5. Give controls room

Keep Take, tabs and page controls clear of borders and artwork. List doses by time only, so a tap never moves a row. Open on the first dose left with `pageExpr`. Turn pages in Large only; Medium counts the doses left and links to Medicines with `overflowURL`. In Morning Brief Medium, use one strip for readings and one row for the next dose. Separate them with a hairline in Minimal and a single card in Visual. When there’s nothing to take, show the completed state or next follow-up. Keep longer lists and separate follow-up or Ask areas for Large or a dedicated widget such as Today’s Doses.

## 6. Inspect the rendered layouts

Run the iOS `bundledFamiliesRenderInLightAndDark` test and inspect the attached images at their intended size in both appearances. Check every family and tab, including the circular mask. Try a dose such as “08:00 Metformin 500 mg”, a longer name, missing readings, no doses and a completed day. Check for clipped text, overlapping controls and markers that cross an edge. Measure text contrast against the rendered surface, including capsule fills and gradients. Rufi targets at least 4.5:1 in both appearances.

Keep each JSON file within 32 KiB. The root allows 12 levels and 128 nodes. Background art allows 8 levels and 48 nodes. `WidgetLimits` counts repeated rows at the largest possible page size and rejects an expression it can’t read. Expressions take paths, `!`, `&&`, `||`, parentheses, comparisons, `if`, `exists`, `ratio` and `clamp`. A missing reading stays missing and shows as a dash.
