import type { GlossaryItem, PageSummaryItem, RewriteMode } from '../types/docupulse.ts';
import { uid } from './pdfEngine.ts';

export async function checkServerAiStatus(): Promise<{ available: boolean; model: string }> {
  try {
    const res = await fetch('/api/ai/status', { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { available: false, model: 'local-nlp' };
    return await res.json();
  } catch {
    return { available: false, model: 'local-nlp' };
  }
}

function toCheatsheetNote(sentence: string): string {
  const clean = sentence
    .replace(/\s+/g, ' ')
    .replace(/^(?:Additionally|Furthermore|Moreover|In addition|Notice|However|Meanwhile),?\s+/i, '')
    .trim();

  const colonIdx = clean.indexOf(':');
  if (colonIdx > 2 && colonIdx < 36) {
    const lead = clean.slice(0, colonIdx).trim();
    const body = clean.slice(colonIdx + 1).trim();
    const words = body.split(/\s+/);
    const shortBody = words.slice(0, 22).join(' ');
    return `${lead}: ${shortBody}${words.length > 22 ? '...' : ''}`;
  }

  const words = clean.split(/\s+/);
  if (words.length <= 24) return clean.replace(/[.]+$/, '');
  return `${words.slice(0, 22).join(' ')}...`;
}

function inferPageTopic(text: string, pageNum: number): string {
  const clean = (text || '').trim();
  if (!clean || clean.startsWith('(Scanned or graphic')) return `Page ${pageNum} Notes`;
  const headingMatch = clean.match(/^(?:\d+(?:\.\d+)?\.?\s+)?([A-Z][A-Za-z0-9 &/-]{3,42})/);
  if (headingMatch) {
    const words = headingMatch[1].trim().split(/\s+/).slice(0, 5);
    return words.join(' ');
  }
  return `Page ${pageNum} Key Notes`;
}

export function localExtractKeySentences(text: string, maxBullets = 5): string[] {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return ['No extractable text on this page.'];
  const sentences = clean.split(/(?<=[.!?])\s+/).filter((s) => s.length > 16);
  if (sentences.length <= maxBullets) {
    return (sentences.length ? sentences : [clean]).map(toCheatsheetNote);
  }

  const stop = new Set([
    'the', 'and', 'for', 'that', 'with', 'this', 'from', 'are', 'was',
    'were', 'will', 'have', 'been', 'into', 'across', 'must', 'your',
  ]);
  const freq: Record<string, number> = {};
  clean
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .forEach((w) => {
      if (w.length > 3 && !stop.has(w)) freq[w] = (freq[w] || 0) + 1;
    });

  const scored = sentences.map((s, idx) => {
    const words = s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .split(/\s+/);
    let score = words.reduce((acc, w) => acc + (freq[w] || 0), 0) / Math.max(4, words.length);
    if (/\d+%|\$\d+|action item|milestone|deadline|key|target|must|require|budget|kpi|formula|rule|definition/i.test(s)) {
      score += 3.8;
    }
    if (idx === 0) score += 1.2;
    return { s, idx, score };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxBullets)
    .sort((a, b) => a.idx - b.idx)
    .map((x) => toCheatsheetNote(x.s));
}

function localExtractHighlights(pages: Array<{ page: number; text: string }>): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const combined = pages.map((p) => p.text).join(' ');
  const matches = combined.match(
    /(?:\$\d[\d,]*(?:\.\d+)?|\d+(?:\.\d+)?%|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}|Q[1-4]\s+\d{4}|SOC2|TLS\s*1\.3)/gi,
  );
  if (matches) {
    for (const m of matches) {
      const norm = m.trim();
      if (!seen.has(norm.toLowerCase())) {
        seen.add(norm.toLowerCase());
        found.push(norm);
      }
      if (found.length >= 8) break;
    }
  }
  return found;
}

export interface PagePayload {
  page: number;
  text: string;
  imageBase64?: string | null;
}

export async function summarizePagesBatch(
  pages: PagePayload[],
): Promise<{ summaries: PageSummaryItem[]; provider: 'gemini' | 'local' }> {
  try {
    const res = await fetch('/api/ai/summarize-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pages }),
      signal: AbortSignal.timeout(25000),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.summaries) && data.summaries.length > 0) {
        const normalized: PageSummaryItem[] = data.summaries.map(
          (item: { page?: number; topic?: string; points?: string[] }, idx: number) => ({
            page: Number(item.page) || pages[idx]?.page || idx + 1,
            topic: String(item.topic || `Page ${pages[idx]?.page || idx + 1}`).trim(),
            points:
              Array.isArray(item.points) && item.points.length > 0
                ? item.points.map((pt) => String(pt).trim()).filter(Boolean)
                : localExtractKeySentences(pages[idx]?.text || '', 5),
          }),
        );
        return { summaries: normalized, provider: 'gemini' };
      }
    }
  } catch {
    // Fast client-side cheatsheet fallback
  }

  return {
    summaries: pages.map((p) => ({
      page: p.page,
      topic: inferPageTopic(p.text, p.page),
      points: localExtractKeySentences(p.text, 5),
    })),
    provider: 'local',
  };
}

