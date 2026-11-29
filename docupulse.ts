export type RibbonTab = 'home' | 'pages' | 'ai' | 'export';
export type LeftTab = 'thumbs' | 'outline' | 'files';
export type AiTab = 'condense' | 'rewrite' | 'ask' | 'glossary';
export type RewriteMode = 'simplify' | 'summarize' | 'expand' | 'grammar' | 'executive' | 'bullets';
export type GlossaryCategory = 'all' | 'term' | 'date' | 'action';

export interface PdfAnnotation {
  id: string;
  x: number;
  y: number;
  text: string;
  color: string;
}

export interface WorkspacePage {
  id: string;
  type: 'doc' | 'pdf';
  html?: string;
  pdfLibId?: string;
  pdfBytes?: Uint8Array | null;
  pdfPageIndex?: number;
  renderedText?: string;
  imageBase64?: string | null;
  rotation: number;
  width: number;
  height: number;
  annotations: PdfAnnotation[];
}

export interface LibraryFile {
  id: string;
  name: string;
  bytes: Uint8Array;
  pageCount: number;
  textByPage: string[];
  imageBase64ByPage?: Array<string | null>;
}

export interface MergeQueueItem {
  id: string;
  name: string;
  type: 'active' | 'pdf';
  bytes?: Uint8Array;
  pageCount: number;
}

export interface PageSummaryItem {
  page: number;
  topic: string;
  points: string[];
}

export interface SummaryResult {
  docName: string;
  execSummary: string;
  highlights: string[];
  pageSummaries: PageSummaryItem[];
  isCurrentDoc: boolean;
  provider: 'gemini' | 'local';
}

export interface GlossaryItem {
  id: string;
  type: 'term' | 'date' | 'action';
  label: string;
  detail: string;
  page: number;
}

export interface CompareMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  provider?: 'gemini' | 'local';
}
