# Signing in

Rufi's AI runs on Codex, with your ChatGPT plan, on Claude, with your Claude account, or on Antigravity, with your Google account, when you choose one of their models. Claude runs on the Claude Code installed on your Mac, and Antigravity runs on the `agy` command installed on your Mac. Codex and Claude each sign in by themselves, in your browser, and keep and renew their own sign-in in your data folder. Antigravity uses your Google account sign-in on your Mac, shared with `agy` there. Rufi keeps no password or token of its own.

You can sign in in Rufi, or with terminal commands.

## Sign in in Rufi

1. In the first run, click **Sign in with ChatGPT** to sign Codex in. Later, click "Not signed in" at the bottom of the sidebar, **Sign in** in [Settings › Sign-in](rufi:/settings/sign-in), or **Sign in** by the chat's box after you sent while signed out: the **Sign in** page has Codex, Claude and Antigravity.
2. For Codex and Claude, click the provider's button. Your browser opens on the sign-in page: ChatGPT's for Codex, Claude's for Claude. If it doesn't open, click **open the sign-in page** in Rufi.
3. Sign in there.
4. Go back to Rufi. It goes on by itself when you are signed in.

For Antigravity, run `agy acp --login` in Terminal, sign in with your Google account, then click **Check again** in Rufi.

Rufi waits up to 5 minutes for you, for one sign-in at a time. If the sign-in doesn't finish, Rufi says why; click the button to try again.

### Sign in to ChatGPT from a paired iPhone

If Codex (ChatGPT) signs out while you are away from your Mac, you can sign back in from a paired iPhone: tap **Sign in** in **Profile** › **AI** or on a message waiting for sign-in (or **Sign in with ChatGPT** in the chat's model menu when no provider is signed in). Rufi on your Mac starts ChatGPT's device code sign-in and shows a one-time code on your iPhone; tap **Copy code & open ChatGPT** and enter the code in your browser. ChatGPT's **Device code sign-in** setting must be on in ChatGPT **Settings › Security** (for a managed or workspace ChatGPT account, a workspace admin may also need to enable it). Claude and Antigravity sign in on your Mac only.

## Your sign-in in Settings

[Settings › Sign-in](rufi:/settings/sign-in), the first group of Settings, shows Codex, Claude and Antigravity as each reports itself:

- Codex signed in: with your ChatGPT account's email. **Manage usage** opens your ChatGPT plan's usage page in your browser.
- Claude signed in: Rufi shows that it is, not as whom.
- Antigravity signed in: Rufi shows that it is, not as whom.
- Not signed in: click **Sign in**, as above.
- When Rufi can't ask Codex, Claude or Antigravity, for example because Claude or `agy` isn't installed on your Mac, it shows why.

Each signed-in provider's models appear in the chat's model menu; providers that aren't signed in are hidden there (except the chat's active model, shown disabled, if its provider later signed out). A chat on one of Claude's models needs only Claude's sign-in, a chat on one of Antigravity's only Antigravity's, and a chat on one of Codex's only Codex's.

## Sign in from the terminal

The `pnpm rufi` commands below use your data folder, so they can't run while Rufi runs. Stop Rufi first (Ctrl-C in the terminal where `pnpm start` runs), and run `pnpm start` again when you're done.

1. Run `pnpm rufi signin` to sign Codex in, `pnpm rufi signin claude` for Claude, or `pnpm rufi signin antigravity` for Antigravity. Each runs the provider's own sign-in (`codex login`, `claude auth login`, `agy acp --login`). Your browser opens on its sign-in page; if it doesn't, use the link it shows.
2. Sign in there.

For Antigravity, you can also run `agy acp --login` directly in Terminal without stopping Rufi, then click **Check again** in Rufi.

To check, stop Rufi and run `pnpm rufi status`. It shows whether Codex, Claude and Antigravity are signed in, each in its own words.

## Staying signed in

Codex, Claude and Antigravity renew their sign-ins by themselves. Rufi asks each how it's signed in when Rufi starts, every 5 minutes, and when you sign in, and remembers the answer, so sending a message doesn't wait for them. If one ends, for example because you signed out in your ChatGPT, Claude or Google account settings, the next reply on it fails with its words, and from then on Rufi shows you're signed out, and you sign in again.

## What is kept, and where

| What                         | Where                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Codex's ChatGPT sign-in      | `codex/auth.json` in your data folder, kept by Codex                                                          |
| Claude's sign-in             | Your Mac's Keychain, kept by Claude for the `claude` folder in your data folder                               |
| Antigravity's Google sign-in | Shared on your Mac, kept by `agy` (its conversations and settings stay in `antigravity/` in your data folder) |

The AI's commands can't read Codex's `auth.json`, Claude's folder, Antigravity's folder or your Mac's keychain files (`Library/Keychains` in your home folder), where Claude and Antigravity keep their sign-ins. A test on a Mac that this keeps Claude's sign-in from the AI's commands in practice is still to be run. A backup holds none of these, and a move leaves Codex's and Claude's sign-ins behind: after a restore or a move, sign in to them again (Antigravity's sign-in is shared on your Mac).

## Sign out

Signing out is in the terminal only.

- For Codex or Claude, stop Rufi, then run `pnpm rufi signout` for Codex or `pnpm rufi signout claude` for Claude. Each signs itself out.
- For Antigravity, there is no `pnpm rufi signout`: run `/logout` inside `agy` in Terminal (you don't need to stop Rufi). Because Antigravity shares your `agy` sign-in on your Mac, signing out there signs `agy` out across your Mac too.

Signing out doesn't remove your records or your data folder.
