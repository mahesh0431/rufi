# 0019 · Rufi AI sorts each read file and drafts its results; the reader only copies

**Date:** 18 Oct 2026, no page check and sorting in the person's reply 24 Oct 2026, drafts name their reading 29 Oct 2026 · **Status:** accepted

**26 Dec 2026.** The linked sub-agent responsible for an upload now saves the page copies first, then sorts the packet and prepares drafts. Main Rufi asks the person about uncertainties and handles approved saves.

A single PDF can contain two lab reports and a prescription. A date printed on the first sheet may apply to only one of them. A reader copies the pages and marks unclear text. Rufi AI reads these copies in the chat, decides which pages belong together, and can ask the person about anything uncertain. A match against the words on a page cannot establish whether a number is today's result or last year's comparison.

**One call, all or nothing.** `sort_documents` takes one packet at a time. Each group of pages names an existing document or makes a new one. The original document stays. Every page belongs to one document in the packet and keeps its original position. A page cited by a saved record stays in its document. A sort can leave pages for later. A repeat of the same call returns the first answer.

In the same transaction Rufi moves pages, updates the fields the caller supplied, replaces untouched drafts for the pages being sorted and marks those copies sorted. A draft the person fixed or set aside moves with its page. Deleting one of the documents leaves the others in place. See [ADR 0015](0015-deleting-a-document.md).

**Each draft names its copy.** A page keeps one Markdown copy. The tool's `reading` is its `copy_version`. Saving a fresh copy increments the version and clears the sort time. A draft from a previous copy stays identifiable and cannot be saved against the new one.

**One packet can contain several documents.** All share the original document's `packet_id`. Each can have a title and summary. `document_extracts` keeps the page, version, kind, original fields, current fields and quote. The document page's `items` are always lab results and measurements. Other kinds appear in `extracts`, so the iPhone can still read every result in a mixed document. A medicine on a paper can be a new use, a change or another source for one already saved. It counts as taken only after the person confirms it.
