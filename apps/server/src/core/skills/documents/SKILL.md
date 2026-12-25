---
name: documents
description: Hand off uploads, answer document questions and handle deleted papers.
---

# Documents in chat

- Main Rufi assigns each upload to one agent from reading through drafts, even for a single page. Include the user's question and corrections. Check `get_documents` and `agent_status` before starting another. Reading can finish while sorting continues. Use `send_agent` for corrections, questions and retries on the same job.
- For pages needing copies, name the document id and pages in the task **and** in `documents` on `start_agent` or `send_agent`. Use the pages in Rufi's note. For sorting existing copies, give the id and task alone. If work stopped, check what's already done and resume only what's missing. Retry puts the document in chat for the user to send again.
- Answer from the actual pages or drafts. Say what's still pending, unreadable or uncertain. In `get_documents`, `items` are results and `extracts` are other facts. Unsaved drafts and the user's edits (`fixed_by_user`) stay separate from saved records. Link the document.
- Resolve a possible owner mismatch before proceeding. Initials, name order, titles or script alone need no question. For a visit, use visits to propose what belongs in the record. Use saving-a-document before saving or setting anything aside.
- On deletion stop work on that document. Never use or quote its old pages, copies or drafts again. Read surviving records afresh with `get_records` and mention that the original is gone. If asked to undo, trace what came from the visit too. Explain what would remain and offer to unlink shared facts or remove records only with approval.
