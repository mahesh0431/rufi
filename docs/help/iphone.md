# iPhone

Rufi on your iPhone opens your own record from Rufi on your Mac, through Tailscale, Tailscale Funnel or Cloudflare Tunnel, and syncs your Apple Health data to it. You pair it once in [Settings › iPhone](rufi:/settings/iphone). This page says how your iPhone reaches your Mac, how to set up Cloudflare Tunnel, what pairing needs, how to pair, what the iPhone shows and keeps, how its medicine reminders work, how Rufi and its testing build Rufi Dev keep apart, how to unpair, and what to do when something fails.

## Choose how your iPhone reaches your Mac

At the top of [Settings › iPhone](rufi:/settings/iphone), **How your iPhone reaches this Mac** has one choice:

- **Tailscale** (the start): your tailnet only. Your iPhone needs Tailscale on, signed in to the same tailnet as your Mac. Nothing else on the internet or your network can reach Rufi.
- **Tailscale Funnel**: public. Your iPhone needs no VPN, so it works where Tailscale can't be on, such as a work iPhone. Settings says so under it: **Public: anyone with the address can reach this Mac. Only a paired iPhone can open your data.** Without a pairing code or a paired iPhone's key, Rufi lets nobody in. Rufi uses one of the ports Funnel allows (8443, 10000 or 443) that nothing else on your Mac uses, and keeps it for every iPhone you pair.
- **Cloudflare Tunnel**: public, at an address on your own domain on Cloudflare, such as `rufi.example.com`. Your iPhone needs no VPN. Cloudflare carries the traffic: HTTPS ends at Cloudflare, which passes it on to your Mac through a tunnel. Settings says so under it: **Public: anyone with the address can reach this Mac. Only a paired iPhone can open your data. Cloudflare can see what passes through it.** Without a pairing code or a paired iPhone's key, Rufi lets nobody in. Set it up first (below).

You can change it only while no iPhone is paired and no code is waiting: **Unpair your iPhones to change this.** An iPhone keeps the address it paired at, so after you change it, pair your iPhones again.

## Set up Cloudflare Tunnel

You need a domain of your own on Cloudflare (its free plan is enough), and cloudflared on your Mac.

1. In [Settings › iPhone](rufi:/settings/iphone), choose **Cloudflare Tunnel**.
2. If Rufi says **Install cloudflared on this Mac**, click **Copy**, paste the line into Terminal and run it (it needs Homebrew, from brew.sh). Then open Settings › iPhone again.
3. Type the **Address** your iPhone will use, such as `rufi.example.com`: a name in your domain that nothing else uses yet.
4. Click **Create token**. Cloudflare's page for a new API token opens in your browser, filled in for Rufi: **Cloudflare Tunnel: Edit**, **Zone: Read** and **DNS: Edit**. Sign in, choose your account and your domain, create the token, and copy it. If Cloudflare's page is missing one of those three permissions, add it there.
5. Paste it in **Token**, and click **Set up**.

Rufi then makes a tunnel of its own in your Cloudflare account, and a record that points your address at it. It never changes or deletes a record you have: if your address already has one, Cloudflare says so, and Rufi shows its words; choose another address, or delete that record in Cloudflare first. When it's done, Settings shows your address, and **Pair an iPhone** works.