export async function generateExecutiveSummary(
  docName: string,
  pageSummaries: PageSummaryItem[],
  rawPages: PagePayload[] = [],
): Promise<{ text: string; highlights: string[]; provider: 'gemini' | 'local' }> {
  const combinedBullets = pageSummaries
    .map((p) => `[Page ${p.page} - ${p.topic}] ${p.points.join(' | ')}`)
    .join('\n');

  try {
    const res = await fetch('/api/ai/executive-summary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docName, combinedBullets }),
      signal: AbortSignal.timeout(20000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.text) {
        return {
          text: data.text,
          highlights: Array.isArray(data.highlights)
            ? data.highlights
            : localExtractHighlights(rawPages),
          provider: 'gemini',
        };
      }
    }
  } catch {
    // Local synthesis fallback
  }

  const topPoints = pageSummaries.flatMap((p) => (p.points[0] ? [p.points[0]] : []));
  return {
    text: `${pageSummaries.length}-page cheatsheet for "${docName}": ${topPoints.slice(0, 3).join(' · ')}`,
    highlights: localExtractHighlights(rawPages),
    provider: 'local',
  };
}

export async function rewriteText(
  text: string,
  mode: RewriteMode,
): Promise<{ text: string; provider: 'gemini' | 'local' }> {
  try {
    const res = await fetch('/api/ai/rewrite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, mode }),
      signal: AbortSignal.timeout(20000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.text) return { text: data.text, provider: 'gemini' };
    }
  } catch {
    // Local rewrite fallback
  }

  const sents = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  let out = text;
  if (mode === 'summarize') {
    out = localExtractKeySentences(text, 4)
      .map((s) => `• ${s}`)
      .join('\n');
  } else if (mode === 'bullets') {
    out = sents.map((s) => `• ${s.trim()}`).join('\n');
  } else if (mode === 'simplify') {
    out = sents
      .map((s) =>
        s
          .replace(/\butilize\b/gi, 'use')
          .replace(/\bfacilitate\b/gi, 'help')
          .replace(/\bprior to\b/gi, 'before')
          .replace(/\bsubsequently\b/gi, 'then'),
      )
      .join(' ');
  } else if (mode === 'executive') {
    out = `Executive Brief: ${sents.join(' ')} Aligned with strategic delivery milestones and measurable outcomes.`;
  } else if (mode === 'expand') {
    out = `${text.trim()}\n\nAdditionally, stakeholders should align on ownership, timeline checkpoints, and measurable KPIs to ensure consistent execution across all phases.`;
  } else {
    const trimmed = text.trim().replace(/\s+/g, ' ');
    out = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
    if (!/[.!?]$/.test(out)) out += '.';
  }
  return { text: out, provider: 'local' };
}

