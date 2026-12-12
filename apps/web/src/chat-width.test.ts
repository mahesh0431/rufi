import { describe, expect, it } from "vitest";
import {
  CHAT_WIDTH_CLASSES,
  CHAT_WIDTH_KEY,
  parseChatWidth,
  readChatWidth,
  setChatWidth,
} from "./chat-width.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("chat-width", () => {
  it("defaults to wide when empty or unknown and accepts compact, wide, and full", () => {
    expect(parseChatWidth(null)).toBe("wide");
    expect(parseChatWidth(undefined)).toBe("wide");
    expect(parseChatWidth("")).toBe("wide");
    expect(parseChatWidth("narrow")).toBe("wide");
    expect(parseChatWidth("compact")).toBe("compact");
    expect(parseChatWidth("wide")).toBe("wide");
    expect(parseChatWidth("full")).toBe("full");
  });

  it("maps each width to its full-page Chat max-width class", () => {
    expect(CHAT_WIDTH_CLASSES).toEqual({
      compact: "max-w-[700px]",
      wide: "max-w-[960px]",
      full: "max-w-none",
    });
  });

  it("reads and persists width in storage and falls back safely when storage throws", () => {
    const store = memoryStorage();
    expect(readChatWidth(store)).toBe("wide");

    setChatWidth("compact", store);
    expect(store.getItem(CHAT_WIDTH_KEY)).toBe("compact");
    expect(readChatWidth(store)).toBe("compact");

    setChatWidth("full", store);
    expect(store.getItem(CHAT_WIDTH_KEY)).toBe("full");
    expect(readChatWidth(store)).toBe("full");

    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readChatWidth(broken)).toBe("wide");
    expect(() => {
      setChatWidth("wide", broken);
    }).not.toThrow();
  });
});
