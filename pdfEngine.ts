import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import type { LibraryFile, MergeQueueItem, SummaryResult, WorkspacePage } from '../types/docupulse.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

export function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function stripHtml(html?: string): string {
  const tmp = document.createElement('div');
  tmp.innerHTML = html || '';
  return (tmp.textContent || tmp.innerText || '').replace(/\s+/g, ' ').trim();
}

export function getPagePlainText(page: WorkspacePage): string {
  let base = page.type === 'doc' ? stripHtml(page.html) : (page.renderedText || '');
  if (page.annotations && page.annotations.length > 0) {
    base += ' ' + page.annotations.map((a) => a.text).join(' ');
  }
  return base.trim();
}

export async function extractPdfTextAndCount(bytes: Uint8Array): Promise<{
  numPages: number;
  textByPage: string[];
  imageBase64ByPage: Array<string | null>;
}> {
  const copy = new Uint8Array(bytes);
  const pdf = await pdfjsLib.getDocument({ data: copy }).promise;
  const textByPage: string[] = [];
  const imageBase64ByPage: Array<string | null> = [];
  let scannedRendered = 0;

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const items = content.items as Array<{ str?: string }>;
    const text = items
      .map((item) => item.str || '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    textByPage.push(text || `(Scanned or graphic content on page ${i})`);

    // If page has very little selectable text (scanned/image/slide), render JPEG for multimodal AI
    if (text.length < 60 && scannedRendered < 15 && typeof document !== 'undefined') {
      try {
        const unscaled = page.getViewport({ scale: 1 });
        const scale = Math.min(1.5, 920 / Math.max(1, unscaled.width));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport, canvas }).promise;
          const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
          imageBase64ByPage.push(dataUrl.split(',')[1] || null);
          scannedRendered += 1;
        } else {
          imageBase64ByPage.push(null);
        }
      } catch {
        imageBase64ByPage.push(null);
      }
    } else {
      imageBase64ByPage.push(null);
    }
  }
  return { numPages: pdf.numPages, textByPage, imageBase64ByPage };
}

