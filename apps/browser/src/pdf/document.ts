import { extractDocument } from "../engine/model-session.js";

export const MAX_TEXT = 200_000;
const MAX_FILE = 25 * 1024 * 1024;

export async function readResume(file: File, signal?: AbortSignal) {
  if (!file.size) throw new Error("This file is empty. Choose another résumé.");
  if (file.size > MAX_FILE) throw new Error("This file exceeds 25 MiB. Export a smaller copy, or paste the résumé.");
  if (!/\.(?:pdf|docx|txt)$/i.test(file.name)) throw new Error("Choose a PDF, DOCX, or UTF-8 text file.");
  const document = await extractDocument(file, signal);
  if (document.pdfLayout === "scanned") throw new Error("This PDF has too little selectable text.");
  const text = document.text.trim();
  if (!text) throw new Error("No text was found. Paste the résumé or choose a different file.");
  if (text.length > MAX_TEXT) throw new Error("The extracted text is too long. Paste a shorter version.");
  return { ...document, text };
}
