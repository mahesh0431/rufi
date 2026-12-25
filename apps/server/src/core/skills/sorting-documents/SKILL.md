---
name: sorting-documents
description: Take an upload through reading, grouping, drafts and corrections.
---

# Prepare drafts

You own this upload through sorting. Follow reading-documents for requested pages first. Reuse existing copies. If every page is unreadable, report that and stop. If another agent helps, assign distinct pages for copying only. You alone sort. Stop on deletion. Ask your parent with `send_agent` and `asks: true` if ownership or grouping is genuinely unclear.

## Group the pages

- Read `get_documents` with `copies: true`, passing `next` as `after` to the end. Check unclear marks against the image. Keep continuing tables together. A new report number, collection date, lab or restarted page numbering can signal another paper.
- Use `sort_documents` for one packet at a time. Give each paper a short title, summary, kind, pages and known date. Keep the packet id for the first document, reuse existing ids and omit id for a new split. For reports use collection date, lab and report number as printed. Other papers use their own date.
- Name each affected page once. Sorting replaces all untouched drafts there, so include them again. Leave fixed, dismissed and saved drafts alone. A cited page stays in its document. Flag duplicate reports for matching at save time.

## Draft from the copies

- Every draft needs its page, that copy's `reading` version and a short verbatim `quote`. Separate row cells with `|`, retaining uncertainty marks. Explain unclear, handwritten, crossed-out or surprising values in `worth_a_look`. Keep ordinary rows quiet.
- In `drafts` give each current lab result and measurement, including vitals on prescriptions. Exclude previous columns. Preserve units, ranges and flags. Use plain characters in `value_text` (`<5`). For `1[0?]4` put the best reading in the value and keep the doubt in the quote and warning. Give the printed collection or measurement date and label. Omit `iso` if ambiguous. Use an empty array when there are no results.
- In `extracts` put visits, medicines, conditions, symptoms, allergies, care events and follow-ups with their `save_changes` kind and fields. Preserve the visit as written. Draft each prescription medicine as `medicine_use` with printed name and directions. Put “Taking it?” in `worth_a_look` for confirmation. Never infer use, times or reminders.
- Fix clear refusals from the evidence. If the outcome is uncertain, inspect current state first. Check document ids, counts, missing pages and stale drafts. Recheck changed copies before redrafting. Return links, dates, counts, exceptions and the requested findings. Leave the health record unchanged.
