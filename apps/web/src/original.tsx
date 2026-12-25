// A document's original, one page at a time, as the reader saw it: beside
// what Rufi read from it (./document-page.tsx) and beside the chat
// (./source-pane.tsx). It opens on the page asked for, with a way to the
// pages before and after, and closer.
import type { DocumentItems, DocumentSummary } from "@rufi/contracts/documents";
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import { useState } from "react";
import { PageImage } from "./page-image.tsx";
import { pagePath } from "./pages.ts";
import { IconButton } from "./ui.tsx";

export function Original({
  personId,
  documentId,
  pages,
  position: asked,
  place,
  show,
  mark,
}: {
  personId: string;
  documentId: string;
  pages: DocumentItems["pages"];
  /** The page asked for, if any. Not this document's: said so, over the first. */
  position: number | undefined;
  /** Its pages in what the person added, when it is split from it. */
  place: DocumentSummary["place"] | undefined;
  show: (position: number) => void;
  /** The part of the page to mark: [x, y, width, height], each 0 to 1. */
  mark?: readonly number[] | undefined;
}) {
  const [close, setClose] = useState(false);
  // A document split from an add keeps the add's page numbers: pages 3–4.
  // Its labels and its image all come from the one page found here.
  const found = pages.findIndex((page) => page.position === asked);
  const index = Math.max(0, found);
  const page = pages[index];
  if (!page) return null;
  const { position } = page;
  const [x, y = 0, width = 0, height = 0] = mark ?? [];
  const before = pages[index - 1];
  const after = pages[index + 1];
  return (
    <section
      aria-label="Page"
      className="@container/page relative flex min-h-[320px] min-w-0 flex-1 flex-col bg-desk"
    >
      {asked !== undefined && found === -1 && (
        <p role="status" className="px-6 pt-4 text-muted">
          Page {asked} isn't in this document.
        </p>
      )}
      <div
        tabIndex={0}
        role="group"
        aria-label={`Page ${String(position)}`}
        className="flex flex-1 overflow-auto p-6 pb-20 outline-offset-[-2px] @max-[520px]/page:pb-32"
      >
        <div
          className={`relative m-auto mt-0 h-fit shrink-0 ${close ? "w-[180%]" : "w-full max-w-[720px]"}`}
        >
          <PageImage
            key={position}
            personId={personId}
            path={pagePath(personId, documentId, position, close)}
            alt={`Page ${String(index + 1)} of ${String(pages.length)}`}
            className="block w-full rounded-sm shadow-menu"
          />
          {x !== undefined && (
            <span
              aria-hidden
              className="pointer-events-none absolute hidden rounded-md border-2 border-accent bg-accent/10 [img~&]:block"
              style={{
                left: `${String(x * 100)}%`,
                top: `${String(y * 100)}%`,
                width: `${String(width * 100)}%`,
                height: `${String(height * 100)}%`,
              }}
            />
          )}
        </div>
      </div>
      {/* In a narrow part it stands above the chat bar. */}
      <div className="absolute bottom-5 left-1/2 @max-[520px]/page:bottom-[72px] flex -translate-x-1/2 items-center gap-1 rounded-[10px] bg-surface p-1 whitespace-nowrap shadow-float">
        {pages.length > 1 && (
          <IconButton
            label="Previous page"
            icon={ChevronLeft}
            disabled={before === undefined}
            onClick={() => {
              if (before) show(before.position);
            }}
          />
        )}
        <span className="px-2">
          <b className="font-semibold">
            Page {index + 1} of {pages.length}
          </b>
          {place && (
            <span className="text-xs text-muted">
              {" "}
              (page {position} of {place.of} in the file)
            </span>
          )}
        </span>
        {pages.length > 1 && (
          <IconButton
            label="Next page"
            icon={ChevronRight}
            disabled={after === undefined}
            onClick={() => {
              if (after) show(after.position);
            }}
          />
        )}
        <IconButton
          label={close ? "Zoom out" : "Zoom in"}
          icon={close ? ZoomOut : ZoomIn}
          onClick={() => {
            setClose(!close);
          }}
        />
      </div>
    </section>
  );
}
