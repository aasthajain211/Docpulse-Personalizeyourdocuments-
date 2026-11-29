import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MODEL = 'gemini-3.1-flash-lite';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
      timeout: 30000,
    },
  });
}

function formatApiError(err: unknown): { status: number; message: string; code: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED')) {
    return { status: 403, message: 'Gemini API permission denied. Check your API key in Settings > Secrets.', code: 'PERMISSION_DENIED' };
  }
  if (msg.includes('400') || msg.includes('API_KEY_INVALID')) {
    return { status: 400, message: 'Invalid Gemini API key. Verify GEMINI_API_KEY in Settings > Secrets.', code: 'API_KEY_INVALID' };
  }
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    return { status: 429, message: 'Gemini API quota exceeded. Please try again shortly.', code: 'RESOURCE_EXHAUSTED' };
  }
  return { status: 502, message: `Gemini API request failed: ${msg}`, code: 'UPSTREAM_ERROR' };
}

interface IncomingPage {
  page: number;
  text: string;
  imageBase64?: string | null;
}

type ContentPart = { text: string } | { inlineData: { mimeType: string; data: string } };

function buildMultimodalPageParts(pages: IncomingPage[], charLimitPerPage = 6000): ContentPart[] {
  const parts: ContentPart[] = [];
  for (const p of pages) {
    const pageNum = Number(p.page) || 1;
    const text = String(p.text || '').trim().slice(0, charLimitPerPage);
    parts.push({ text: `\n--- PAGE ${pageNum} ---\n${text}` });
    if (p.imageBase64 && typeof p.imageBase64 === 'string' && p.imageBase64.length > 100) {
      parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: p.imageBase64,
        },
      });
    }
  }
  return parts;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/ai/status', (_req: Request, res: Response) => {
    const client = getGeminiClient();
    res.json({
      available: Boolean(client),
      model: MODEL,
    });
  });

  app.post('/api/ai/summarize-batch', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in server environment.',
        code: 'NO_API_KEY',
      });
      return;
    }

    const pages = req.body?.pages as IncomingPage[] | undefined;
    if (!Array.isArray(pages) || pages.length === 0) {
      res.status(400).json({ error: 'pages array is required', code: 'BAD_REQUEST' });
      return;
    }

    const pageParts = buildMultimodalPageParts(pages, 6000);
    const parts: ContentPart[] = [
      {
        text:
          'Generate a thorough, high-signal CHEATSHEET for EVERY page provided below (including any scanned page images). Do NOT skip any page or omit important facts.\n' +
          'For each page, extract:\n' +
          '- topic: clear 3–6 word section/page title.\n' +
          '- points: 4 to 7 crisp cheatsheet notes covering ALL important concepts, definitions, formulas, rules, metrics, dates, examples, and action items on that page.\n' +
          'Format each point as "Concept/Key: concise complete takeaway" (10–22 words, packed with actual substance, no vague filler).',
      },
      ...pageParts,
    ];

    try {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: { parts },
        config: {
          systemInstruction:
            'You are an expert study & executive cheatsheet creator. Capture every important fact, formula, definition, rule, metric, and deadline clearly and concisely without leaving out critical details.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                page: { type: Type.INTEGER, description: '1-based page number' },
                topic: { type: Type.STRING, description: 'Clear 3-6 word page topic title' },
                points: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: '4 to 7 information-rich cheatsheet points in "Key: crisp takeaway" format',
                },
              },
              required: ['page', 'topic', 'points'],
            },
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '[]').trim());
      res.json({ summaries: parsed, model: MODEL });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  app.post('/api/ai/executive-summary', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in server environment.',
        code: 'NO_API_KEY',
      });
      return;
    }

    const { docName, combinedBullets } = req.body ?? {};
    if (!combinedBullets || typeof combinedBullets !== 'string') {
      res.status(400).json({ error: 'combinedBullets is required', code: 'BAD_REQUEST' });
      return;
    }

    try {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: `Document: "${String(docName || 'Untitled')}"\n\nPage cheatsheet notes:\n${combinedBullets.slice(0, 18000)}`,
        config: {
          systemInstruction:
            'Synthesize a high-value cheatsheet master summary: a clear 2–3 sentence TL;DR covering the core thesis and outcomes, plus 5 to 8 must-know highlights (critical formulas, definitions, deadlines, budgets, KPIs, or rules).',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              tldr: { type: Type.STRING, description: 'Clear 2-3 sentence master overview' },
              highlights: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: '5 to 8 critical facts, formulas, dates, numbers, or rules',
              },
            },
            required: ['tldr', 'highlights'],
          },
        },
      });
      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json({
        text: String(parsed.tldr || '').trim(),
        highlights: Array.isArray(parsed.highlights) ? parsed.highlights : [],
        model: MODEL,
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  app.post('/api/ai/ask-pdf', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in server environment.',
        code: 'NO_API_KEY',
      });
      return;
    }

    const { docTitle, pages, question, history } = req.body ?? {};
    if (!question || typeof question !== 'string') {
      res.status(400).json({ error: 'question is required', code: 'BAD_REQUEST' });
      return;
    }

    const pageList = Array.isArray(pages) ? (pages as IncomingPage[]) : [];
    if (pageList.length === 0) {
      res.status(400).json({ error: 'pages array is required', code: 'BAD_REQUEST' });
      return;
    }

    const keywords = question
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .split(/\s+/)
      .filter((w) => w.length > 2);

    const formattedPages: IncomingPage[] = pageList.map((p) => ({
      page: Number(p.page) || 1,
      text: String(p.text || '').trim(),
      imageBase64: p.imageBase64 || null,
    }));

    const fullCharCount = formattedPages.reduce((acc, p) => acc + p.text.length, 0);
    let selectedPages: IncomingPage[];

    if (fullCharCount <= 42000 && formattedPages.length <= 20) {
      selectedPages = formattedPages;
    } else {
      const scored = formattedPages.map((p) => {
        const lower = p.text.toLowerCase();
        const hits = keywords.reduce((acc, k) => acc + (lower.includes(k) ? 1 : 0), 0);
        return { ...p, hits };
      });
      const ordered = [
        formattedPages[0],
        ...scored
          .filter((p) => p.page !== formattedPages[0].page)
          .sort((a, b) => b.hits - a.hits),
      ];
      selectedPages = [];
      let totalChars = 0;
      let imgCount = 0;
      for (const p of ordered) {
        const chunkLen = Math.min(p.text.length, 4500);
        if (totalChars + chunkLen > 42000) break;
        selectedPages.push({
          page: p.page,
          text: p.text.slice(0, 4500),
          imageBase64: imgCount < 8 ? p.imageBase64 : null,
        });
        if (p.imageBase64 && imgCount < 8) imgCount += 1;
        totalChars += chunkLen;
      }
      selectedPages.sort((a, b) => a.page - b.page);
    }

    const recentHistory = Array.isArray(history)
      ? (history as Array<{ role: string; text: string }>)
          .slice(-6)
          .map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${String(h.text).slice(0, 800)}`)
          .join('\n')
      : '';

    const parts: ContentPart[] = [
      {
        text: `DOCUMENT: "${String(docTitle || 'Untitled Document')}" (${formattedPages.length} total pages)`,
      },
      ...buildMultimodalPageParts(selectedPages, 4500),
      ...(recentHistory ? [{ text: `\nRECENT CONVERSATION:\n${recentHistory}` }] : []),
      { text: `\nUSER QUESTION: ${question}` },
    ];

    try {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: { parts },
        config: {
          systemInstruction:
            'You are an intelligent, helpful PDF assistant. Answer ANY kind of question about the provided document—including factual lookups, conceptual explanations, step-by-step breakdowns, practice/exam questions, summaries of specific sections, or translations—grounded in the document pages (text and images). Cite page numbers like [p.1] wherever facts come from the document. Respond in the same language or style the user asks in (e.g., English, Hindi, or Hinglish). If a specific detail is missing from the PDF, clearly state what is missing while still sharing relevant context found in the document.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      res.json({ text: (response.text ?? '').trim(), model: MODEL });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  app.post('/api/ai/rewrite', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in server environment.',
        code: 'NO_API_KEY',
      });
      return;
    }

    const { text, mode } = req.body ?? {};
    if (!text || typeof text !== 'string') {
      res.status(400).json({ error: 'text is required', code: 'BAD_REQUEST' });
      return;
    }

    const modeInstructions: Record<string, string> = {
      simplify: 'Rewrite the text in clear, direct plain English while preserving every factual detail. Output only the rewritten text.',
      summarize: 'Condense the text into crisp cheatsheet notes capturing all important points. Output only the condensed notes.',
      expand: 'Expand and enrich the text with clear professional detail and smooth transitions. Output only the expanded text.',
      grammar: 'Fix all grammar, spelling, punctuation, and clarity issues without altering the meaning or tone. Output only the corrected text.',
      executive: 'Rewrite the text in a crisp, authoritative C-suite executive tone. Output only the rewritten text.',
      bullets: 'Convert the text into concise, action-oriented bullet points starting with "• ". Output only the bullet list.',
    };

    const instruction = modeInstructions[String(mode)] || modeInstructions.grammar;

    try {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: text.slice(0, 10000),
        config: {
          systemInstruction: instruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      res.json({ text: (response.text ?? '').trim(), model: MODEL });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  app.post('/api/ai/glossary', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in server environment.',
        code: 'NO_API_KEY',
      });
      return;
    }

    const { pagesContext } = req.body ?? {};
    if (!pagesContext || typeof pagesContext !== 'string') {
      res.status(400).json({ error: 'pagesContext is required', code: 'BAD_REQUEST' });
      return;
    }

    try {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: `Extract key terms, dates/metrics, and action items from this document:\n\n${pagesContext.slice(0, 18000)}`,
        config: {
          systemInstruction:
            'Extract 10 to 18 high-value highlights across three categories: "term" (key concepts/standards), "date" (dates, deadlines, budgets, KPIs), and "action" (concrete action items/deliverables). Include the 1-based page number.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING, description: 'One of: term, date, action' },
                label: { type: Type.STRING, description: 'Short term, metric, date, or action title' },
                detail: { type: Type.STRING, description: 'Concise 1-sentence context or definition' },
                page: { type: Type.INTEGER, description: '1-based page number where found' },
              },
              required: ['type', 'label', 'detail', 'page'],
            },
          },
        },
      });
      const items = JSON.parse((response.text ?? '[]').trim());
      res.json({ items, model: MODEL });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DocuPulse AI running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
