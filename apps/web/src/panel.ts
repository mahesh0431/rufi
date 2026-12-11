// Where the person's chat shows: the toggleable right Chat Split pane (⌘J)
// beside reading pages, or the full Chat page. Pages add to the chat box
// with `askRufi`: the chips go in the box and the right split pane opens so
// the person sees their chip ready to send beside the page.
import { create } from "zustand/react";
import { boxFor } from "./boxes.ts";
import type { BoxChip, BoxState } from "./draft.ts";

export const usePanel = create<{
  /** The right Chat Split pane is open beside the current reading page. */
  open: boolean;
  /** Where focus was before it opened, to go back to on close. */
  focusBefore: Element | null;
  /** Counts the adds from the pages: each one focuses the split pane's box. */
  asked: number;
  /** Why the last add from a page didn't go in the box. */
  refused: string | null;
  /** The split pane opens on the next page (used after document deletion). */
  openNext: boolean;
}>(() => ({
  open: false,
  focusBefore: null,
  asked: 0,
  refused: null,
  openNext: false,
}));

/** Opens the right Chat Split pane, remembering where focus goes back to. */
export const openPanel = () => {
  if (usePanel.getState().open) return;
  usePanel.setState({ open: true, focusBefore: document.activeElement });
};

/** Closes the right Chat Split pane, returning focus if still connected. */
export const closePanel = () => {
  const back = usePanel.getState().focusBefore;
  usePanel.setState({ open: false, focusBefore: null });
  if (
    back instanceof HTMLElement &&
    back.isConnected &&
    back !== document.body
  ) {
    back.focus();
  }
};

/**
 * Syncs panel state on route navigation: closes when entering the full Chat
 * page, honours `openNext`, and otherwise preserves an open split pane across
 * reading pages so the person can browse alongside Chat.
 */
export const syncPanelRoute = (onChatPage: boolean) => {
  usePanel.setState((now) => ({
    open: onChatPage ? false : now.open || now.openNext,
    openNext: false,
    focusBefore: onChatPage ? null : now.focusBefore,
    refused: null,
  }));
};

/**
 * A window too narrow for a split pane next to the page: open full Chat
 * instead.
 */
export const isSmall = () =>
  matchMedia("(max-width: 799px), (max-height: 499px)").matches;

/** The page of a person's chat. */
export const chatPage = (personId: string) =>
  ({ to: "/people/$personId/chat", params: { personId } }) as const;

/** Why the box takes nothing now, in words for the person; null: it does. */
export function whyClosed(state: BoxState): string | null {
  if (!state.loaded) return "The chat box is still loading.";
  if (state.sending) return "A message is being sent.";
  if (state.unresolved) {
    return "Your last message may not have reached Rufi: send it again or change it first.";
  }
  return null;
}

/**
 * Puts `chips` (and `text`, after what is there) in the person's chat box
 * and opens the right Chat Split pane so the person can send beside the page.
 * When the box takes nothing now, the box says why. False then.
 */
export function askRufi(
  personId: string,
  chips: readonly BoxChip[],
  text = "",
): boolean {
  const box = boxFor(personId);
  const state = box.store.getState();
  const why = whyClosed(state);
  if (why !== null) {
    usePanel.setState({
      open: true,
      refused: state.unresolved ? why : `${why} Add this again in a moment.`,
    });
    return false;
  }
  box.append(text, chips);
  usePanel.setState((now) => ({
    open: true,
    focusBefore: now.open ? now.focusBefore : document.activeElement,
    asked: now.asked + 1,
    refused: null,
  }));
  return true;
}
