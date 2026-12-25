---
name: reading-documents
description: Copy assigned pages from their images and save the reading before interpretation.
---

# Copy the evidence

- Read each assigned image with `get_documents` (document and page). PDF text can confirm a character. Where it differs, copy the image and mark the difference. Reopen hard-to-read print with `full_size: true` only where needed. That view decides.
- Copy everything in Markdown, including headings, dates, stamps, footers, page numbers and notes. Preserve spelling, units, ranges, flags and values like `<0.01` or `3,40`. Keep tables aligned, blank cells blank and previous values in their own column. Use HTML for merged cells. Leave interpretation for sorting.
- Mark uncertainty in place, e.g. `2[3?]6`, `[unclear: cut off]` or `~~142~~ [handwritten: 138]`. Never silently correct or fill a gap.
- For long work, keep page sections in `work/YYYY-MM-DD/<document id>.md` in the working directory. Recheck the image before revising a section after context loss. Only the upload's owner writes this shared file.
- Call `save_reading` with each page once, its copy and outcome. Use `read`, `nothing_here` for blank, or `unreadable` with `why` and whatever remains legible. Check returned page versions and outstanding pages. Repair a refusal from the image. After an uncertain call, check stored copies before retrying. Stop on deletion.
- If assigned only to copy, report pages and gaps. Otherwise continue with sorting-documents once the requested copies are ready.
