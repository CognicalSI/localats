export interface PdfTextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  hidden?: boolean;
}

export type PageLayout = "single-column" | "two-column" | "table-grid";

export interface PageExtraction {
  pageNumber: number;
  text: string;
  lines: string[];
  charCount: number;
  columns: number;
  layout: PageLayout;
  warnings: string[];
  suspiciousHiddenItems: number;
  suspiciousHiddenTextChars: number;
  suspiciousHiddenText: string;
  itemCount: number;
  visibleItemCount: number;
}

export interface ResumeExtraction {
  sourceFormat: "pdf" | "docx" | "txt" | "md";
  text: string;
  lines: string[];
  pages: string[];
  pageCount: number;
  lineCount: number;
  extractedChars: number;
  isScanned: boolean;
  warnings: string[];
  suspiciousHiddenTextChars: number;
  suspiciousHiddenItems: number;
  suspiciousHiddenText: string;
  removedHeaderFooterLines: string[];
  pageExtractions: PageExtraction[];
}
