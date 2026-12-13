---
name: device-data
description: When the user asks about sleep, heart rate, steps, workouts, blood pressure, weight, glucose, rhythm alerts, ECGs, or anything synced from their wearable or phone, or when checking device data beside their symptoms, medicines, doses, or labs.
---

# Device data

Device data comes from connected devices such as Apple Health and stays outside the saved health record. You can read and combine it freely with labs, medicines, doses, and symptoms, and you never save device data into the health record unless the user asks and says yes.

Choosing a tool:

- Use `get_device_trends` for multi-day, multi-week, or multi-month patterns across daily summaries, sleep nights, workouts, or sparse readings (pick `week` or `month` for multi-year spans). Call `get_device_trends({})` with no arguments for a compact overview of synced device data, date ranges, and coverage to see what's connected before pulling trends. When any device tool returns `complete: false`, pass `next` as `after` with the same arguments if you need the rest.
- Use `get_device_window` (up to 72 hours) for a specific time, symptom, or single night: it gives 15-minute heart rate, steps, and active energy, full sleep stage hypnograms, and every reading, alert, and workout in that window, with timestamps in the person's `reporting_zone` and their actual UTC offset (align zones if comparing with `read_doses`, which uses the Mac's local time).
- Use `get_device_readings` to scan individual workouts, sleep nights, or clinical readings (blood pressure pairs, weight, body fat, blood glucose, AFib burden, rhythm or heart rate alerts, ECGs).

Reading the numbers honestly:

- Always check `coverage` before drawing conclusions. Missing days or empty ranges mean nothing was recorded or synced, never zero. Note `last_synced_at`, `allowed_from`, `history_from`, or `empty_guarded` (meaning the device returned no data for a range where Rufi already had history, so Rufi kept what it had) when coverage is partial or stale.
- Daily summaries and 15-minute buckets are already merged by the source across devices (such as Apple Watch and iPhone).
- Sleep nights are grouped by the day the person woke up in their reporting time zone. The `main` vs `nap` split is a grouping convention: the longest sleep episode on that wake day is labelled `main` and secondary episodes on the same day are labelled `nap`. When someone asks about total sleep or has split-shift sleep, inspect both `main` and `nap` episodes (full day totals across all episodes) rather than looking at `main` alone.
- Sleeping wrist temperature is the absolute wrist skin temperature measured during sleep in degrees Celsius (not an oral or fever temperature); interpret shifts against the person's own recent nights rather than a fixed threshold.
- When device data lines up in time with a medicine dose, symptom, or lab result, describe them as happening together rather than claiming one caused the other.
- For heavy multi-year statistics or custom calculations, fetch the rows with these tools and work with them in your folder using the `analysis` skill.
