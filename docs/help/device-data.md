# Device data

Device data is what your devices measure, such as your heart rate, steps, sleep, workouts, blood pressure, weight, glucose, and heart rhythm alerts from Apple Health. Rufi keeps it apart from your health record: nobody confirms each synced value in the chat, and Rufi AI reads it through dedicated read-only tools whenever you ask about trends, a specific time window, or recent readings. On your Mac, [Settings › iPhone & Health](rufi:/settings/iphone) › **Device data** shows your connected sources, **Keep values**, and **Clear**. This page says how your iPhone sends it, what Rufi keeps, how the AI reads it, and how Settings manages it.

Rufi on your iPhone sends it (see [Apple Health from your iPhone](#apple-health-from-your-iphone)). A developer can also put fictional device data in with the terminal (see [For developers](#for-developers)).

## Reading your charts

Focus, My Health and Signals on your Mac, Focus on your iPhone and the chat use the readings synced to your Mac. Check **Last synced** for their age. A gap means there was no reading. If two phones send steps for the same day, Rufi uses the one that synced most recently.

**Signals** has a chart each for sleep, resting heart rate, steps and active energy, by day, week or month: the highest and lowest day say their date, and the day you chose is teal. Your other signals are under them, by group. Blood pressure and weight are on **Vitals**, with the clinic's own (see [A test](record.md#a-test)).

**Main sleep** shows the longest sleep ending on that day. If you slept seven hours overnight and took a 40-minute nap, the chart shows seven hours and lists the nap separately.

## Apple Health from your iPhone

Pair Rufi on your iPhone with your Mac first (see [iPhone](iphone.md)). Then, on the iPhone, open **This iPhone** › **Apple Health** (or **Browse** › **Apple Health**).

1. Tap **Connect Apple Health**. Apple's own sheet asks which health data Rufi may read: daily and 15-minute summaries (heart rate, steps, active energy, resting heart rate, walking heart rate, HRV, SpO₂, respiratory rate, VO₂ max, sleeping wrist temperature, walking and running distance, exercise minutes, and flights climbed), individual readings (sleep stages, blood pressure, body weight, body fat, blood glucose, AFib burden, heart rhythm and hypertension alerts, and ECG classification), and workouts. Rufi only reads; it never writes to Apple Health. You can change what you allowed later in the Health app: tap your picture, then Apps › Rufi.
2. Once connected, the page shows a compact snapshot from Apple Health — latest heart rate, resting heart rate, today's steps, and last night's sleep (or `–` when absent).
3. Tap **Sync now** to start syncing right away. Rufi sends recent data first, then walks backwards month by month (newest first) to fill in older history while keeping the screen awake until you stop or it finishes. After connecting, Rufi also syncs automatically when you open the app, in the background via Apple Health updates and Background App Refresh when iOS allows, and when you unlock your iPhone if an update arrived while it was locked.

**Stop** stops at once. Nothing is lost or sent twice: each bookmark and date cursor advances only after your Mac saves the slice. The same happens if you leave Rufi, lock the iPhone, or your Mac can't be reached part way.

What a sync sends goes into this iPhone's own device source on the Mac, made at its first sync and named as the iPhone, under the person the iPhone was paired for. Summaries are already source-merged by Apple Health; readings and workouts are keyed by Apple's own IDs so resending never creates duplicates.

**Only recent history.** If you allowed Rufi to read only recent history in Apple's sheet, the page notes the cutoff date. If you allow more history later in the Health app (tap your picture, then Apps › Rufi), Rufi detects the earlier date automatically on the next sync — or tap **Read History Again** to re-read everything Apple Health allows from scratch.

The status line under **Sync now** stays calm and brief:

- **Synced 14:05** — up to date as of that time.
- **Filling history · Mar 2024** — backfilling older months toward the start of your history.
- **Unlock to sync** — iOS doesn't let apps read Apple Health while the iPhone is locked; Rufi retries when you unlock.
- **Can't reach Rufi** — check Rufi is open on your Mac and your connection is up, then tap **Sync now** or wait for the next sync.
- **Rufi lost its place in Apple Health.** Tap **Read History Again**.
- **Rufi on your Mac couldn't store this.** Look at Settings › Data › Device data on your Mac, for example for a full disk.
- **Update Rufi on your iPhone (or on your Mac) so they match.** The two were built for different versions: update the older one.

**No data from Apple Health** means Rufi found nothing it may read: either there is none, or you didn't allow it. Apple Health doesn't tell apps which.

Unpairing the iPhone, on either side, stops background observers, cancels any sync in progress, and clears all bookmarks on the phone; what it sent stays on your Mac. After pairing again, the first sync sends everything again, and your Mac keeps each item once. After a restore on your Mac, pair the iPhone again.

## What Rufi keeps

- **Device sources.** A source is one device, such as your iPhone, connected for one person for good. Its data goes only into that person's device data, with its reporting time zone saved on first sync so short trips don't shift daily history.
- **Summaries.** Source-merged daily totals and averages (steps, active energy, heart rate, resting heart rate, HRV, SpO₂, VO₂ max, respiratory rate, sleeping wrist temperature in °C, distance, exercise minutes, flights climbed), plus 15-minute UTC-aligned buckets for heart rate, steps, and active energy.
- **Readings.** Individual events and intervals keyed by the source's own ID: sleep stages, paired blood pressure, weight, body fat, blood glucose (with meal context), AFib burden, high/low heart rate and rhythm/hypertension alerts, and ECG classification.
- **Workouts.** Exercise sessions with activity, duration, distance, active calories, and average/max heart rate.
- **Sync coverage.** When each metric last synced, how far back history reaches, and whether an empty read from Apple Health was guarded so existing history stayed intact.

## How Rufi AI reads device data

In the chat, Rufi AI reads only the active person's device data, through bounded, read-only tools. What it reads goes to the AI service it runs on, like the parts of your health record it reads: your chat's model's or, for a sub-agent's work, its own model's (see [What goes to the AI](your-data-and-the-ai.md#what-goes-to-the-ai)). It can read:

- **Trends:** daily, weekly, or monthly summaries, nightly sleep totals (with circular bedtime averages), workouts, and sparse readings, alongside coverage so missing days are never treated as zero.
- **Time window (up to 72 hours):** 15-minute heart rate, steps, and active energy, single-night sleep stage hypnograms, and all clinical readings, alerts, and workouts returned in your reporting time zone with their UTC offset.
- **Readings list:** bounded, newest-first lists of clinical readings, workouts, or summarized sleep nights.
- **A calculation over many months:** device data beside your labs, medicines and doses, worked out in a temporary, read-only copy in your Mac's memory.

Sleep nights are worked out on read from stored sleep stage intervals: asleep intervals within 90 minutes cluster into one episode, one source wins each episode so Watch and third-party apps never double-count, and each episode belongs to the day you woke up (the longest is your main sleep; shorter ones are naps).

A day with no value means nothing was measured or sent that day, not zero. If Apple Health returns no data for a summary range where Rufi already has history (for example, if read permission was turned off), Rufi keeps what it has rather than erasing it.

## Settings › Data › Device data

The section shows once a device source exists: an iPhone's first sync makes one. Each source has one line: the system and device, the person, how many items Rufi has from it, and when it last synced. If Apple Health returned no data for some metrics while Rufi already had history, a short note says Rufi kept what it has; if Apple Health limits older history to a recent cutoff date, a note shows that date.

Click **Clear** next to a source to erase all synced device data from that source after confirming. Your iPhone can sync again later.

## Keep values

**Keep values** says how long Rufi keeps device data: **30 days**, **12 months** or **Forever** (the first choice). It is for everyone in this data folder. Values are aged by when they were measured: 30 days is the last 30 × 24 hours, 12 months the last 365 days.

When you choose a shorter time, Rufi says how many values it would delete, measured before which day, and asks. Nothing changes until you click **Delete**; then Rufi deletes them in the background, and from then on doesn't keep values older than that. Settings says **Deleting values older than you keep…** meanwhile, and you can go on using Rufi. **Cancel** keeps everything. A longer time saves at once, but what was deleted doesn't come back.

Older backups still hold what was deleted until Rufi prunes them, and the backup made before an upgrade keeps it until you delete it (see [Backups and export](backups-and-export.md)). Values that came in since the last backup are in none.

## What Rufi can't know

- A value the device deleted before it sent anything never reaches Rufi.
- A value Apple Health no longer has can't be sent again.
- A missing day is unknown, not zero.

## For developers

With Rufi closed, and `RUFI_HOME` set to a fictional data folder:

1. `pnpm rufi device-source add "Asha's iPhone" --system apple_health --person asha` makes a source and prints its ID. Leave out `--person` only when the folder has one person; otherwise nothing is made, and the command lists who is there.
2. `pnpm rufi device-import <file> --source <id>` takes a file with one `DeviceSyncRequest` JSON object per line and applies each payload synchronously. It stops at the first line it refuses, saying why.
3. `pnpm rufi device-source list` shows each source with its summaries, readings, and workouts counts.
