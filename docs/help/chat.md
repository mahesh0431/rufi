# Talking to Rufi

The chat is where you talk with Rufi's AI about your health record. You have one chat with Rufi, and you can see it in three sizes: the chat bar, the chat panel and the chat page. Rufi keeps the whole chat, and what you typed but didn't send. To talk about something new, just say so.

## Change Focus in chat

Ask Rufi to change your layout, for example to move steps to the top and make it wide. The **Focus layout preview** shows the proposed order and marks what would change. Choose **Apply** to use it or **Cancel** to keep your layout. You can **Undo** from the preview while that change is still the latest one.

A newer proposal replaces a pending preview. If Focus changed on another screen, ask Rufi again from the current layout.

## The chat bar

The chat bar is the box at the bottom right of the pages where you read your health: Focus, each page of your health record, Follow-ups, Documents, a document's page and a visit brief. It says "Ask or tell Rufi about" and your name, and shows the model and effort that answer, such as "GPT-6-Astra Medium". It is your chat, the same as the panel and the page, and the same in every browser tab. These pages leave room at their bottom for the bar, so it never covers a row or a button. Help has no chat bar: to talk to Rufi from there, click **Chat with Rufi** in the sidebar. Settings opens over the page you are on, and closing it brings you back to that page, its bar or open panel as you left them. The chat page has its own box.

