// Small PDFs made here, for tests that need pages no fixture file has.

/** A PDF of these numbered objects, the first its catalog. */
export function pdfOf(objects: readonly string[]): Uint8Array {
  let text = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(text.length);
    text += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
  }
  const xref = text.length;
  text += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n${offsets
    .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
    .join(
      "",
    )}trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return new TextEncoder().encode(text);
}

export const FONT = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

/** A page's own two objects: the page, then its line of text. */
export function pageOf(line: string, font: number, content: number): string[] {
  const drawn = `BT /F1 12 Tf 40 800 Td (${line}) Tj ET`;
  return [
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${String(font)} 0 R >> >> /Contents ${String(content)} 0 R >>`,
    `<< /Length ${String(drawn.length)} >>\nstream\n${drawn}\nendstream`,
  ];
}

/** A PDF with a page for each line. */
export const pdfWithPages = (lines: readonly string[]): Uint8Array =>
  pdfOf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${lines.map((_, at) => `${String(4 + at * 2)} 0 R`).join(" ")}] /Count ${String(lines.length)} >>`,
    FONT,
    ...lines.flatMap((line, at) => pageOf(line, 3, 5 + at * 2)),
  ]);
