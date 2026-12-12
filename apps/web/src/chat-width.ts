// Full-page chat reading column width: Compact, Wide (default) or Full.
// Kept in browser localStorage and synced across open components and tabs.
import { useEffect } from "react";
import { create } from "zustand/react";

export type ChatWidth = "compact" | "wide" | "full";

export const CHAT_WIDTH_KEY = "rufi.chatWidth";

const DEFAULT_CHAT_WIDTH: ChatWidth = "wide";

export const CHAT_WIDTH_CLASSES: Record<ChatWidth, string> = {
  compact: "max-w-[700px]",
  wide: "max-w-[960px]",
  full: "max-w-none",
};

export function parseChatWidth(value: string | null | undefined): ChatWidth {
  if (value === "compact" || value === "wide" || value === "full") {
    return value;
  }
  return DEFAULT_CHAT_WIDTH;
}

function browserStorage(): Storage | undefined {
  try {
    return typeof globalThis.localStorage === "undefined"
      ? undefined
      : globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function readChatWidth(
  storage: Pick<Storage, "getItem"> | undefined = browserStorage(),
): ChatWidth {
  if (!storage) return DEFAULT_CHAT_WIDTH;
  try {
    return parseChatWidth(storage.getItem(CHAT_WIDTH_KEY));
  } catch {
    return DEFAULT_CHAT_WIDTH;
  }
}

function writeChatWidth(
  width: ChatWidth,
  storage: Pick<Storage, "setItem"> | undefined = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(CHAT_WIDTH_KEY, width);
    return true;
  } catch {
    return false;
  }
}

const useChatWidthStore = create<{ width: ChatWidth }>(() => ({
  width: readChatWidth(),
}));

export function setChatWidth(
  width: ChatWidth,
  storage: Pick<Storage, "setItem"> | undefined = browserStorage(),
): void {
  useChatWidthStore.setState({ width });
  writeChatWidth(width, storage);
}

export function useChatWidth(): ChatWidth {
  const width = useChatWidthStore((state) => state.width);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== null && event.key !== CHAT_WIDTH_KEY) return;
      useChatWidthStore.setState({ width: parseChatWidth(event.newValue) });
    };
    addEventListener("storage", sync);
    return () => {
      removeEventListener("storage", sync);
    };
  }, []);
  return width;
}
