# Getting started

Rufi runs on your Mac and opens in your browser, or as an app in its own window. Your health record stays in your data folder on your Mac. The first time you start Rufi, it makes this folder, `~/.rufi/data`: you don't set anything up. If you used an earlier Rufi app, move its `~/.rufi` folder away (for example to `~/.rufi-old`) before you first start this Rufi: Rufi doesn't start, and changes nothing, while that folder holds the earlier app's files. To see the folder or move it, see [Your data and the AI](your-data-and-the-ai.md#where-your-data-lives).

## Start Rufi

1. In the Rufi folder, run `pnpm start`. Rufi starts and opens a link in your browser. If the browser doesn't open, open the link that Rufi shows in the terminal. With `pnpm start --no-open`, Rufi only shows the link.
2. Keep the terminal open while you use Rufi. To stop Rufi, press Ctrl-C in that terminal.

The link works once, for 5 minutes. When the page opens, Rufi removes the link from the address bar. The tab stays open when you reload it.

If the record is missing from a data folder that had one, Rufi doesn't start: it says so, and doesn't show an empty record in place of yours. See [Backups and export](backups-and-export.md#if-your-record-is-missing-or-empty). The same goes for a data folder that isn't there, for example on a disk that isn't connected: connect the disk and start Rufi again (see [Your data and the AI](your-data-and-the-ai.md#where-your-data-lives)).

## Open Rufi again

While Rufi runs, run `pnpm start` again in another terminal. It doesn't start a second Rufi: it opens a new link to the Rufi that runs. Use it to open Rufi in a new tab, or after you closed the tab.

If Rufi stops while a tab is open, the tab says "Rufi can't be reached" and keeps trying, in case Rufi was only busy. When you start Rufi again, use its new link: the old tab can't reach it.

If a tab says "This session has ended", the link was already used, or Rufi was started again. Run `pnpm start` to open Rufi again.

## Open Rufi as an app

1. In the Rufi folder, run `pnpm desktop`. A Rufi window opens, and Rufi is in the Dock. You don't need a link or a browser tab.
2. Keep the terminal open while you use Rufi.

- **⌘W** closes the window, and Rufi keeps running. To open the window again, click Rufi in the Dock.
- **⌘Q** quits the app and stops Rufi. If a reply is running, it ends, and the AI carries on when Rufi starts again (see [When Rufi closes during a reply](chat.md#while-the-ai-replies)). To end it for good, click Stop first. Ctrl-C in the terminal does the same. If Rufi doesn't stop within 10 seconds, the app ends it at once, with anything the AI started.
- If you run `pnpm desktop` again while the app runs, the app comes to the front.
- If Rufi already runs from `pnpm start`, the app opens on that Rufi and doesn't start a second one. Then ⌘Q closes only the app: that Rufi keeps running until you press Ctrl-C in its terminal.
- A web link opens in your browser, as it does when you use Rufi in a browser tab.

If something goes wrong:

- If the app can't start Rufi, or the Rufi that the app started stops, or the window's page stops working, a message tells you what happened. Click Quit, then open the app again.
- If the app opened on the Rufi from `pnpm start` and that Rufi stops, the window says "Rufi can't be reached", as a tab does. Close the window with ⌘W, then click Rufi in the Dock: the app starts Rufi itself.
- If Rufi ended before it could stop a reply (it stopped by itself, or the app had to end it), the reply is marked interrupted the next time Rufi starts. What it wrote so far is kept.

## Try Rufi with test data

To try Rufi without your own records, run `pnpm demo` in the Rufi folder. It opens the Rufi app, as `pnpm desktop` does, on its own demo folder, `~/Rufi-demo`. It never uses your data folder.

Each time you run it, the demo folder starts again with the same test data:

- A made-up family, Asha and Ravi Fictional, with their lab results, measurements (blood pressure and weight), medicines and an allergy.
- The first run is done, and the emergency region is India.
- A few days of Asha's chat with Rufi, with one change saved to her health record and its receipt.

Each time, everything that was in the demo folder is removed first: the record, its backups, the AI's earlier chats, and any file you put there yourself. Only Codex's and Claude's sign-ins stay, so you sign in once (see [Signing in](signing-in.md#sign-in-in-rufi)), and the next demo is signed in.

`pnpm demo` doesn't start, and changes nothing, when:

- Rufi already runs on the demo folder. Quit that Rufi first.
- `RUFI_HOME` is set to another folder. Unset it first.
- `~/Rufi-demo` is a folder that `pnpm demo` didn't make, and it isn't empty. Move that folder away first.
- `~/Rufi-demo`, or a file or folder directly in it, is a link to somewhere else. Move it away first.

## The first time

In a new data folder, Rufi takes you through four short steps:

1. **Welcome.** Rufi says what goes to the AI: what you ask, the documents you send and the parts of your health record the AI reads go to the AI provider you sign in with. Your health record is kept on your Mac. Tick "I understand Rufi is not a doctor", then click **Continue**. Here you can also choose how Rufi looks: **System**, **Light** or **Dark** (see [How Rufi looks](#how-rufi-looks)).
2. **About you.** Rufi uses your age and sex to choose the right lab ranges. Give your name, your birth date (the year at least; the day and month if you like) and your sex for lab ranges, Female or Male. Your blood group and height can stay empty. **Continue** works once the name, the year and the sex are filled in, and a height, if you give one, is a number. Rufi adds you, your chat and your profile together, or nothing: if it can't save, your answers stay in the form, with a line on what to do. You can change all of it later in your profile (see [Your profile](record.md#your-profile)).
3. **Sign in with ChatGPT.** See [Signing in](signing-in.md#sign-in-in-rufi). To do it later, click **Skip for now**: your health record works without the AI.
4. **Your emergency region,** for the number the AI gives in an emergency. Choose it and click **Save and continue**, or click **Skip for now**. You can change it in [Settings › Profile](rufi:/settings/profile).

The steps fill the window. Each step shows Rufi at the top, and small dots for where you are: a screen reader reads them as "Step 1 of 4" and so on. While your browser has ChatGPT's sign-in open, Rufi thinks. The welcome step also shows what goes where in two boxes: **Your Mac** keeps your health record; **The AI provider** gets what you ask, the documents you send and the parts the AI reads. The sidebar, Help, Settings and your chat show when the first run is done.

Rufi keeps each step you finished. If you reload the page, close it or open Rufi in another tab, you go on from the first step not done. Two tabs never add two people.

## What you see

- **The sidebar:** Rufi and your name (click it to open your profile in Settings, see [Your profile](record.md#your-profile)), **Search… ⌘K**, **Focus**, **Rufi**, a clickable **MY HEALTH ›** heading with your eight health record pages (**Labs**, **Vitals**, **Medicines**, **Visits**, **Conditions**, **Allergies**, **Symptoms**, **Care events**) and **Signals**, then a divider followed by **Documents**, **Visit briefs** and **Follow-ups**, and at the bottom **Settings** and **Help**. When the AI can't be used, a line under them says why.
- **The chat bar:** the box at the bottom right of every page where you read your health (Focus, My Health, your health record's pages, Signals, Documents, Visit briefs and Follow-ups), where you talk to Rufi. Use **Ask Rufi** on a record to put it in the box. It opens the same chat as **Rufi** in the sidebar. See [Talking to Rufi](chat.md).
- **Focus** shows today's doses, what needs you, what's coming up, and today's synced sleep and steps when available. Choose the pencil to [change what you see](#customize-focus) or add **Recent saves** and other signals. Your full record stays in **My Health**.
- **Settings:** opens over the page you are on, the page blurred behind it, with its options in groups on the left. Pick a group to see its options; a change takes effect at once, with no Save button. Esc, **Close** (✕) or a click on the page behind closes it, and you are back where you were, with nothing lost: a message you were typing stays, and a reply that is running carries on. What you typed in Settings is saved as it closes, also when you press Esc while still typing; if it can't be saved, Settings stays open at it, with what to do. A link to a group, such as [Settings › Data](rufi:/settings/data) on a help page or in a reply, opens Settings at that group.
  - **General:** appearance (see [How Rufi looks](#how-rufi-looks)), chat width, about you (see [Your profile](record.md#your-profile)), and your emergency number. When a message may describe an emergency, the AI gives this region's number; with no region, it says to call your local emergency number. See [What Rufi's AI will and won't do](safety.md#in-an-emergency-it-tells-you-to-call-for-help-first).
  - **AI & Chat:** how Codex, Claude and Antigravity are signed in (see [Signing in](signing-in.md#your-sign-in-in-settings)), how Rufi AI's replies look and your own words for them (see [Choose how replies look](chat.md#choose-how-replies-look)), AI access, and more chat options (Activity, Steer vs Queue, Context used).
  - **iPhone & Health:** paired iPhones and device data (see [iPhone](iphone.md) and [Device data](device-data.md)).
  - **Data & Advanced:** automatic backups and export (see [Backups and export](backups-and-export.md)), where your data folder is (see [Your data and the AI](your-data-and-the-ai.md#where-your-data-lives)), and what Rufi AI is told (see [Rufi AI's instructions](chat.md#rufi-ais-instructions)).
- **Help:** these pages.

A page with nothing on it yet, such as Documents or Follow-ups in a new record, shows Rufi with the page's own words.

### Customize Focus

Choose the pencil at the top right or right-click a card and choose **Edit Focus**. Drag a card to move it, or choose **×** to remove it from Focus. Choose **Add** to see the widgets, the daily lists and your recorded signals. Focus scrolls the new card into view and briefly outlines it. Each change saves immediately. Choose **Done** to finish.

**Morning Brief**, **Today’s Doses**, **Sleep** and **Health Signals** look the same as on your iPhone. In **Add to Focus**, pick a size and **Visual** or **Minimal**, then choose **Add**. If the widget is already on Focus, choose **Update**. **Example** marks fictional data. For a daily list or a signal, click it to add it.

To change a card on Focus, right-click it and pick a size or style. While you edit Focus, you can also click **S**, **M** or **L** on the card. Sleep and signals can be Small or Medium. The other widgets can be Medium or Large.

In a widget, choose **Take** or **Undo** to log a dose, as in **Medicines**. Each dose says how much to take when your record has it, such as **2 tablets**. To skip a dose, open **Medicines**. Click a tab to switch signals, or anywhere else on the widget to open its page. If a card says **Update Rufi**, this version can’t show it yet. It keeps its place, and you can move or remove it.

A signal preview shows the latest reading. On Focus, signals show today’s values. Click a signal card to open its history. Cards such as **Coming up** appear when there’s something to show.

Right-click a card and choose **Ask Rufi to change this** to start a draft about that card. For example, ask Rufi to make a signal Small or Medium.

[Check the preview in chat](chat.md#change-focus-in-chat) and choose **Apply** or **Cancel**. Your paired iPhone shows the same layout. Hiding a block leaves your record and synced data intact.

### Rufi's face

Rufi, at the top of the sidebar, shows what it is doing. When more than one thing is going on, the first line here that applies sets its face:

| When                                                                                                     | Rufi                                |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Rufi can't be reached, or the AI can't be used (Codex isn't signed in, or Rufi can't ask it)             | Asleep, tucked low                  |
| Your last answer from the AI failed or broke off (not when you stopped it), until the next answer starts | Low, eyes down                      |
| The AI chose a face in its last answer, until the next answer starts                                     | The AI's choice                     |
| A document is being read in your reply                                                                   | Reads, line by line                 |
| The AI is working on an answer                                                                           | Thinks, head tilted                 |
| An answer or a reading just finished, for a few seconds                                                  | A hop and a brief smile of the eyes |
| Your chat is new and empty                                                                               | Says hello                          |
| Anything else                                                                                            | Calm                                |

During a chat, the AI can choose Rufi's face for a moment of the conversation: asking you something, finding something worth a look, a tip, a light moment, or bringing up something new.

Rufi's face is about Rufi's own work and your conversation, never about your health results: it looks the same beside every number. When your Mac is set to reduce motion, Rufi doesn't move, but its face still changes.

## How Rufi looks

Rufi has a light look and a dark look. Choose one in [Settings › Appearance](rufi:/settings/appearance) › **Mode**, or on the welcome step:

- **System** (the start): Rufi follows your Mac's light or dark appearance, also when the Mac changes it.
- **Light** or **Dark:** Rufi stays so, whatever the Mac uses.

In [Settings › Appearance](rufi:/settings/appearance) you also choose:

- **Text size:** **Default**, **Large** or **Larger**, for all of Rufi's text, Rufi AI's replies too. Spacing grows with it, so everything still fits the window.
- **Rufi's replies:** how a reply of Rufi AI sits in the chat. **Flat** (the start) puts it on the chat's background. **Panel** puts it on its own soft surface, with round corners. **Card** does the same with a thin border. Your messages and agents' messages keep their shape.

Your choices show at once in the Rufi windows or tabs that are open in the same app or browser. A Rufi page open somewhere else, such as the Rufi app when you chose in your browser, shows them when you reload that page. Rufi keeps your choices when it starts again. In the Rufi app, the window around the page, with its sidebar, takes the same light or dark look.

In the Rufi app you can also zoom the whole window: ⌘+ makes everything bigger, ⌘− smaller, and ⌘0 puts it back (**View** › **Zoom In**, **Zoom Out** and **Actual Size**).

## If you're not signed in

The sidebar says "Not signed in" or "Codex can't start". Focus, your chat, Settings and Help still work; only the AI needs the sign-in to answer. Click that line, or **Sign in** in [Settings › Sign-in](rufi:/settings/sign-in), to sign in (see [Signing in](signing-in.md#sign-in-in-rufi)).