export async function renderPdfPageToCanvas(
  pageObj: WorkspacePage,
  canvas: HTMLCanvasElement,
  targetWidth: number,
): Promise<void> {
  if (!pageObj.pdfBytes || pageObj.pdfPageIndex === undefined) return;
  const copy = new Uint8Array(pageObj.pdfBytes);
  const pdf = await pdfjsLib.getDocument({ data: copy }).promise;
  const page = await pdf.getPage(pageObj.pdfPageIndex + 1);
  const unscaled = page.getViewport({ scale: 1, rotation: pageObj.rotation || 0 });
  const scale = targetWidth / unscaled.width;
  const viewport = page.getViewport({ scale: scale * 1.5, rotation: pageObj.rotation || 0 });

  canvas.width = viewport.width;
  canvas.height = viewport.height;
  canvas.style.width = `${targetWidth}px`;
  canvas.style.height = `${Math.round(targetWidth * (unscaled.height / unscaled.width))}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
}

interface DemoSection {
  heading: string;
  paragraphs: string[];
}

export async function createDemoPdfBytes(title: string, sections: DemoSection[]): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const page = pdfDoc.addPage([595, 842]);
    page.drawRectangle({ x: 0, y: 800, width: 595, height: 42, color: rgb(0.145, 0.388, 0.92) });
    page.drawText(`${title}  -  Page ${i + 1} of ${sections.length}`, {
      x: 44,
      y: 816,
      size: 10.5,
      font: fontBold,
      color: rgb(1, 1, 1),
    });

    page.drawText(sec.heading, {
      x: 44,
      y: 752,
      size: 16.5,
      font: fontBold,
      color: rgb(0.09, 0.13, 0.2),
    });

    let y = 720;
    for (const para of sec.paragraphs) {
      const words = para.split(' ');
      let line = '';
      for (const w of words) {
        const test = line ? `${line} ${w}` : w;
        if (fontReg.widthOfTextAtSize(test, 11) > 505) {
          page.drawText(line, { x: 44, y, size: 11, font: fontReg, color: rgb(0.2, 0.25, 0.33) });
          y -= 17;
          line = w;
        } else {
          line = test;
        }
      }
      if (line) {
        page.drawText(line, { x: 44, y, size: 11, font: fontReg, color: rgb(0.2, 0.25, 0.33) });
        y -= 24;
      }
    }

    page.drawText('DocuPulse AI Reference Artifact', {
      x: 44,
      y: 32,
      size: 9,
      font: fontReg,
      color: rgb(0.5, 0.55, 0.62),
    });
  }

  return await pdfDoc.save();
}

export async function initDemoWorkspaceData(): Promise<{
  docTitle: string;
  pages: WorkspacePage[];
  libraryFiles: LibraryFile[];
  referencePdfId: string;
}> {
  const appendixPdfBytes = await createDemoPdfBytes('Q4 AI Product Strategy — Technical & Budget Appendix', [
    {
      heading: '3. Security, Compliance & Architecture Milestones',
      paragraphs: [
        'All document processing pipelines must enforce client-side encryption prior to cloud inference. Zero-retention API agreements with Gemini Enterprise endpoints ensure customer PDFs are never used for model training.',
        'Key milestone dates: Security Penetration Audit concludes November 15, SOC2 Type II attestation target is December 10, and Hybrid On-Device OCR Beta launches January 18.',
        'Action Item: Platform Engineering must migrate PDF worker threads to WebAssembly SIMD before December 1 to cut 100-page rendering latency by 45%.',
      ],
    },
    {
      heading: '4. Q4 Budget Allocation & Success KPIs',
      paragraphs: [
        'Total approved Q4 engineering and AI compute budget is $420,000, allocated across Cloud Inference (38%), Core Editor UX (34%), and Enterprise SSO & Audit Logging (28%).',
        'Target KPIs: Reduce average document review time from 42 minutes to under 6 minutes using Page-by-Page Condenser, achieve 99.4% export fidelity across merged PDFs, and reach 18,000 weekly active teams.',
        'Action Item: Product Operations to finalize enterprise pricing tiers and publish the migration playbook by November 28.',
      ],
    },
  ]);

  const refPdfBytes = await createDemoPdfBytes('Enterprise Security & Procurement Policy v2.4', [
    {
      heading: '1. Mandatory Data Privacy & AI Vendor Controls',
      paragraphs: [
        'Section 4.2 mandates that any third-party LLM integration used on financial or legal PDFs must enforce TLS 1.3, zero data retention, and explicit user-initiated redaction for PII fields.',
        'Maximum single-document upload threshold for browser processing is 150 MB, and all exported artifacts must preserve audit trail metadata.',
      ],
    },
    {
      heading: '2. Q4 Procurement Freeze & Approval Deadlines',
      paragraphs: [
        'Notice: All new cloud infrastructure contracts exceeding $50,000 require CFO sign-off no later than November 22 due to year-end fiscal freeze.',
        'Security Exception Process: Engineering leads requesting WebAssembly or client-side AI model weights must submit an SBOM manifest 14 days prior to release.',
      ],
    },
  ]);

  const appLibId = uid();
  const refLibId = uid();
  const appMeta = await extractPdfTextAndCount(appendixPdfBytes);
  const refMeta = await extractPdfTextAndCount(refPdfBytes);

  const libraryFiles: LibraryFile[] = [
    {
      id: appLibId,
      name: 'Q4_Technical_Appendix.pdf',
      bytes: appendixPdfBytes,
      pageCount: appMeta.numPages,
      textByPage: appMeta.textByPage,
    },
    {
      id: refLibId,
      name: 'Enterprise_Security_Policy_v2.4.pdf',
      bytes: refPdfBytes,
      pageCount: refMeta.numPages,
      textByPage: refMeta.textByPage,
    },
  ];

  const pages: WorkspacePage[] = [
    {
      id: uid(),
      type: 'doc',
      rotation: 0,
      width: 794,
      height: 1123,
      annotations: [],
      html: `
        <h1>Q4 Product Strategy &amp; Enterprise AI Roadmap</h1>
        <p style="color:#475569;font-size:13px;"><strong>Prepared by:</strong> Product &amp; AI Architecture Team &nbsp;·&nbsp; <strong>Status:</strong> Executive Draft &nbsp;·&nbsp; <strong>Target Release:</strong> Q4 2026</p>
        <h2>1. Executive Vision &amp; Problem Statement</h2>
        <p>Knowledge workers spend an average of 4.6 hours per week reviewing multi-page contracts, technical specifications, and compliance PDFs. Traditional office suites treat editing, merging, and AI comprehension as disconnected workflows.</p>
        <p><strong>DocuPulse AI</strong> unifies a familiar Word-style document editor with lossless PDF page orchestration and a page-by-page AI condenser that guarantees zero skipped sections across long reports.</p>
        <h2>2. Core Q4 Deliverables</h2>
        <ul>
          <li><strong>Unified Word &amp; PDF Canvas:</strong> Seamlessly edit rich text pages, annotate existing PDFs, and reorder or merge multi-file bundles in one workspace.</li>
          <li><strong>All-Pages Condenser:</strong> Process 10 to 200+ page PDFs sequentially so every page yields traceable, cited key takeaways.</li>
          <li><strong>Multi-PDF Context Mode:</strong> Cross-check active proposals against corporate security or procurement policy PDFs before final sign-off.</li>
        </ul>
      `,
    },
    {
      id: uid(),
      type: 'doc',
      rotation: 0,
      width: 794,
      height: 1123,
      annotations: [],
      html: `
        <h2>2.1 Rollout Phases &amp; Adoption Targets</h2>
        <p>Our Q4 rollout follows a three-wave enterprise deployment schedule designed to validate reliability across heavy PDF workloads:</p>
        <ul>
          <li><strong>Wave 1 (Nov 1 – Nov 18):</strong> Internal legal &amp; finance pilot focusing on multi-PDF merging and executive briefing exports.</li>
          <li><strong>Wave 2 (Nov 19 – Dec 05):</strong> General availability of Page-by-Page Condenser with structured multi-page batching.</li>
          <li><strong>Wave 3 (Dec 06 – Dec 20):</strong> Full organization-wide rollout with glossary extraction and dual-PDF compliance checks.</li>
        </ul>
        <h2>2.2 Immediate Action Items</h2>
        <p>Action Item: Design team to finalize light/dark accessibility contrast checks by November 12. Action Item: Growth team to publish interactive onboarding templates for legal, academic, and product teams.</p>
      `,
    },
    {
      id: uid(),
      type: 'pdf',
      pdfLibId: appLibId,
      pdfBytes: appendixPdfBytes,
      pdfPageIndex: 0,
      renderedText: appMeta.textByPage[0],
      rotation: 0,
      width: 794,
      height: 1123,
      annotations: [
        { id: uid(), x: 400, y: 120, text: 'Review Note: Confirm Nov 15 audit slot with CISO.', color: '#1d4ed8' },
      ],
    },
    {
      id: uid(),
      type: 'pdf',
      pdfLibId: appLibId,
      pdfBytes: appendixPdfBytes,
      pdfPageIndex: 1,
      renderedText: appMeta.textByPage[1],
      rotation: 0,
      width: 794,
      height: 1123,
      annotations: [],
    },
  ];

  return {
    docTitle: 'Q4_AI_Product_Strategy_2026',
    pages,
    libraryFiles,
    referencePdfId: refLibId,
  };
}

export async function buildPdfBytesFromPages(pagesList: WorkspacePage[]): Promise<Uint8Array> {
  const outPdf = await PDFDocument.create();
  const fontBold = await outPdf.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await outPdf.embedFont(StandardFonts.Helvetica);

  for (let i = 0; i < pagesList.length; i++) {
    const p = pagesList[i];
    if (p.type === 'pdf' && p.pdfBytes && p.pdfPageIndex !== undefined) {
      const srcPdf = await PDFDocument.load(p.pdfBytes);
      const [copied] = await outPdf.copyPages(srcPdf, [p.pdfPageIndex]);
      if (p.rotation) {
        const currentRot = copied.getRotation().angle;
        copied.setRotation(degrees((currentRot + p.rotation) % 360));
      }
      const { width, height } = copied.getSize();
      const scaleX = width / 794;
      const scaleY = height / 1123;
      for (const ann of p.annotations || []) {
        const ax = Math.max(12, Math.min(width - 170, ann.x * scaleX));
        const ay = Math.max(24, height - ann.y * scaleY - 22);
        const safeText = (ann.text || '').replace(/[^\x20-\x7E]/g, ' ').slice(0, 62);
        copied.drawRectangle({
          x: ax - 4,
          y: ay - 6,
          width: 210,
          height: 26,
          color: rgb(0.97, 0.98, 1),
          borderColor: rgb(0.23, 0.51, 0.96),
          borderWidth: 1,
        });
        copied.drawText(safeText, {
          x: ax,
          y: ay + 3,
          size: 9.5,
          font: fontReg,
          color: rgb(0.08, 0.14, 0.32),
        });
      }
      outPdf.addPage(copied);
    } else {
      const isPortrait = (p.rotation % 180) === 0;
      const pageW = isPortrait ? 595 : 842;
      const pageH = isPortrait ? 842 : 595;
      const pdfPage = outPdf.addPage([pageW, pageH]);

      const tmp = document.createElement('div');
      tmp.innerHTML = p.html || '';
      const blocks = tmp.querySelectorAll('h1, h2, p, li');
      let y = pageH - 52;
      const maxLineW = pageW - 96;

      const drawWrapped = (
        text: string,
        size: number,
        font: typeof fontReg,
        color: ReturnType<typeof rgb>,
        indent = 0,
      ) => {
        const clean = (text || '').replace(/[^\x20-\x7E]/g, ' ');
        const words = clean.split(/\s+/).filter(Boolean);
        let line = '';
        for (const w of words) {
          const test = line ? `${line} ${w}` : w;
          if (font.widthOfTextAtSize(test, size) > maxLineW - indent) {
            if (y < 48) return;
            pdfPage.drawText(line, { x: 48 + indent, y, size, font, color });
            y -= size * 1.45;
            line = w;
          } else {
            line = test;
          }
        }
        if (line && y >= 48) {
          pdfPage.drawText(line, { x: 48 + indent, y, size, font, color });
          y -= size * 1.65;
        }
      };

      if (blocks.length === 0) {
        drawWrapped(stripHtml(p.html), 11, fontReg, rgb(0.12, 0.16, 0.23));
      } else {
        blocks.forEach((el) => {
          const tag = el.tagName;
          const txt = (el.textContent || '').trim();
          if (!txt) return;
          if (tag === 'H1') {
            drawWrapped(txt, 17, fontBold, rgb(0.06, 0.09, 0.16));
            y -= 4;
          } else if (tag === 'H2') {
            y -= 4;
            drawWrapped(txt, 13.5, fontBold, rgb(0.12, 0.23, 0.54));
          } else if (tag === 'LI') {
            drawWrapped(`- ${txt}`, 10.5, fontReg, rgb(0.15, 0.2, 0.28), 10);
          } else {
            drawWrapped(txt, 10.5, fontReg, rgb(0.15, 0.2, 0.28));
          }
        });
      }

      for (const ann of p.annotations || []) {
        const ax = Math.max(12, Math.min(pageW - 170, ann.x * (pageW / 794)));
        const ay = Math.max(36, pageH - ann.y * (pageH / 1123) - 22);
        const safeText = (ann.text || '').replace(/[^\x20-\x7E]/g, ' ').slice(0, 62);
        pdfPage.drawRectangle({
          x: ax - 4,
          y: ay - 6,
          width: 210,
          height: 26,
          color: rgb(0.97, 0.98, 1),
          borderColor: rgb(0.23, 0.51, 0.96),
          borderWidth: 1,
        });
        pdfPage.drawText(safeText, {
          x: ax,
          y: ay + 3,
          size: 9.5,
          font: fontReg,
          color: rgb(0.08, 0.14, 0.32),
        });
      }

      pdfPage.drawText(`Page ${i + 1}`, {
        x: pageW - 80,
        y: 24,
        size: 9,
        font: fontReg,
        color: rgb(0.5, 0.55, 0.62),
      });
    }
  }
  return await outPdf.save();
}

export async function buildSummaryPdfBytes(summary: SummaryResult): Promise<Uint8Array> {
  const outPdf = await PDFDocument.create();
  const fontBold = await outPdf.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await outPdf.embedFont(StandardFonts.Helvetica);

  let page = outPdf.addPage([595, 842]);
  let y = 785;

  page.drawRectangle({ x: 0, y: 800, width: 595, height: 42, color: rgb(0.145, 0.388, 0.92) });
  page.drawText(`Condensed Brief: ${summary.docName}`.replace(/[^\x20-\x7E]/g, ' ').slice(0, 72), {
    x: 42,
    y: 816,
    size: 11,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  const addPageIfNeeded = (minY = 60) => {
    if (y < minY) {
      page = outPdf.addPage([595, 842]);
      y = 785;
    }
  };

  const drawBlock = (text: string, size: number, font: typeof fontReg, color: ReturnType<typeof rgb>, indent = 0) => {
    const clean = (text || '').replace(/[^\x20-\x7E]/g, ' ');
    const words = clean.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(test, size) > 510 - indent) {
        addPageIfNeeded();
        page.drawText(line, { x: 42 + indent, y, size, font, color });
        y -= size * 1.45;
        line = w;
      } else {
        line = test;
      }
    }
    if (line) {
      addPageIfNeeded();
      page.drawText(line, { x: 42 + indent, y, size, font, color });
      y -= size * 1.65;
    }
  };

  drawBlock('TL;DR Cheatsheet Brief', 13, fontBold, rgb(0.12, 0.23, 0.54));
  drawBlock(summary.execSummary, 10.5, fontReg, rgb(0.15, 0.2, 0.28));
  if (summary.highlights && summary.highlights.length > 0) {
    drawBlock(`Key Facts: ${summary.highlights.join('  |  ')}`, 9.5, fontBold, rgb(0.2, 0.28, 0.42));
  }
  y -= 8;
  drawBlock(`Page-by-Page Cheatsheet (${summary.pageSummaries.length} Pages)`, 13, fontBold, rgb(0.12, 0.23, 0.54));
  y -= 4;

  for (const item of summary.pageSummaries) {
    addPageIfNeeded(90);
    drawBlock(`Page ${item.page}: ${item.topic}`, 11, fontBold, rgb(0.09, 0.13, 0.2));
    for (const pt of item.points) {
      drawBlock(`- ${pt}`, 10, fontReg, rgb(0.2, 0.25, 0.33), 10);
    }
    y -= 4;
  }

  return await outPdf.save();
}

export async function mergePdfQueueBytes(
  queue: MergeQueueItem[],
  activePages: WorkspacePage[],
): Promise<Uint8Array> {
  const merged = await PDFDocument.create();
  for (const item of queue) {
    if (item.type === 'active') {
      const activeBytes = await buildPdfBytesFromPages(activePages);
      const src = await PDFDocument.load(activeBytes);
      const copied = await merged.copyPages(src, src.getPageIndices());
      copied.forEach((p) => merged.addPage(p));
    } else if (item.bytes) {
      const src = await PDFDocument.load(item.bytes);
      const copied = await merged.copyPages(src, src.getPageIndices());
      copied.forEach((p) => merged.addPage(p));
    }
  }
  return await merged.save();
}

export function triggerPdfDownload(bytes: Uint8Array, filename: string): void {
  const safeBytes = new Uint8Array(bytes);
  const blob = new Blob([safeBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