export async function askSinglePdfQuestion(params: {
  docTitle: string;
  pages: PagePayload[];
  question: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
}): Promise<{ text: string; provider: 'gemini' | 'local' }> {
  try {
    const res = await fetch('/api/ai/ask-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        docTitle: params.docTitle,
        pages: params.pages,
        question: params.question,
        history: params.history || [],
      }),
      signal: AbortSignal.timeout(25000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.text) return { text: data.text, provider: 'gemini' };
    }
  } catch {
    // Fall through to local single-PDF Q&A matcher
  }

  const qLower = params.question.toLowerCase();
  const keywords = qLower
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter((w) => w.length > 2);

  const sentenceHits: Array<{ score: number; page: number; sentence: string }> = [];
  params.pages.forEach(({ page, text }) => {
    const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 15);
    sentences.forEach((s) => {
      const sLower = s.toLowerCase();
      let score = keywords.reduce((acc, k) => acc + (sLower.includes(k) ? 2 : 0), 0);
      if (/summary|takeaway|overview|main|about|kya|batao|samjhao/.test(qLower) && sentenceHits.length < 6) {
        score += 1;
      }
      if (/date|deadline|when|timeline|budget|cost|number|kpi|kitna|kab/.test(qLower) && /\d|%|\$|nov|dec|jan/i.test(s)) {
        score += 2.5;
      }
      if (/action|todo|must|require|deliverable|important/.test(qLower) && /action|must|require|deliverable|target|important/i.test(s)) {
        score += 2.5;
      }
      if (score > 0) {
        sentenceHits.push({ score, page, sentence: s.trim() });
      }
    });
  });

  if (sentenceHits.length === 0) {
    const fallbackLines = params.pages
      .slice(0, 4)
      .map((p) => `• [p.${p.page}] ${localExtractKeySentences(p.text, 2).join(' ')}`);
    return {
      text: `Key highlights from "${params.docTitle}" related to your query:\n\n${fallbackLines.join('\n')}`,
      provider: 'local',
    };
  }

  const top = sentenceHits.sort((a, b) => b.score - a.score).slice(0, 5);
  return {
    text: top.map((h) => `• [p.${h.page}] ${h.sentence}`).join('\n'),
    provider: 'local',
  };
}

export async function extractGlossaryItems(
  pagesText: string[],
): Promise<{ items: GlossaryItem[]; provider: 'gemini' | 'local' }> {
  const pagesContext = pagesText.map((t, i) => `Page ${i + 1}: ${t}`).join('\n\n');

  try {
    const res = await fetch('/api/ai/glossary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pagesContext }),
      signal: AbortSignal.timeout(20000),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.items) && data.items.length > 0) {
        return {
          items: data.items.map((item: Omit<GlossaryItem, 'id'>) => ({
            id: uid(),
            type: item.type === 'date' || item.type === 'action' ? item.type : 'term',
            label: String(item.label || ''),
            detail: String(item.detail || ''),
            page: Math.max(1, Number(item.page) || 1),
          })),
          provider: 'gemini',
        };
      }
    }
  } catch {
    // Local extractor fallback
  }

  const results: GlossaryItem[] = [];
  const seen = new Set<string>();

  pagesText.forEach((text, idx) => {
    const pageNum = idx + 1;
    const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);

    sentences.forEach((s) => {
      const dateOrMetric = s.match(
        /(\$\d[\d,]*(?:\.\d+)?|\d+(?:\.\d+)?%|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?|Q[1-4]\s+\d{4}|\d+\s+(?:days|hours|minutes|MB))/i,
      );
      if (dateOrMetric && !seen.has(`date:${dateOrMetric[0]}`)) {
        seen.add(`date:${dateOrMetric[0]}`);
        results.push({
          id: uid(),
          type: 'date',
          label: dateOrMetric[0],
          detail: toCheatsheetNote(s),
          page: pageNum,
        });
      }

      if (/action item:|must\s+|require[sd]?\s+|to finalize|to publish|submit\s+/i.test(s)) {
        const key = s.slice(0, 48);
        if (!seen.has(`action:${key}`)) {
          seen.add(`action:${key}`);
          results.push({
            id: uid(),
            type: 'action',
            label: s.replace(/^Action Item:\s*/i, '').slice(0, 56) + (s.length > 56 ? '...' : ''),
            detail: toCheatsheetNote(s),
            page: pageNum,
          });
        }
      }

      const termMatch = s.match(/\b([A-Z]{2,}[A-Z0-9-]*|[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/);
      if (
        termMatch &&
        !/^(Action Item|Page|Prepared|Status|Target|Wave|Section|Notice|Maximum|Security Exception|Executive)$/i.test(
          termMatch[1],
        ) &&
        !seen.has(`term:${termMatch[1]}`)
      ) {
        seen.add(`term:${termMatch[1]}`);
        results.push({
          id: uid(),
          type: 'term',
          label: termMatch[1],
          detail: toCheatsheetNote(s),
          page: pageNum,
        });
      }
    });
  });

  return { items: results.slice(0, 18), provider: 'local' };
}