The bar is always the same size: one line. When you add something to your message with **Ask Rufi** (see [Adding to a message](#adding-to-a-message)), the bar shows the first one's name and how many more, such as "CRP <5 mg/L · 12 Aug 2026 +2", and lights up for a moment. After that, it shows the start of what you typed. When Rufi has something to tell you, such as why it couldn't add something, the bar shows that for the moment, in grey. Click the bar to see it all in the panel, and to write your message.

Under the box, in the panel and on the chat page, "AI can make mistakes. Check important health decisions with your doctor." reminds you to check what the AI says. To see how the AI is signed in, and your ChatGPT plan's usage, open [Settings › Sign-in](rufi:/settings/sign-in) (see [Signing in](signing-in.md#your-sign-in-in-settings)).

## The chat panel

Click the bar, or press ⌘J, to open the chat panel over the page. The panel is always the same size, and the page stays as it is behind it. The cursor is in the box, ready for typing.

A thin bar at the top of the panel has:

- **Minimise** (–), which makes the panel the chat bar again. Esc does the same, and puts you back where you were. When a menu is open, Esc closes the menu first.
- **Chat with Rufi**, the chat's name.
- **Open as page** (the arrows), which shows the chat as a page.

Press ⌘J again, or click anywhere outside the panel, to close it. What you typed stays in the box. Going to another page also closes it.

## The chat page

Click **Chat with Rufi** in the sidebar, on any page, to open your chat as a page. The page shows the same chat as the panel, with the same box. In a small window, the chat opens as a page instead of the panel.

A new chat, with nothing in it yet, shows Rufi saying hello over the box.

## Reading back

The chat opens at its latest messages. Scroll up to see older ones: Rufi loads them as you go, and what you read stays where it is on the screen. If Rufi can't load them, the chat says so: click **Retry**.

When you send, from the box, or with **Send**, **Steer** or **New thread** on a waiting message, the chat goes to its end: your message and the reply as it comes show there.

A line between days says which day the messages under it are from: "Today", "Yesterday", then the day, such as "Thu 8 Oct", with the year when it isn't this year. The days are in your Mac's time zone.

## Sending a message

Type in the box and press Enter, or click the send button. Shift-Enter starts a new line. You can send files with no words: the send button works with at least one chip too.

When you send, you can't change the box for a moment; then it empties. The chat shows at once that the AI is working (see [Activity](#activity)). Rufi sends the text in this box, also when another tab saved other text just before. Then the message goes to the AI: at once when nothing runs, or, while a reply runs, into that reply or after it, as you choose (see [While the AI replies](#while-the-ai-replies)). It shows in the chat at once: after the chat's last message, marked waiting, until the AI takes it, and then in its place in the chat. A message with new files takes its place when Rufi starts to read them (see [Documents](documents.md#while-a-document-is-read)).

If you aren't signed in when you send, nothing goes to the AI and nothing waits: your text stays in the box, which says "You're signed out. Sign in with ChatGPT to chat." On one of Claude's models, it's Claude's sign-in that counts, and the box says "You're signed out of Claude. Sign in to Claude to chat." On one of Antigravity's models, it's Antigravity's sign-in that counts, and the box says "You're signed out of Antigravity. Sign in to Antigravity to chat." Click **Sign in** (see [Signing in](signing-in.md)), or switch to a signed-in model, then send your message again. Rufi knows how each one is signed in from when it last asked (see [Signing in](signing-in.md#staying-signed-in)): if a sign-in ended since, your message goes, and the reply ends with the error as the service reported it. A message that already waited when the sign-in went away keeps waiting, and so does one you send while the AI replies if the sign-in goes away just as it is handed over: it resumes by itself once Rufi sees you're signed in again, or when you switch to a signed-in model. A reply has no time limit. If your sign-in ends while the AI replies, the reply ends there, with the error as the service reported it.

If Rufi can't be reached when you send, your text stays in the box with the reason, also when you leave the chat or reload the page in this tab. Press Enter again: if Rufi did take the first one, it knows this is the same message and doesn't take it twice.

A message counts as sent when Rufi hands it to the AI. Rufi never sends a message again by itself. If Rufi couldn't hand it over, the message stays among the waiting messages, marked **Failed** with the error as it came, and you choose: **Send** it again, **Edit** it or **Remove** it (see [Waiting messages](#waiting-messages)).

A message can have up to 10,000 characters. When the box has more, it says so, and Rufi doesn't keep or send the text until you make it shorter.

## Adding to a message

You can add your records and documents to a message, so the AI knows exactly what you mean by "this" or "these". Each one shows in the box as a chip, above your text: a record such as a result with its value and date, or a document with its name. Point at a chip to see what it is.

**Ask Rufi** is Rufi's face with a blue +, at the end of a row. It shows when you point at the row, or when the row has the keyboard focus; on a touch screen it is always there. Point at it and a small label says "Ask Rufi about this".

- **A record:** on its page (see [Your health record](record.md)), click **Ask Rufi** on its row.
- **A test:** on Labs, click **Ask Rufi** on the test. It goes in as one chip, such as "Creatinine", and the AI reads its values from every lab. To ask about one report, add its document.
- **A follow-up or a document that needs you:** on Focus, click **Ask Rufi** on its line in **Needs you**.
- **A document:** on the Documents page, click **Ask Rufi** on its row.
- **A draft result:** on a document's page, click **Ask Rufi** on its row (see [Documents](documents.md#add-some-results-to-the-chat)).
- **A new file:** click the paperclip next to the box, or drop files on the chat panel or the chat page. The Documents page's **Add…**, and a drop on that page, do the same: they open the chat and put the files in its box. Each file is added at once (see [Documents](documents.md#add-documents)) and its chip goes in the box, but nothing is read until you send: your files and your words go as one message. A file you already added gives the chip of the document you have, and the box says so. The chat stays open after you add files.

**Ask Rufi** never takes you away from the page, and doesn't open the panel: collect what you want to ask about while you read, then click the bar to write and send. When the panel is open, **Ask Rufi** adds to its box, and the panel stays open. If Rufi can't add it at that moment, the bar says why and what to do: the box is still loading, a message is being sent, or your last message may not have reached Rufi (send it again or change it first).

A chip shows only a name and what it is; it has no reading state. A chip marked **· read again** is a document whose unreadable pages Rufi AI has read again when you send (see [Retry](documents.md#retry)). While a file you added is on its way, the box says "Adding" and its name until its chip comes.

To take a chip out, click its **×**. This changes nothing in your health record. A file that was never sent is removed from Rufi, with its pages; a document you already sent only leaves the box. The chips are kept with what you typed, also when you reload or Rufi starts again, and they go with the message: your message in the chat shows them too.

Rufi checks each chip: it must be in the health record of the person whose chat it is. If it isn't, the box says "Something added to this message isn't in this person's record. Take it out of the message and add it again." A chip of a document you deleted says "A document added to this message was deleted. Take it out of the message."

When you delete a document (see [Documents](documents.md#delete-a-document)), its chips in messages you sent, and the chips of its draft results, keep their names and say **document deleted**. They open nothing. A chip of it in a message that waits to go says the same, and the AI is told that the document was deleted. The AI reads exactly what each chip pointed to when you sent the message. A message can have up to 100 chips.

## What you see

- **Your messages**, on the right, with the chips you added to them.
- **The AI's replies**, which appear as the AI writes them. Replies can have lists, tables and charts, and the pictures the AI makes (see [How a reply looks](#how-a-reply-looks)). Links to web pages open in your browser, outside Rufi. A link to a page of Rufi, such as a document the AI read, opens that page here in Rufi. A reply never shows a picture from the internet.
- **Activity**, above an answer: what the AI did for that reply, folded into one line while it works ("Working · 0:12 · Checked health record") and once it finishes ("Activity · 12 steps · 1 failed · 1m 36s"). Click it to open or fold it. See [Activity](#activity).
- **Receipts**, with a tick, each time the AI saved something to your health record: "Saved", then one line for each change. A save from a document starts with where it came from, such as "Saved from Sunrise Labs August.pdf", and the AI says in its reply what it saved; a result has its name, the lab's flag and its value first, then its range and date. When the list is long, click **Show 9 more** for the rest. Rufi writes the receipts. See [Changing your health record](#changing-your-health-record).
- **A document's chip**, on your message or in a reply, such as **Lipid panel · p1**. Click it to see the original beside the chat, on that page: the sidebar tucks away to make room, and what you were typing stays. **Close** (✕) or Esc brings the sidebar back. **Open** goes to the document's own page.
- **A visit brief's line**, with a page sign and **Open**, when the AI made a brief for you. Rufi writes it. See [Visit brief](visit-brief.md).
- **Rufi's lines**, with a bell and "Rufi" above them, when something happened outside the chat. Rufi writes them, never the AI, and they are never your words. See [Rufi's lines](#rufis-lines).
- **How a reply ended**, when it didn't finish: for example "Stopped.". When the AI service stopped the reply with an error, the line shows the error as the service reported it, such as "exceeded retry limit, last status: 429 Too Many Requests". Rufi doesn't put it in other words. When the service gave no words, the line says "This reply didn't finish.", and for your ChatGPT plan's usage limit, the time it resets.
- **Quiet lines**: "Model changed", with the models and efforts before and after, such as "Model changed: GPT-6-Astra XHigh → Claude Opus 5.5 High", where a reply runs on another model or effort than the one before (see [The model and effort](#the-model-and-effort)); and about the AI's memory of the chat, "Compacting chat history…" while the AI compacts it and "Chat history compacted" once it has (see [The AI's memory of the chat](#the-ais-memory-of-the-chat)).

## Activity

Activity shows what the AI did for a reply, in plain words, and opens to everything the agent reported.

- **The AI's notes**, in full, such as "I'll check your fasting glucose and HbA1c first." The AI writes these while it works, including any notes written before a later step or the final answer. They are part of Activity, not answers. When the AI then asks you with a question card, the notes it wrote just before asking are its answer: they show in the chat, not in Activity.
- **The AI's thinking**, as the headings the AI service sends, such as "Comparing the reports", in their place among the steps. Click a heading to read the AI's whole summary, also when the line is cut on a narrow screen. On Codex, Claude and Antigravity, the summary shows as the AI writes it, and once it's whole it shows as the AI finished it. If you stop the reply while the AI thinks, what showed stays. When the AI service sends nothing, there is no line.
- **The steps**, in plain words: checking your health record, reading a document, running analysis, updating files, or searching the web. Internal reads of tool schemas and skills stay out of the way. A tick means it was done; other signs mean it is running, it failed, or it stopped.

Click a step to open everything the agent reported about it: for a command, the whole command, its folder, its exit code, how long it took and what it printed; for a tool, what the AI sent and what came back. When a tool gave the AI a page of one of your documents, such as `rufi.get_documents` with a page, what came back starts with that page's image, small, as the AI got it; a page of a document you deleted says so instead. Long output shows 12 lines, then **Show all**. A step from before Rufi kept these says "Rufi kept no details for this step."

**Sub-agents.** Where the AI started a sub-agent, its Activity shows one line: the name the AI gave it, its status (such as running, waiting for Rufi AI, signed out, done, stopped or failed) and the start of its result. Click the line, or press Enter on it, to open the sub-agent's pop-up (see [When the AI starts agents of its own](#when-the-ai-starts-agents-of-its-own)).

From the moment you send until the reply ends, one line under your message shows that the AI is working, with a timer. Until the AI's first step it says "Thinking · 0:03", with Rufi thinking: the AI may take a few seconds to start, more at a higher effort or in a long chat. This line shows whatever the Activity setting says. Then it becomes the reply's Activity.

Activity stays above the answer while the AI works and once it finishes. By default it starts folded to one line: "Working", the timer, and the newest step while the AI works, then "Activity", how many steps, how many failed or stopped, and how long the reply took once the reply ends. Click the line to open or fold it at any time; open while working, it says "Activity · working", how many steps, and the timer, and grows as the AI goes.

Choose how Activity opens in [Settings › AI & Chat](rufi:/settings/ai) › **More chat options** › **Activity**:

- **Collapsed** (the start): folded to one line above the reply while the AI works and once it finishes.
- **Always open**: open while the AI works, and still open after the answer.

In each one, you can still fold or open a reply's Activity yourself. That holds on this page until the reply ends; after a reload, Activity follows the setting again. Another tab or window shows the same steps and folds by itself.

A reply with no steps has no Activity line once it ends. The steps of a finished reply stay in your chat after you restore a backup. If you open a restored step, Rufi can show that it has no details for it. A helper's own conversation opens only while Rufi still has it.

## How a reply looks

The AI's reply shows while it writes it, as you chose (see [While Rufi writes](#while-rufi-writes)): text with headings, lists, tables and links, and a visual where a chart, a comparison or a process shows the answer better than words. Each reply is in Rufi's light or dark.

- **Text** can be **bold**, have lists, tables and links. A link to a web page opens in your browser, outside Rufi; a link to a page of Rufi, such as a document, opens it in Rufi.
- **Visuals** show a chart, a comparison or a process as a card in the reply, such as one test over time. A visual looks like the rest of Rufi: its colours, light or dark, and its type, at your text size. Rufi draws a visual's chart from the values the AI gives it: spaced by their dates, in Rufi's colours, each line or set of points its own colour and shape, and no colour that says a value is good or bad. On a chart of one line, the highest, the lowest and the latest value say their value and date. Point at a point, or tap it, to see its date and value as your record keeps them. The AI labels each value as your record keeps it, with its unit and date; a value a chart can't place, such as "<5", is in the text. While the AI writes one, it shows once it's whole; word by word, a quiet grey box holds its place until then. A visual can't load anything from the internet, send anything out, or reach your record or Rufi itself: it shows only what the AI wrote in it. A visual runs no program of its own and has no links: its sources are links in the reply's text. If it tried to, or to load something, such as a chart library from the web, it says "Part of this visual didn't load" under it, and may be blank. Ask the AI to draw it again. A test's own chart, spaced by date with the lab's range, is on its page in your [health record](record.md#a-test), which the AI can link.
- Check the values against your record, as with anything the AI says.

### A question card

When Rufi AI asks you to decide or answer something, such as whether to save results or which of two clinics to book, it asks last in its reply, with a question card. The card shows where you type, in place of the chat box, until you answer, with Rufi at its top: "Rufi asks" and what it is about, such as "Lipid panel, 12 Aug 2026", a short line or list of exactly what you decide on, the question, a button for each answer, such as **Save** and **Not now**, and **Your own answer…**.

- **Click an answer**, or go to it with Tab and press Enter. It is your message, starting with the card's quote, and the AI answers it as it would your words; a save still shows Rufi's receipt. While the AI is still replying, it goes as Enter in the box would (see [While the AI replies](#while-the-ai-replies)).
- An answer can have a short line under it, when its name alone doesn't say what it means. **Recommended** marks the answer Rufi AI recommends, when it recommends one.
- **Your own answer…** answers in your own words, such as a date the buttons don't offer: type, then press Enter or click **Send**. It is your message, with the card's quote, like a click.
- Once you answered, the chat box is back, with the words you were typing before. While your answer waits until the reply ends, it shows in the [waiting messages](#waiting-messages); remove it there and the card is back. If your answer couldn't reach Rufi, the card says **Not sent**: click **Retry**. If Rufi can't take it, the card says **Can't send**; signed out, it says so, with **Sign in**.
- **Minimise** (the arrow down) folds the card to one line, so you can scroll and read the chat; click the line to open it again. On the pages where you read your health, the chat's bar is that line: click it to open the chat.
- The card doesn't stay in the chat. The quote at the top of your answer, with Rufi beside it and what the card was about, opens the whole question, with the answer you chose marked.
- To change your mind once you answered, type it. The AI sees each of your messages.

### While Rufi writes

Choose how a reply shows while the AI writes it in [Settings › Chat](rufi:/settings/chat) › **While Rufi writes**:

- **Paragraph by paragraph** (the start): each paragraph, heading, list, table or visual shows once it's whole. The part the AI is still writing doesn't show; until the first part is whole, the working line shows that the AI is at it.
- **Word by word:** the words flow in as the AI writes them, at an even pace.
- **Whole reply:** only the working line shows until the reply is done; then all of it shows.

The finished reply is the same in each, and so is what Rufi keeps. If you reload or open the chat while a reply is written, it shows what your choice allows so far. A reply you stop shows all the AI wrote, the part it was still writing too. The iPhone shows replies the same way, as chosen on the Mac.

### Choose how replies look

In [Settings › Chat](rufi:/settings/chat) › **Replies**, choose how Rufi AI's replies look:

- **Visual** (the start): a visual wherever a chart, comparison or diagram makes the answer clearer.
- **Balanced:** mostly text, with a table or a visual where it really helps.
- **Simple:** short, plain text, and a visual only when you ask for one. When the AI asks you something with a few clear answers, it asks with a question card (see [A question card](#a-question-card)).

Under **Your own words**, you can tell Rufi AI in your own words how you like replies, for example "Explain medical words simply. Use kg and cm." It saves when you leave the box, and Rufi AI reads it with every reply, whichever of the three you chose. Your words change how a reply looks and reads; Rufi's own rules still come first: your values exactly as your record keeps them, where they come from, and asking before it saves.

A new choice or new words reach the AI with your next message, in the chat you have. For one reply only, ask in the chat, for example "show this more simply".

### Rufi AI's instructions

[Settings › Advanced](rufi:/settings/advanced) shows exactly what Rufi AI is told with every reply, in its parts, in the order they are put together. Nothing else is added: only a line break between parts.

- **Safety and emergencies:** what it does when a message may describe an emergency, with your emergency region's number.
- **Rufi's core instructions:** how it reads and changes your health record, asks before it saves, and uses its tools and skills.
- **Visual instructions:** when and how Rufi AI draws a visual in a reply.
- **Reply style in use:** the line for the style you chose in [Settings › Chat](rufi:/settings/chat). Each style keeps its own edit.
- **Before your own words:** how Rufi AI is told what your own words are. It is sent only when you have written some.
- **Your own words:** the same as in Settings › Chat.

You can edit every part. Edits change how Rufi AI answers, handles your health record and responds to an emergency, so change them with care. A part saves when you leave its box, shows **Edited**, and is used from your next reply on, with Codex, Claude and Antigravity alike, in the chat you have. **Reset to default** puts Rufi's own back. A part you haven't edited follows Rufi's updates; an edited part stays as you wrote it, also after Rufi changes its own. Your edits are kept with Rufi's settings, and the agents Rufi AI starts keep Rufi's own instructions.

When the AI makes a picture in its folder to show you (see [What the AI can do in its folder](your-data-and-the-ai.md#what-the-ai-can-do-in-its-folder)), the reply shows it:

- **A picture**, such as one you asked the AI for, shows in the reply at its own size, up to the reply's width, with the AI's caption under it. Click it to see it full size; press Esc or click again to go back. Rufi shows PNG, JPEG, GIF and WebP pictures.
- **A picture the AI generated** shows the same way, with "Made by the AI" under it. When the reply also shows that picture, it shows once. Rufi tells the AI never to generate a picture of your values: a picture model can change the numbers it draws.

Rufi shows pictures only from the AI's folder and from the folder where the AI keeps the pictures it generates. A link to any other file shows as its words.

A reply shows the picture as it is now, not as it was when the AI wrote the reply. If the AI changes the file later, an older reply shows the new version. If the file is no longer there, the reply keeps its caption and says "This file is no longer in the AI's folder."

## Asking about your health record

Ask the AI about your health record in your own words, for example "What was my last HbA1c?", "How many times did I have a headache this year?" or "How has my HbA1c changed since I started creatine?". The AI reads your Overview. For anything more, such as earlier results, counts or dates, it reads one kind of record, such as your lab results, your measurements or your symptoms, all of them or between two dates. The AI does the counting and the comparing itself.

To say where a result stands, the AI goes by the lab's own range and flag first. When a report prints no range, it can use a range for your age and sex from [your profile](record.md#your-profile), and says which range it used. For an older result, it uses your age on that result's date. When your profile doesn't have what it needs, or a year of birth leaves it unsure, it says so or asks you. It reads your profile again before it relies on it, so a change you made a moment ago counts.

What the AI's reads can do:

- **Only this person's record.** A read gets only the records of the person whose chat it is. It can't read another person's record, the chat or Rufi's settings. Rufi chooses the person, not the AI.
- **Only read.** A read can't change anything.
- **Removed records too.** Records you removed, and the earlier versions of amended results, are in a read too, marked as removed or replaced.
- **Limits.** One read gives the AI only so many records, newest first. When there are more, Rufi tells the AI where the read stopped, and the AI reads on from there, or says in its answer what the missing records mean. A read that failed gives the AI an error, never an empty list.
- **Exactly the ones you added.** For the results you added to a message, the AI reads those records and no others.
- **Where each one came from.** Each record comes with its sources: your message, or a document and its page.

If your health record changes while the AI answers, for example because the AI saved something in the same reply, two of its reads can see the record before and after the change. Rufi keeps what each read got back with the chat.

## Where an answer comes from

When it matters, the answer says where something comes from: your health record, read in this reply or earlier in the chat; a document you sent that isn't saved to your record yet; the web, with a link; or general knowledge.

To see what the AI read, open [Activity](#activity): each read of your health record is a step there, such as "Checked health record", which opens to what the AI asked for and what came back. If the answer and Activity don't agree, ask the AI.

Anything that changes what an answer means, such as only two readings or a missing month, is in the answer itself.

## Changing your health record

You change your health record by telling the AI in the chat. Nothing changes until you say yes.

1. Tell the AI, for example "I stopped creatine because of a stomach upset".
2. The AI reads your health record, then says what it will save and asks you. Nothing is saved yet.
3. Say yes to save it, in your own words and in any language: "yes" or "ok, do it" is enough. If you say no, ask a question, or say "yes, but explain first", the AI saves nothing.
4. The chat shows a receipt with a tick: "Saved", then one line for each change, with the record's name in bold and each changed detail as old → new. For example:

   > **Saved**
   >
   > - Changed medicine use **Creatine 5 g**: status _current_ → _stopped_
   > - Added symptom **Stomach upset**

   A detail that had no value says _Not set_, for example: "height _Not set_ → _162 cm_". When a detail is long, its line shows the part around the change. Rufi writes the receipt itself, from what it saved, not from the AI's words. If the receipt is different from what the AI told you, trust the receipt and tell the AI. When one yes covers more than one save, such as marking a follow-up done and saving its result, each save shows its own receipt.

The AI can save medicines you take, visits to a doctor (with what the doctor wrote or said), symptoms, conditions, allergies, lab results, measurements such as your weight or blood pressure, procedures and immunisations, "no known allergies", follow-ups, and your profile: your name, your birth date, sex for lab ranges, blood group and height (see [Your profile](record.md#your-profile)). When you mention one of these about yourself, the AI may offer to save it.

What Rufi does when it saves:

- **Only what you said.** A detail you didn't give stays unknown. A date is saved only when you gave one, at the precision you gave it: "since 2019" stays a year. Rufi keeps the words the date came from, such as "last Monday", and the AI counts them from when you sent the message, not from when you said yes. A result always needs a date: when a report has none, the AI asks you for one, and a rough date is fine (see [Save results to your health record](documents.md#save-results-to-your-health-record)).
- **Where it came from.** The source of a change is your message the change came from: the one where you told the AI the facts, not your "yes". A record saved from a visit has the visit as its source, and the visit has its paper's page. A record's **Proof** shows them (see [Your health record](record.md)).
- **Dates to come.** A date after your message, such as a planned visit or a recheck in December, is saved as you gave it. So is a date that should already have happened but is later than your message, such as when a symptom started: the AI mentions it after saving, in case it is a slip such as a wrong year, and you can tell it to change it.
- **All or nothing.** When one part can't be saved, nothing is saved, and the AI tells you why.
- **A result already saved.** When a result has the same test, day and value as one in your health record, and the same time when both have one, Rufi doesn't save it again by itself: it tells the AI which one is saved, with its time and where it came from. A page read again is left out, or added as another source of the saved result. A real second reading is saved: the same blood pressure this morning and this evening is two readings, saved with no question. When one of them has no time, the AI decides, and asks you when it can't tell which.
- **Nothing is deleted.** A record you remove leaves your current health record, and Rufi keeps its history.
- **One medicine, one use.** A medicine you take twice a day in the same amount is one use with two times. When you take it in two ways, such as 1 tablet in the morning and half at night, each is its own use, and stopping one doesn't stop the other.
- **A medicine's times and reminders.** The AI keeps a medicine's directions as the paper or you said them, works out its times, days and last dose with you, and saves them only after your yes. Reminders are set in the chat too: "remind me", "stop reminding me", "move it to 21:30". Reminders need times: the AI asks for them first. Where they ring and what they show, you choose under **Reminders** on the Medicines page (see [Reminders](record.md#reminders)).
- **Telling the AI about a dose.** Say "I took last night's Amoxicillin at 9:15" or "I skipped my morning tablet": the AI logs it at once, as **Taken** or **Skipped** on Today does, with no yes needed, and says what it logged. When it isn't clear which dose you mean, it asks. Ask "did I miss any this week?" and it answers from what you logged: a dose you didn't log is "not logged", since only you know whether you took it. It never tells you whether to take a late dose or double one; ask your doctor or pharmacist (see [Doses](record.md#doses)).
- **A visit's medicines become yours only when you say you take them.** The AI asks "Are you taking these?" before it saves any of them as a medicine you take. One you already have gets the visit as one more source, and its details stay. When the doctor changed a dose, the old one is stopped and the new one added, so your history shows both.
- **A lab result or a measurement.** Each test belongs on one page. Tell Rufi whether you want to move the whole test or just one result. To move a single value, Rufi puts it in a different test.
- **One of your tests.** Each result is in one of your tests, such as Creatinine, and the AI says which, and asks when it isn't sure. To join two tests, split one or rename one, say so, for example "these two are the same test" (see [Your tests](record.md#your-tests)).
- **"No known allergies" has a date.** It can't stay in your health record beside an allergy that is active or whose status is unknown. When you tell the AI about such an allergy, it asks you to remove "no known allergies" in the same save.

To see your health record, open My Health or one of its pages (see [Your health record](record.md)). To change a record from there, click **Ask Rufi** on its row.

### Saving a document's results

To save the results Rufi read from a document, add the document to a message and say "save it", or "save these" with the results you chose. The AI checks the results with you first, then saves them. See [Documents](documents.md#save-results-to-your-health-record).

### Undo

Say "undo that". The AI reads the save and your health record as it is now. A change you made to your profile in Settings is among your saves too: say "undo my last profile change". It tells you what it will change back, and anything that changed after that save, and asks you. Say yes, and the AI saves the reverse, with its own receipt: a removed record is put back ("Put back result …"). The first save stays in the history. When the save added a document page or a visit as one more source of a record, the undo takes only that source off: the record stays. Undoing a visit removes the visit and what was added from it, and sets back a medicine it changed; when a medicine needs both, set back and its source taken off, you see two receipts.

### When a save and a stop meet

If you stop the reply while the AI saves, the save can still finish. Then its receipt shows in the chat, and the AI sees it the next time you write. Say "undo that" if you don't want it.

### When the AI starts agents of its own

For a task that can run on its own, the AI can start an agent of its own, a sub-agent. It gets only the task the AI gives it, never your chat, and works with the tools for its role (all of the AI's tools except asking you, or a narrower reader or researcher set), on the AI's model or another of Rufi's six, at any of the four efforts. A model whose provider isn't signed in can't start one. Between a sub-agent's turns, the AI can move it to another of the six, never while it works. On another provider's model, the sub-agent starts a new conversation there, which has its last 10 turns. It can go on after the reply ends: what it saves shows in the chat with Rufi's receipt, also after the reply, with its title after **Saved**. It saves only what you said yes to. A reader that copies your files' pages saves its copies with no receipt: they aren't part of your health record (see [Documents](documents.md#when-the-reading-ends)). In the Activity of the reply that started it, it is one line, which opens its pop-up (see [Activity](#activity)).

**At work.** While the AI's sub-agents work, each is a chip in a row above the message box, below your waiting messages: a spinner, the name the AI gave it, and how long its turn has run, such as **Reading report.pdf 0:42**. When its turn ends (done, with a question, stopped or failed), or it can't start while you're signed out, its chip goes; when the AI gives it more to do, it comes back while it works. With no sub-agent at work, there is no row.

**Its pop-up.** Click a chip, the sub-agent's line in Activity, or its name on its message in the chat, to open its pop-up over the chat. At the top: its name; its status, how long its turn has run, and its model and effort. Below, its own Activity, in the order things happened, and as it happens: the task it got from the AI and the messages that came later, each with who sent it, its notes, thinking and steps, as it reported them, and its answers and questions. While it works on a message, before its first step, "Thinking" shows under it, as in the chat. A sub-agent it started shows there as a line of its own, which opens below it. A long Activity shows its latest 50 lines, and **Show earlier** shows 50 more each time. While it works or waits, **Stop** stops it and every sub-agent it started; its stopped message goes to the AI. Esc, the close button or a click outside closes the pop-up; the sub-agent goes on.

**Its messages.** When a sub-agent writes to the AI, its message shows in the chat where the AI got it, on the right like yours, under the sub-agent's name: its result when its turn ends, its question, or what it wrote along the way. A stopped or failed one says so after the name, and so does one that can't start while you're signed out. A long message shows a few lines, and **Show all** shows the rest. Messages between the sub-agent and the agents it started don't show in the chat; they are in its pop-up. A sub-agent's message is never your words or your yes.

When a sub-agent finishes, the AI hears it by itself. If the AI isn't replying then, it replies by itself, after the sub-agent's message. If it is replying, the message goes into that reply. The AI tells you what it found, or asks you what it asks. While a sub-agent works, the AI may end its reply and say so: the sub-agent's result wakes it. The AI can also write to a sub-agent, for example to answer its question. A sub-agent that asked the AI something shows **waiting for Rufi AI** (or for the sub-agent that started it) until it gets the answer, then runs again. One that can't start because Codex, Claude or Antigravity is signed out shows **signed out**, and starts once you sign in again (or when the AI moves it to a signed-in model). Stopping the AI with everything under it stops a waiting sub-agent too.

You can stop a sub-agent in its pop-up, or ask the AI to stop one: just that one, or with every sub-agent it started. Its result goes to the AI, which says it stopped. When you ask the AI to stop everything, it stops every sub-agent and its own reply too. Then none of the stopped sub-agents' results wakes the AI, and your waiting messages don't go, also one with files: each shows **Not sent · Stopped.**, for you to **Send**, edit or remove. What waited for the stopped sub-agents is held the same way: the AI can send it again when you ask.

## While the AI replies

From the moment you send until the reply ends, the round button is **Stop** (the square) while the box is empty, and the send button once you type. Enter, or a click on it, does what [Settings › Chat](rufi:/settings/chat) › **Sending while Rufi replies** says: **Steer** (the start; two arrows that meet) or **Queue** (a list with a plus). ⌘Enter, or ⌘-click, does the other. The button's tooltip says both, such as "Click to steer, ⌘-click or ⌘Enter to queue", and while you hold ⌘ the button shows the other. Nothing appears under the box, so the box stays where it is. The chat bar also shows a turning circle before its text then, because Activity doesn't show there.

**What the AI does.** Activity shows the AI's notes, its thinking and its steps as they happen (see [Activity](#activity)). After a reload, or in another tab, it shows the same.

If you click Stop, what the AI did so far stays in Activity, and the folded line says how many steps stopped. If Rufi closed before the reply finished, its Activity shows no time, because Rufi doesn't know when the reply ended.

**Stop.** The stop button (the square) ends the reply now, in every size of the chat. What the AI wrote so far stays. Stop ends only the reply: your waiting messages go next, in order, and the sub-agents keep working (to stop one, use **Stop** in its pop-up, or ask the AI; see [When the AI starts agents of its own](#when-the-ai-starts-agents-of-its-own)). A message whose reply was still starting when you clicked Stop doesn't go: it waits as **Not sent · Stopped.**, for you to **Send**, edit or remove.

**When Rufi closes during a reply.** If you quit Rufi, or it stops suddenly, while the AI replies, the reply ends **Rufi closed before the reply finished.** When Rufi starts again, the AI carries on by itself in a new reply, before your waiting messages. Its sub-agents that were working carry on too. Rufi tells the AI and each sub-agent only that it stopped suddenly and has restarted, and to check whether a step they took just before the stop already finished before they do it again. To end a reply for good, click Stop before you quit.

If Rufi closes again and again while they work, they stop carrying on: after 5 restarts in a row, the AI and its sub-agents stay stopped, and your waiting messages show **Not sent · Stopped after 5 restarts in a row.** They go when you click **Send**, or with the next message you send. Choose how many times in [Settings › Chat](rufi:/settings/chat) › **After a restart**. With 0, the AI never carries on by itself: the reply stays stopped, and your waiting messages go as usual. The count starts again when a reply finishes, or when you send a message.

**Files.** When your message brings files that aren't read yet, Rufi tells the AI which ones. The AI has them read by readers, sub-agents it starts: each reader is a line in the reply's Activity, and a chip above the box while it works. A reader's result shows in the chat under its name, and wakes the AI, which sorts the file and tells you what it found (see [Documents](documents.md#while-a-document-is-read)). Stop ends the reply, not the readers.

**Sending while the AI replies.** You choose where a message goes:

- **Steer** puts it into the reply. The AI carries on with it in mind: it adds your message to what it is doing, and drops its work only if it has to. The message shows as waiting until the AI takes it, then in the reply. While the reply is still starting, it goes in once the AI runs.
- **Queue** keeps it until the reply ends. Then it goes in a reply of its own, in order with your other waiting messages.

Enter, or a click on the send button, does what you chose in [Settings › Chat](rufi:/settings/chat) › **Sending while Rufi replies**: **Steer** (the start) or **Queue**. ⌘Enter, or ⌘-click, does the other. A message with files goes the same way.

If the reply ends before your steer reaches it, your message goes in a following reply.

## Waiting messages

What waits shows over the bottom of the chat, just above the box, in the order it goes: your messages and Rufi's notes. It sits outside the chat's messages: the box stays where it is and the chat keeps its size when a message starts or stops waiting. At the end of the chat, its newest message shows above the list; scrolled up, the list covers the bottom of what you read. A long list scrolls there. It shows there also after a reload, a restart of Rufi, or a change of model. For each of your waiting messages you can:

- **Steer** it (two arrows that meet), while a reply runs: it goes into that reply now.
- **Edit** it (the pencil), then **Save**.
- **Move** it, to change the order: drag it up or down by its handle (the dots on its left). With the keyboard, go to the handle with Tab, press Space to pick the message up, the up and down arrows to move it, and Space to put it down. Esc puts it back where it was.
- **Remove** it (the X). It never goes to the AI.

You can also ask the AI to do these for you, for example "remove my question about the scan" or "send the held ones now". It sees what waits for it and for its sub-agents, and changes your messages when you ask. When it steers a held message, the message goes, as when you click **Send**.

The line above them says what happens next:

- **Waiting · these go in order after the reply**: they go by themselves.
- **Waiting**: no reply runs yet; they go in order after the message Rufi is giving to the AI now. That message shows in the chat as sent, with "Thinking" under it.
- **Not sent · Rufi sends these only when you say**: some messages are held, as below.
- **Waiting until you sign in**: you're signed out; they resume by themselves once Rufi sees you're signed in again, or when you switch to a signed-in model.

A message with files waits like any other. Removing it doesn't remove its files: they stay sent, and the Documents page shows **Not read yet** with **Retry**.

A held message says why under it, and goes only when you click **Send** (the paper plane); you can also edit or remove it:

- **Failed ·** and the error as it came, when Rufi couldn't hand the message to the AI, or the AI couldn't take it, for example when Codex couldn't open the AI's thread.
- **Not sent · Stopped.** You clicked Stop while its reply was still starting, so it didn't go.
- **Not sent · Stopped after 5 restarts in a row.** Rufi closed again and again while the AI worked, so the AI stopped carrying on by itself (see [While the AI replies](#while-the-ai-replies)). A new message from you sends it too, before your new one.
- **Not sent · From a backup: it waited when the backup was made.** After a restore, nothing from the past goes to the AI by itself.

When Rufi couldn't open the AI's memory of the chat (its thread), or start a new one, the failed message also has **New thread**. **Send** opens the same thread again, and the AI keeps its memory of the chat. **New thread** starts the AI with a new memory, and your chat and your health record stay as they are (see [The AI's memory of the chat](#the-ais-memory-of-the-chat)). While a reply runs, only **Send** shows (the message then goes after the reply); **New thread** shows again once the reply has ended. If Send meets an error again, the message waits again with both buttons. The message keeps waiting like this when you reload or Rufi starts again. When you click in two tabs, the first click counts, and the other tab shows what happened.

## Rufi's lines

Some things happen outside your chat. Rufi tells you with its own line in the chat. For example, after you delete a document, a line says **Deleted Sunrise Labs August.pdf**. When you chose **Delete file and results**, the chat opens, and the AI asks you about the document's results (see [Documents](documents.md#when-results-from-it-are-in-your-health-record)). Rufi writes these lines, not the AI, and they are never your words. Reading a file is not one of them: a reader is a line in your reply's Activity (see [Documents](documents.md#while-a-document-is-read)). Lines from an earlier version, such as "Reading thyrocare-aug.pdf · 5 pages", stay in the chat as they were.

When the AI should know too, Rufi gives it a note:

- **When nothing runs**, the AI gets the note at once, in a short reply of its own. In that reply the AI explains or asks. It carries on with work you already asked for, and asks you first before any new change: every save rests on a message of yours.
- **When a reply runs**, the note waits among the waiting messages above the box, as "Rufi's note", and goes in its turn after the reply, in a short reply of its own. Each note gets its own reply. **Remove** it if the AI doesn't need it.
- **When you're signed out**, it waits with the line on how to sign in, such as "You're signed out. Sign in with ChatGPT to chat.", and resumes by itself once Rufi sees you're signed in again, or when you switch to a signed-in model.

## The model and effort

The model and effort that answer show in the box, next to the send button, in every size of the chat: for example "GPT-6-Astra Medium". Click them to open one menu with both. It stays open while you choose, so you can set both in one go; a click outside it, a click on the model and effort again, or Esc closes it.

**The model.** Your chat has one model at a time. To change it, choose another in the menu: a tick shows the one that answers now. Rufi supports six models across three providers: GPT-6-Astra and GPT-6.1-Sol with your ChatGPT plan, Claude Fable 5.1 and Claude Opus 5.5 with Claude, and Gemini 4 Carbon and Gemini 4 Neon with Antigravity. The menu lists only models from providers that are signed in (plus the chat's current model, shown disabled, if its provider later signed out). When no provider is signed in, the menu shows **Sign in** (see [Signing in](signing-in.md)). A new chat starts on GPT-6-Astra (or the first signed-in model). Choose another before your first message if you like.

**The effort** is how hard the AI thinks before it answers: Low is faster, Medium gives careful answers at a good speed, and High and XHigh think longer. Rufi offers the same four choices for every model; if a model doesn't support the level you chose, it keeps its current level. Your chat starts at Medium. A new effort applies from the next reply, and the AI keeps its memory of the chat.

**When the model changes.** A reply that runs on another model or effort than the reply before it shows a quiet line above your message, with both: "Model changed: GPT-6.1-Sol XHigh → Claude Opus 5.5 High". Each reply keeps the model and effort it ran with, so the line stays after a reload. Replies from before this version of Rufi kept no effort: after one, the line shows only when the model changed, and names no effort for it. A sub-agent's pop-up shows the same line when the AI moves it to another model or effort.

Rufi keeps the model and effort for your chat. You can't change them while a reply runs. Rufi says so: stop the reply, then change them. A new model answers from the next reply, and it has the whole chat: the AI keeps its memory of the chat. A model of another provider starts a new thread there, with the chat's last messages. Messages waiting because you were signed out resume at once on the new model if its provider is signed in, and other waiting messages go to the new model too.

**Context used.** Off by default. Turn it on in **Settings** › **AI & Chat** › **More chat options** › **Context used** on your Mac (or **Profile** › **Chat** › **Show context used** on your iPhone) to see a small grey ring with a percentage, such as "38%", beside the model and effort: how much of the AI's memory of the chat is in use, as the AI last reported it. Point at it, or move to it with Tab, to see what it means. When enabled, it shows after the AI's first reply, and keeps its value when you reload. It changes after each step of a reply, not with each word. After a compaction or another model, it keeps the old value until the next reply. After a new thread, it shows nothing until the AI's first reply there. When the AI doesn't say how big its memory is, there is no ring. A full memory is normal: near full, Codex compacts the chat history.

**Your plan's usage.** The AI can see how much of your plan is used now, for Codex (your ChatGPT plan), Claude and Antigravity, and when each limit resets, as each last reported it. Before a big job, such as several sub-agents or a long document, it may look. When little is left, it may do less at once, choose a lighter model or effort for its sub-agents, or tell you when the limit resets and let you choose. On Codex and Claude, Rufi sees no usage for a provider until a reply has run on it since Rufi started; on Antigravity, Rufi can read usage once it is signed in. To see your ChatGPT plan's usage yourself, open **Settings** › **Sign-in** › **Manage usage**.

## The AI's memory of the chat

Your chat is always kept whole in Rufi, and the AI can read all of it. The AI also keeps its own working memory of the chat, a thread, while you talk.

**Compacted.** When that memory gets near full, Codex, the AI's agent, compacts the chat history: it replaces the older part of the AI's memory with a summary, in the same thread. The chat shows "Compacting chat history…" while it runs, and "Chat history compacted" once it is done. A message you send meanwhile waits, as during any reply. If you stop the reply, or Rufi closes, while it compacts, the line goes away. Another model or effort keeps the same thread; if the new model has a smaller memory, the AI can compact, and the chat says so.

**New thread.** The AI starts a new thread only when its own copy of the chat is gone (for example after a restore, a move of Rufi's data, when its files were deleted, or when the AI's working state, `agents.sqlite`, is missing), or when you click **New thread** on a waiting message. The new thread has the chat's last 10 messages that reached the AI, never one still waiting, and the AI reads further back when it needs to. When Rufi can't open the AI's thread for another reason, it doesn't start a new one by itself: your message waits as **Failed** with the error, **Send** and **New thread** (see [Waiting messages](#waiting-messages)).

**New rules.** When Rufi's rules for the AI change, after a Rufi update or when you choose another emergency region or another way replies look, the AI gets the new rules with its next reply, also one it starts by itself (for example when a helper finishes), and the chat shows no line. A reply already running keeps the rules it started with. If the AI can't take them, your message waits as **Failed · The AI couldn't take Rufi's new instructions, so it can't reply now. Try again.**, with **Send** and **New thread**.

## What you typed but didn't send

Rufi saves what you type in the box as the chat's draft, a moment after you stop typing, and at once when you go to another page. It does this quietly: nothing shows under the box. A saved draft stays when you change the size of the chat, go to another page, reload the page or start Rufi again. Rufi never sends a draft by itself.

Wait a moment after you stop typing before you reload, close the page or stop Rufi: what you typed in the last moment before can be lost. If a save fails, the box says "Not saved" with the reason, and your text stays in this tab, also when you go to another page and back. Click **Retry** to save it again.

If you type in the chat in two browser tabs at once, the last save wins: each tab saves its text over the other's, and a tab shows the other's text only when you reload it. Type in one tab at a time.
