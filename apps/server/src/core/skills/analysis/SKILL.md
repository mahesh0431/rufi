---
name: analysis
description: Gather and compare data, calculate trends and prepare chart values or pictures.
---

# Analysis

- Main Rufi gives the whole calculation or comparison to one agent. Return the finding, method, dates, exact values, units, ranges, flags and sources needed to check it. For charts, return the requested points in Markdown. Main Rufi draws the visual.
- Use `query_health_data` for broad comparisons across records or months. Omit `sql` for the schema and counts. Filter or aggregate with a single read-only SELECT. Check for truncation. Use CSV for compact series or JSON to distinguish null from empty text.
- Keep one measure and unit per trend. Use `test_number` for comparable values while preserving printed values like `<5`. Missing days stay missing. Explain gaps and uncertainty. Coincidence in time alone cannot establish cause.
- Keep programs and data in the working folder. For Python use a local virtual environment. Keep personal data out of external analysis services.
- For an illustration, use a local PNG, JPEG, GIF or WebP as a Markdown image with a descriptive caption. Never use image generation for the user's numbers.
