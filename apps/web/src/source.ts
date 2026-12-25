// The document open beside the chat, if one is. Only the chat's own page
// opens one; leaving the page closes it.
import { create } from "zustand/react";

export interface OpenSource {
  personId: string;
  documentId: string;
  /** The page cited, by its position in the document. */
  page?: number;
}

export const useSource = create<{
  source: OpenSource | null;
  /** What was pressed to open it, for the focus to go back to. */
  from: HTMLElement | null;
}>(() => ({ source: null, from: null }));

export const openSource = (source: OpenSource, from: HTMLElement) => {
  useSource.setState({ source, from });
};

export const closeSource = () => {
  const { from } = useSource.getState();
  useSource.setState({ source: null, from: null });
  from?.focus();
};
