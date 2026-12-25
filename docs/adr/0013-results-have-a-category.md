# 0013 · A test has one category

**Date:** 11 Oct 2026 · **Status:** accepted, updated for the record format in version 1

A lab glucose result and a reading from a home meter can have the same name. The person and Rufi choose which test each belongs to. Each test has one required category in `tests.category`, either `lab` or `measurement`. The result keeps the printed name and value. Pages, counts and receipts read the category through its test.

The Lab results page lists tests under their sections. Measurements groups readings by the day they were taken. A measurement on a prescription keeps its own date. The collection date on a lab report says nothing about when a blood pressure was taken.

Changing a test's category moves its whole series. To move one value, change its test and the numbers in that test's unit in one save. The result keeps its id, sources and printed fields. History records the change so it can be undone. See [ADR 0028](0028-each-result-is-in-a-test-the-ai-chooses.md).