- **Rufi doesn't keep the token.** It uses it for the setup only. The token stays valid in Cloudflare until you delete it: after setup, in the same Cloudflare account, open **Manage account › Account API tokens** and delete the token named **Rufi**.
- **The tunnel's own secret** stays in your data folder's `cloudflare/` folder, which Rufi AI's commands can't read. It isn't in Rufi's backups.
- **Change** next to the address sets Cloudflare up again with a new address (only while no iPhone is paired and no code is waiting). Rufi keeps its tunnel. Old addresses' records, and tunnels from an earlier setup, stay in your Cloudflare account: delete them in Cloudflare's dashboard (your domain's **DNS** page, and **Networks › Tunnels**).
- **Uploads go through Cloudflare,** which limits how much one can send: 100 MB on its Free and Pro plans. Over that, the iPhone says **Too large to send to your Mac. Add fewer at a time.**, and keeps what you chose in the box.
- cloudflared runs only while Rufi runs and an iPhone is paired or a code is waiting. It ends when Rufi ends.

## What pairing needs

- With **Tailscale** or **Tailscale Funnel**: Tailscale on your Mac, signed in, with **HTTPS turned on** for your tailnet (in the Tailscale admin console, on the DNS page). With **Tailscale**, also on your iPhone, signed in to the same tailnet. With **Tailscale Funnel**, Funnel allowed for your tailnet: the first time, Tailscale gives a link to allow it (see [When a step fails](#when-a-step-fails)).
- With **Cloudflare Tunnel**: Cloudflare set up (see [Set up Cloudflare Tunnel](#set-up-cloudflare-tunnel)).
- **Your Mac awake, with Rufi running**, to pair, see new changes and send anything from the iPhone.

## Pair an iPhone

1. Open [Settings › iPhone](rufi:/settings/iphone) and click **Pair an iPhone**.
2. With more than one person in this data folder, choose whose record the iPhone opens. Pair a phone for your own record only for now: Rufi AI on the phone can read every person's files in this folder.
3. Rufi sets up the way you chose (Tailscale, Tailscale Funnel, or starts its Cloudflare tunnel), and checks that it can reach itself through it. Then it shows a QR code and **Copy link**.
4. On the iPhone, open Rufi and tap **Scan Code** to scan it, or copy the link on the Mac and tap **Paste**. The code works once, for 10 minutes. When the phone has paired, Settings says **Paired: Asha's iPhone, for Asha**.
5. The iPhone says which Mac it paired with and whose record it opens. Tap **Continue**.
6. It offers **Turn On Reminders** (you can log each dose from a reminder), which asks iOS to let Rufi send notifications. **Not Now** skips it; it is in **Settings** later.

**Close** before a phone pairs ends the code. Each paired iPhone has its own line: its name, whose record, when it paired, and when Rufi last saw it.

A paired iPhone opens only that person's record, for good. To open another person's record, pair again for them.

Pairing that person's first iPhone makes their medicine reminders ring on it, and no longer on the Mac. To have them on both, choose **Both** under **Reminders** (see [Medicine reminders on the iPhone](#medicine-reminders-on-the-iphone)). Pairing another iPhone for them keeps what they chose.

## Locking Rufi

iOS can lock any app with Face ID or your passcode: touch and hold Rufi's icon on the Home Screen, then choose **Require Face ID**.

## On the iPhone

The four tabs are **Focus**, **Rufi**, **My Health** and **Settings**. Each keeps its place when you switch tabs. Tap the active tab to go back to its main page. If you’re already there, tapping **Rufi** jumps to the latest message and follows new replies. The other tabs scroll to the top. **My Health** has a search, your four main signals, your threads, and then a row for each part of your health record. **Settings** shows your connection to your Mac, Apple Health, Reminders, Appearance, chat options, AI sign-in status and Unpair.

On **Focus**, tap the pencil and **Add** to browse or search, even offline. Connect to your Mac to save. Tap a card to customize it, drag to reorder or tap **−** to remove it. Edit also shows pinned cards waiting for data. Tap **Done** when you finish.

Touch and hold a card to change its size or style directly, or choose **Customize…** to preview it. Signal previews show the latest reading. Focus shows today’s values. Lists such as **Coming up** appear when there’s something to show. **Signals** is one card with sleep, resting heart rate, steps and active energy: each shows today’s value and the last 7 days. You can also [change Focus in chat](chat.md#change-focus-in-chat).

The iPhone draws these pages itself, from your record on the Mac or the last copy saved on this iPhone. What you do on the phone is done on the Mac.

- **Signals** (tap the card on Focus or My Health) shows the four signals on the same days, for a **Week**, a **Month**, **3 months** or a **Year**. Tap or drag across a chart to choose a week (a day, in **Week**): all four show the daily average of those days, next to the average of the whole period. Days with no data stay empty and say so; they never count as zero. Symptoms and visits on the days you chose show under the charts. Tap a signal's name for its own page. Your other signals are below.
- **A thread** opens from **My Health**: its main test on a chart, with the visits that happened and the medicines taken for it on the same dates, then what comes next, what happened and when, its tests and its other records.
- **Labs** lists each test with its latest value and a small line. A test opens its chart (see [A test](record.md#a-test)), then each value with where it came from. The grey band is the lab's own printed range, and shows only when the range is in the chart's unit. A value printed in another unit says how it was written. A value the lab corrected says **Amended**, with what was first printed.
- **Vitals** has one page for each measurement. Readings from the clinic and from home are on one chart, each with its own latest value.
- **Medicines** starts with today's doses, then shows each medicine you take with its last 14 days as 14 marks: filled for taken, a ring for skipped, a ring with a dot for corrected, and a dashed ring for not logged. Open a medicine and tap a day to see its logs. The full name from its label is there too, under **On the label**.
- **Documents** starts with **To check**: what couldn't be read, or isn't saved yet. The rest follow by year, and the papers of one file stay together. **Kind** (top right) shows one kind. A document opens on its original pages: swipe from one to the next. A prescription or a letter shows what Rufi found in it and its words. A lab report shows its results. Where the reader wasn't sure of a value, that part of the page shows enlarged: tap **It's 98**, for example, or **Change**, then **Save 2 results** puts the request in the chat box. If a photo couldn't be read, **Retake** adds a new one. The rest is in the **•••** menu: **View original**, **View reading**, **Ask Rufi** and **Delete** (see [Delete a document](documents.md#delete-a-document)).
- **A visit** shows the doctor's words, what was saved from it, its sources and its history. Any other row opens on what it says, its **Sources** and its **History**.

Touch and hold a row for **Ask Rufi**, which puts it in the chat box and switches to **Chat**; nothing happens until you send. You can switch back to another tab to add more before you send. Pull down on a page to read it again. A link to another page opens it on top, with **Back** (or a swipe from the left edge) to return. In **Chat**, tapping a document or a page a reply names opens it over the chat, on that page: swipe between its pages, zoom, or tap **Open document**. Close it, and the chat is where you left it, with the words you were typing. Web links open in Safari.

On **Today**, **Coming up** shows planned visits alongside follow-ups. Tap an appointment to open it. A planned visit can have a date without a doctor's note. The chat keeps a finished reply's Activity when you restore the record on the Mac.

**The chat** shows your messages, Rufi AI's replies and Rufi's own lines, as the Mac's chat does, and follows a reply as it comes while you are at its end. A reply shows while it is written as chosen on the Mac in Settings › Chat › **While Rufi writes**: paragraph by paragraph, word by word, or whole once done (see [While Rufi writes](chat.md#while-rufi-writes)). A visual in a reply is drawn in its place once it is whole; word by word, it waits as an empty box until then. Tap the expand button above a visual to view it larger and zoom. If the iPhone can't show one, it says **Can't show this visual**: tap **Reload**. A question from Rufi AI shows as on the Mac, in place of the box until you answer (see [A question card](chat.md#a-question-card)): tap an answer, or write **Your own answer…** and tap the arrow; what you write stays on the iPhone until you send it, also if Rufi closes. The arrow down folds it to one line; tap the line to open it again. Once you answered, the box is back with the words you were typing. While your Mac can't be reached, your answer waits on the iPhone and says **Pending** in the chat; if Rufi refuses it, the question opens again with its words in **Your own answer…** and why under it; they stay on the iPhone, as you change them, until you send them. If the question has closed meanwhile, they go back into the box instead, with the question's quote. Tap the quote at the top of your answer to see the whole question, with your answer marked. Rufi AI's thinking, notes and steps stay above each reply under **Activity**, folded to one line by default (or open if **Always open** is chosen in Settings on the Mac); tap it to open or close it, tap a thinking line to read all of it, and tap a step to see everything the AI did. What waits to go to the AI shows above the box, in the order it goes, as on the Mac (see [Waiting messages](chat.md#waiting-messages)). While a reply runs, **Steer** (two arrows that meet) sends a waiting message into it; the pencil edits it (while it saves, the words wait as they are; if Rufi can't keep the change, the editor stays open with your words and says why) and the X removes it; touch and hold one, then drag it, to move it. A held message says why under it and goes only when you tap **Send** (the arrow); when the AI's thread didn't open, **New thread** starts a new one. Rufi AI's agents at work show above the box too, each with how long it has run: tap one to see its own Activity, with **Stop** while it works (see [When the AI starts agents of its own](chat.md#when-the-ai-starts-agents-of-its-own)). An agent's message to Rufi AI shows in the chat under its name; tap the name for the same, and a helper's line in an Activity opens it too. Scroll up for earlier messages. A picture the AI made shows on the Mac only.

**The chat box.** In **Chat**, the box sits at the bottom with **+**, **Ask Rufi**, the model picker, and **Send**. Tap to type and it opens with your words above **+**, the model and effort (plus the context-used ring if turned on in **Settings** › **Chat**), and **Send**, while the bottom tab bar hides to leave room for the keyboard. Return adds a new line; **Send** sends. What you type is kept as the chat's draft on your Mac a moment after you stop. Words not yet sent, or a chip, keep it open; empty, it goes back to one line when you put the keyboard away (tap the chat or swipe down). While a reply runs, **Send** becomes **Stop**, or **Steer** or **Queue** once you type, as Settings chose. Tapping **Ask Rufi**, **Save**, or **Retry** on Focus, a record page, or a document puts its chip in the box and switches straight to **Chat**. On a document, **View original** shows the file as it came in iOS's own viewer, every photo of it too, with its share button; Rufi deletes its copy when you close it. On a visit brief, **View PDF** shows the brief as a PDF in that viewer, with its share button (see [Visit brief](visit-brief.md#view-a-brief-as-a-pdf)).

To add a document, tap **+** in the chat box, or **Add** (+) on Documents: **Scan Document**, **Take Photo**, **Photo Library**, or **Choose File**. Touch and hold **+** to open your **Photo Library** right away. Two or more photos ask whether they are one document (a report photographed page by page) or one each. **Scan Document** uses iOS's document camera: it finds the page's edges and straightens it; scan each page, then tap **Save**, and the pages go to your Mac together as one document. Each document's chip appears in the box (from another tab, Rufi switches to **Chat** with it); Rufi reads it when you send, and if you switch tabs meanwhile, the chip stays in the box. If Rufi can't add them, it says why in one line and keeps your words. If one photo or file you chose can't be read, Rufi adds none of them, so part of a report never goes in: choose them again.

Text follows the iPhone's Text Size (Settings › Accessibility › Display & Text Size), and Rufi is light or dark as the iPhone is; the tab bar and **Settings** take it too. To keep Rufi light or dark on this iPhone whatever the iPhone is set to, choose **Light** or **Dark** under **Appearance** in **Settings**; **System** follows the iPhone again. Rufi's own text size and the Mac's light or dark setting are for the Mac.

**Signing in to AI providers.** In **Settings** under **AI**, you can see whether ChatGPT (Codex), Claude and Antigravity are signed in on your Mac. If ChatGPT signs out while you are away from your Mac, tap **Sign in** there or on a message held for sign-in (or **Sign in with ChatGPT** in the chat's model menu when no provider is signed in): Rufi shows a one-time code, and **Copy code & open ChatGPT** opens ChatGPT in your browser so you can enter it. This uses ChatGPT's device code sign-in: turn it on in ChatGPT **Settings › Security** if ChatGPT asks (for a managed or workspace ChatGPT account, a workspace admin may also need to enable it). Claude and Antigravity sign in on your Mac.

Mac Settings, Help and backups are on the Mac only.

## Widgets and Ask Rufi

In Focus, choose a widget, swipe or tap a size, then pick **Visual** or **Minimal**. Tap **Add Large**, for example, to save the previewed size and style. For an existing card, tap **Save changes**. **Example** marks fictional data. Tap **+** beside a daily list or a signal to add it. A signal starts Small. Tap one that’s already **On Focus** to change or remove it. While you edit Focus, **S**, **M** or **L** on a card shows its size. Touch and hold a dose for Skip.

On the Home Screen, choose **Custom** to pick a design and style for each copy. A small picture beside each design shows an example of it. Small fits Sleep, Medium fits all four designs and Large fits everything except Sleep. Touch and hold a widget and tap **Edit Widget** to change it. Your Home Screen choices stay separate from Focus.

Touch and hold the Home Screen, tap **Edit** and **Add Widget**, then search for Rufi. A widget with readings or doses missing shows an example there. Once you add it, it shows only your own. **Morning Brief** shows sleep, steps, resting heart rate and one dose at a time in Medium. Choose Large for more doses, the next follow-up and **Ask**. **Today’s Doses** lists your medicines in the order of the day and opens at the first dose left. In Large, turn the page to see the others. In Medium, tap **+2 more**, for example, to open Medicines. **Sleep** shows your latest night on a scale of up to 10 hours, with a mark at your seven-day average. In **Health Signals**, tap a tab to see seven days, then tap the chart to open that signal. A dash means there’s no reading. When a reading isn’t from today, the widget says its day, such as **Mon**. Averages count only days with readings. A signed change compares the reading with the seven-day average, including that day, when at least two days have readings.

With the iPhone unlocked, tap **Take** to log a dose. Each dose says how much to take when your record has it, such as **2 tablets**. **Pending** means it’s waiting for the Mac. Once the Mac has it, tap **Undo** to clear it. Where a widget shows one dose, the one you tapped stays for 30 seconds before the next takes its place. At midnight on the Mac, widgets move on to the new day’s doses, and you can log them without opening Rufi. If the iPhone hasn’t reached the Mac for a day or more, open Rufi to bring them up to date.

Add **Ask Rufi** to Control Centre, the Lock Screen or the Action button to open Chat. **Ask** in the large Morning Brief puts a question in the draft. You decide when to send it.

## Medicine reminders on the iPhone

When that person's reminders ring on the **iPhone** or **Both**, Rufi on the iPhone rings them itself, at each medicine's times, as Rufi's own notices. They aren't Apple's Medications reminders.

- **One notice per time**, with every medicine due then. Rufi's notices stack together in Notification Center.
- **What it says** is the person's choice under **Reminders** (the bell at the top right of Medicines, or on the Mac's Medicines page): **Just the time** ("Medicines at 21:00"), **How many** ("2 medicines at 21:00"), or **Which ones** ("21:00 · 2 medicines", then each name, strength and amount). On the Lock Screen, Which ones shows names unless the iPhone's Settings › Notifications › Show Previews is **When Unlocked**; then it shows "Medicine reminder" until you unlock.
- **Where reminders ring:** **iPhone**, **Mac** or **Both**, in the same place. With **Mac**, the iPhone has no medicine notices.
- **Times are where you are.** A medicine at 08:00 rings at 08:00 on the iPhone's clock, also when you travel.
- They are **Time Sensitive**, so a Focus doesn't hold them back. To change that, open Settings › Notifications › Rufi on the iPhone (Rufi Dev for a testing build).
- Tap a notice to open Rufi at **Medicines**.

### Log a dose on Today

On **Focus** when you show today’s doses and at the top of **Medicines**, today's doses list each dose on your Mac's day, with how much to take. Tap **Take** to log one. To skip it, touch and hold it, then tap **Skip**, or open the medicine. A logged dose moves to a line at the end with the time you took it: tap its mark for **Undo**. A log goes to your Mac the same way as one from a reminder: if the Mac can't be reached, it waits on the iPhone, marked **Pending** on Today and listed in **Settings** › **Reminders**, and goes the next time Rufi reaches the Mac. It is never counted twice.

### Log a dose from a reminder

Touch and hold a reminder, then tap **Taken** or **Skipped**. It needs the iPhone unlocked and works with Rufi closed. A paired Apple Watch shows the same.

- **Taken** or **Skipped** logs every medicine on that reminder. To log only one, tap the reminder: Rufi opens at **Medicines**, where **Today** logs each on its own.
- The log goes to your Mac at once and shows on its **Today** as, for example, **Taken 21:02 · iPhone**. If the Mac can't be reached, the iPhone keeps it and sends it the next time Rufi reaches the Mac (when you open it, or in the background). It is never counted twice, even when it is sent again.
- To change a log, use **Undo** on Today.

**Not on your Mac yet.** Doses you logged that your Mac doesn't have yet are listed in **Settings** › **Reminders**. Swipe one left to **Discard** it: it is never sent. If your Mac refuses one, it says so there and isn't sent again. They stay if the iPhone is unpaired: they are sent only when you pair again for the same person with Rufi on the same Mac, and never to another pairing. Until then they show on the unpaired screen. Deleting the app deletes them.

**Set until.** The iPhone gets its reminders from your Mac for the next week, and the next time after it (so a medicine you take once a month still rings), and keeps them when it can't reach the Mac. **Settings** › **Reminders** shows until when they are set, for example "Set until Thu 5 Nov, 21:00". The iPhone gets them again each time you open Rufi, when you leave it, and now and then in the background when iOS allows. If you don't open Rufi for a week, a last notice, **Open Rufi to keep your reminders coming**, rings a minute after the last one set.

After you change a medicine's times or reminders on the Mac, open Rufi on the iPhone, so it rings the new ones: until then it rings what it had. With Rufi open on the iPhone, it follows at once. A dose you logged, on the iPhone or the Mac, rings no more, and its notice leaves Notification Center the next time the iPhone gets its reminders, as do notices for a medicine you stopped or retimed, and ones older than yesterday.

If nothing rings, check **Settings** › **Reminders**: **Notifications** says whether iOS lets Rufi ring, with a way to turn them on.

## Apple Health

In **Settings** › **Apple Health** (or from **My Health** before your first sync), connect Apple Health, see a quick snapshot (latest heart rate, resting heart rate, today's steps, and last night's sleep), and tap **Sync now** or let Rufi sync automatically in the background and when you open it. **Focus** shows the signals you chose for today from the last sync to your Mac. If your Mac is out of reach, you can still see the saved daily charts and when the data synced. Pull down to refresh when you're connected again. See [Device data](device-data.md#apple-health-from-your-iphone) for how it works and what each line means.

## What the iPhone keeps

- Its key, in the iPhone's keychain, on this iPhone only.
- Which Mac it paired with and whose record it opens, and its Appearance (System, Light or Dark).
- Its medicine reminders for the next week, as iOS notices: the times and the medicines, whatever a notice shows.
- Doses you logged that aren't on your Mac yet: each medicine's name and strength, the dose's time, taken or skipped, and which Mac and person it is for. They aren't in the iPhone's backups.
- Messages you sent, until your Mac has them (a moment, or until Rufi can be reached again): their words and what you added to them. They aren't in the iPhone's backups, and unpairing removes them.
- For Apple Health: sync bookmarks and date cursors (never raw health values), when it last synced, and whether background updates are waiting.

Rufi saves **Focus**, the health record lists, **Follow-ups**, lab tests with their values and charts, document summaries, visit briefs with their charts, daily signal history, the device overview and 14 days of dose logs. It saves the latest day’s graphs for sleep, steps, active energy and heart rate. Open sleep, steps, active energy or resting heart rate from **My Health** to see the saved charts. For other recorded signals, Rufi saves the opening view and its Year chart during sync. For example, you can open **Workouts** offline for the first time and see the year’s monthly totals and the first page of sessions. **Blood oxygen** opens to a week of daily values. If a detail hasn’t finished syncing, you may see only recent values or sessions from the overview. Connect to your Mac for ranges that aren’t saved. These copies stay out of iPhone backups and can be read only while the phone is unlocked. Rufi also keeps the last synced chat page and its visuals out of backups. Unpairing removes these copies. A dose your Mac has received stays on the phone until Rufi saves an updated Today or you unpair.

An original you view is a temporary copy, deleted when you close it or the next time Rufi starts. Photos, files and scans you add go straight to your Mac. Deleting the app deletes the saved copies too. To use Rufi on that iPhone again, pair it again.

## Rufi and Rufi Dev

Testing builds of the iPhone app are named **Rufi Dev**. Rufi and Rufi Dev are separate apps and can both be on one iPhone. Each one pairs on its own, with its own line in Settings › iPhone, and keeps what it keeps on its own: its key, reminders, Apple Health bookmarks and doses not on your Mac yet. Nothing moves from one to the other. When both are paired for the same person, both ring that person's reminders; unpair the one you don't use. Where this page says Rufi on the iPhone, it means whichever of the two you opened, also in the iPhone's own Settings.

## When your Mac can't be reached

If your Mac is asleep or off, Rufi isn't running there, Tailscale is off on the Mac (or, with **Tailscale**, on the iPhone), Cloudflare can't reach your Mac's tunnel, or the iPhone has no network, a small pill just above the chat box says **Can't reach Rufi**, with a spinner: Rufi on the iPhone asks again by itself, at once when you open it or come back to it, then after a few seconds, then every 30 seconds while it is on screen. Tap it to ask at once. When Rufi answers, it says **Connected** for a moment and goes, and the page reads again.

Meanwhile, everything that doesn't need your Mac works: the bottom tabs, **Settings**, and the reminders, which keep ringing. The page you were reading stays as it was, and when you open Rufi while it can't reach your Mac, the chat shows the last synced page read-only (with its visuals once they have been fetched) until it reaches your Mac again. **Focus** and **My Health** show when the phone saved its copy. Changes made elsewhere may be missing. If the Mac's day has ended, yesterday's doses can no longer be logged from Today. In **My Health**, type part of a medicine name or its directions to find it in the saved record. You can also search document names and types, visit brief titles, signals and workouts. Rufi doesn’t save your searches. When connected, your Mac can find more matches, such as a medicine’s purpose.

After the first download, you can open a lab chart or read a visit brief even if you’ve never opened it before. Your Mac supplies sources, save history, original files and brief PDFs. Copying a brief needs its sources. Other dates and filters may need your Mac too. Pull down to refresh.

The chat box stays too, with your words and **Send**; **+**, the model, and the context used come back with Rufi. A message you send meanwhile shows at the end of the chat, marked **Pending**, and goes by itself when Rufi answers, in the order you sent them, as if you had sent them then. If Rufi refuses one (for example, too long), it goes back into the box with Rufi's reason under it: change it and send it again, or clear it. Words you typed and didn't send stay in the box, and take the place of the draft on your Mac when it is back.

If the iPhone says to update Rufi on your iPhone or on your Mac so they match, they were built for different versions: update the older one.

## Unpair

On the Mac: click **Unpair** on its line, then **Unpair** again. From then on it can't open Rufi, and anything it has open ends at once. What it sent stays on your Mac. If you lose your phone, unpair it here. When it was that person's last iPhone, their reminders ring on the Mac. Reminders already on the iPhone can still ring until it next reaches your Mac, at most a week. Saved pages can still be read offline. The next time Rufi on that iPhone reaches the Mac, it removes its saved pages and reminders and says it was unpaired, with **Pair Again**.

On the iPhone: in **Settings**, tap **Unpair This iPhone**, then confirm. A sync running stops first. The iPhone forgets its key and its Apple Health bookmarks, removes its saved pages, reminders and any messages still waiting, and the Mac stops letting it in. Doses not on your Mac yet stay (see [Log a dose from a reminder](#log-a-dose-from-a-reminder)).

When nothing is paired and no code is waiting, Rufi stops listening for phones and removes its Tailscale or Funnel route (only its own: what else Tailscale serves stays), or stops its Cloudflare tunnel (the tunnel and your address's record stay in Cloudflare, for the next pairing).

## When a step fails

Settings says what went wrong in one line, and shows no code:

- **Rufi reaches your iPhone through Tailscale. Install it and sign in on this Mac, then try again.** Install Tailscale from tailscale.com. With **Tailscale** (not Funnel), your iPhone needs it too, signed in to the same tailnet.
- **Tailscale isn't connected on this Mac.** Open Tailscale on the Mac and sign in.
- **Turn on HTTPS in your Tailscale admin console (DNS page), then try again.**
- **Tailscale couldn't serve Rufi: …** followed by Tailscale's own words. If it says Serve isn't enabled on your tailnet, open the link it gives and enable it, then try again.
- **Tailscale couldn't open Funnel for Rufi: …** followed by Tailscale's own words. If it says Funnel isn't enabled on your tailnet, open the link it gives and allow it, then try again.
- **Tailscale Funnel's ports (443, 8443 and 10000) are all in use on this Mac.** Something else on your Mac uses each of them through Tailscale. Free one in Tailscale, then try again.
- **Tailscale Funnel's port … is in use by something else on this Mac.** With an iPhone paired, Rufi keeps its port, so your iPhones keep their address. Free that port in Tailscale, or unpair your iPhones and pair them again.
- **Rufi couldn't reach itself through Tailscale** (or **Tailscale Funnel**, or **Cloudflare Tunnel**). The first time can take a while, while Tailscale gets a certificate for your Mac, or Cloudflare's new record and tunnel start working. Try again in a minute.
- **Unpair your iPhones first.** You changed how your iPhone reaches your Mac, or set up Cloudflare, while one is paired or a code is waiting.
- **Rufi couldn't turn off Tailscale Funnel. Try again.** (or **Cloudflare Tunnel**, or Tailscale's own words, such as **Tailscale isn't connected on this Mac.**) You changed how your iPhone reaches your Mac, and Rufi couldn't remove the route in use first, so the choice stays as it was. Fix what it says, then choose again.
- **Set up Cloudflare first.** Cloudflare Tunnel is chosen but not set up on this Mac (see [Set up Cloudflare Tunnel](#set-up-cloudflare-tunnel)).
- **Install cloudflared on this Mac first: brew install cloudflared.** Run that line in Terminal, then try again.
- **Wait for Cloudflare's setup to finish.** You paired or changed the choice while Cloudflare was being set up.
- **Type the address as a name, like rufi.example.com.** The address is a name only, without `https://` or a path.
- **That address isn't in a domain this token can reach.** The address must be in a domain on your Cloudflare account, and the token must be allowed that domain.
- **Cloudflare couldn't …** followed by Cloudflare's own words: for example, the address already has a record, or the token is wrong or lacks a permission. Make a new token with **Create token** if you need one.
- **Rufi couldn't reach Cloudflare.** Check this Mac's internet connection and try again.
- **Cloudflare Tunnel stopped. Restart Rufi to start it again.** cloudflared ended while Rufi was running.
- **Rufi can't open its iPhone port (…): another app is using it.** Quit that app and restart Rufi.

## After a restore

A restored copy of your data has no paired iPhones: each must pair again (see [Backups and export](backups-and-export.md#restore-a-backup)). With Cloudflare Tunnel, set Cloudflare up again first: Rufi's backups don't hold its `cloudflare/` folder. That makes a new tunnel; if you use the same address, delete its old record in Cloudflare first.
