import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';

const LANG_NAMES = {
  mr: 'Marathi',
  hi: 'Hindi',
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  ja: 'Japanese',
  ru: 'Russian',
  ta: 'Tamil',
  te: 'Telugu',
  bn: 'Bengali',
  gu: 'Gujarati',
};

const MAX_BATCH_ITEMS = 30;
const MAX_TOTAL_CHARS = 12000;
const MAX_SINGLE_CHARS = 2000;
const MAX_ARTICLE_PARAGRAPHS = 12;
const MAX_BODY_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 25000;
const PER_PROVIDER_MAX_MS = 15000;

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const RATE_LIMIT_MAX_REQUESTS = 20;
const MAX_RATE_LIMIT_ENTRIES = 2000;

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const CACHE_MAX_ENTRIES = 1500;

const rateLimitStore = new Map();
const translationCache = new Map();

function setResponseHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
}

function sendJson(res, statusCode, payload) {
  setResponseHeaders(res);
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

function normalizeText(str) {
  return String(str || '').replace(/\s+/g, ' ').trim();
}

function hashText(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex').slice(0, 24);
}

function getClientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function checkRateLimit(ip) {
  const now = Date.now();
  if (rateLimitStore.size >= MAX_RATE_LIMIT_ENTRIES) {
    for (const [k, entry] of rateLimitStore.entries()) {
      if (now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
        rateLimitStore.delete(k);
      }
    }
    if (rateLimitStore.size >= MAX_RATE_LIMIT_ENTRIES) {
      const oldest = rateLimitStore.keys().next().value;
      if (oldest !== undefined) rateLimitStore.delete(oldest);
    }
  }

  const entry = rateLimitStore.get(ip);
  if (!entry || now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
    rateLimitStore.set(ip, { count: 1, windowStart: now });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= RATE_LIMIT_MAX_REQUESTS) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.windowStart + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  entry.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

function getCached(key, now) {
  const hit = translationCache.get(key);
  if (!hit) return null;
  if (now - hit.fetchedAt >= CACHE_TTL_MS) {
    translationCache.delete(key);
    return null;
  }
  return hit.data;
}

function setCached(key, data, now) {
  if (translationCache.has(key)) {
    translationCache.delete(key);
  }
  if (translationCache.size >= CACHE_MAX_ENTRIES) {
    for (const [k, entry] of translationCache.entries()) {
      if (now - entry.fetchedAt >= CACHE_TTL_MS) {
        translationCache.delete(k);
      }
    }
    while (translationCache.size >= CACHE_MAX_ENTRIES) {
      const oldest = translationCache.keys().next().value;
      if (oldest === undefined) break;
      translationCache.delete(oldest);
    }
  }
  translationCache.set(key, { fetchedAt: now, data });
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body, 'utf8') > MAX_BODY_BYTES) return null;
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > MAX_BODY_BYTES) return null;
    try {
      return JSON.parse(req.body.toString('utf8'));
    } catch {
      return null;
    }
  }

  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const done = (val) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        done(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return done({});
      try {
        done(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        done(null);
      }
    });
    req.on('error', () => done(null));
  });
}

function getEnvKey(...names) {
  for (const name of names) {
    const val = process.env[name];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

function getConfiguredProviders() {
  const providers = [];
  const geminiKey = getEnvKey('GEMINI_API_KEY', 'GEMINI_API_KEY_1');
  if (geminiKey) providers.push({ type: 'gemini', apiKey: geminiKey });

  const groqKey = getEnvKey('GROQ_API_KEY');
  if (groqKey) {
    providers.push({
      type: 'openai_compat',
      apiKey: groqKey,
      url: 'https://api.groq.com/openai/v1/chat/completions',
      model: 'llama-3.3-70b-versatile',
    });
  }

  const openRouterKey = getEnvKey('OPENROUTER_API_KEY');
  if (openRouterKey) {
    providers.push({
      type: 'openai_compat',
      apiKey: openRouterKey,
      url: 'https://openrouter.ai/api/v1/chat/completions',
      model: 'meta-llama/llama-3.3-70b-instruct:free',
    });
  }

  const mistralKey = getEnvKey('MISTRAL_API_KEY');
  if (mistralKey) {
    providers.push({
      type: 'openai_compat',
      apiKey: mistralKey,
      url: 'https://api.mistral.ai/v1/chat/completions',
      model: 'mistral-small-latest',
    });
  }

  const githubKey = getEnvKey('GITHUB_MODELS_API_KEY', 'GITHUB_API_KEY');
  if (githubKey) {
    providers.push({
      type: 'openai_compat',
      apiKey: githubKey,
      url: 'https://models.inference.ai.azure.com/chat/completions',
      model: 'gpt-4o-mini',
    });
  }

  const grokKey = getEnvKey('XAI_API_KEY', 'GROK_API_KEY');
  if (grokKey) {
    providers.push({
      type: 'openai_compat',
      apiKey: grokKey,
      url: 'https://api.x.ai/v1/chat/completions',
      model: 'grok-2-latest',
    });
  }

  return providers;
}

function getLangStyleRule(targetLang, langName) {
  if (targetLang === 'mr') {
    return 'Use natural, simple, clear Marathi news phrasing in Devanagari script. Marathi must be Marathi, NOT Hindi — do NOT mix Hindi words or grammar into Marathi.';
  }
  if (targetLang === 'hi') {
    return 'Use natural, simple, clear Hindi news phrasing in Devanagari script. Keep wording direct and easy to read.';
  }
  return `Translate naturally into clear, idiomatic ${langName} news phrasing using the standard script for ${langName}.`;
}

function extractJsonPayload(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const arrMatch = cleaned.match(/\[[\s\S]*\]/);
    if (arrMatch) {
      try { return JSON.parse(arrMatch[0]); } catch {}
    }
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    if (objMatch) {
      try { return JSON.parse(objMatch[0]); } catch {}
    }
  }
  return null;
}

function withTimeout(promise, ms) {
  let timer;
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function callGemini(apiKey, systemInstruction, prompt, timeoutMs) {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  const interaction = await withTimeout(
    ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      system_instruction: systemInstruction,
      generation_config: { thinking_level: 'low' },
      response_format: { type: 'text', mime_type: 'application/json' },
      store: false,
    }),
    timeoutMs
  );
  return typeof interaction?.output_text === 'string' ? interaction.output_text.trim() : '';
}

async function callOpenAiCompat(provider, systemInstruction, prompt, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(provider.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: provider.model,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!response.ok) return '';
    const data = await response.json().catch(() => null);
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content.trim() : '';
  } finally {
    clearTimeout(timer);
  }
}

async function runTranslationChain(providers, systemInstruction, prompt, deadlineMs) {
  for (const provider of providers) {
    const remaining = deadlineMs - Date.now();
    if (remaining < 1500) break;
    const timeoutMs = Math.min(remaining, PER_PROVIDER_MAX_MS);
    try {
      const text = provider.type === 'gemini'
        ? await callGemini(provider.apiKey, systemInstruction, prompt, timeoutMs)
        : await callOpenAiCompat(provider, systemInstruction, prompt, timeoutMs);
      if (text) return text;
    } catch {
      // Try next configured provider without leaking provider details
    }
  }
  return '';
}

export default async function handler(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, {
      success: false,
      unavailable: true,
      error: 'Method not allowed.',
    });
    return;
  }

  try {
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object') {
      sendJson(res, 400, {
        success: false,
        unavailable: true,
        error: 'Invalid request body.',
      });
      return;
    }

    const rawLang = typeof body.targetLang === 'string' ? body.targetLang.trim().toLowerCase() : '';
    if (!rawLang || !Object.prototype.hasOwnProperty.call(LANG_NAMES, rawLang)) {
      sendJson(res, 400, {
        success: false,
        unavailable: true,
        error: 'Unsupported language code.',
      });
      return;
    }

    if (rawLang === 'en') {
      sendJson(res, 200, {
        success: true,
        unavailable: false,
        cached: true,
      });
      return;
    }

    const clientIp = getClientIp(req);
    const limit = checkRateLimit(clientIp);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      sendJson(res, 429, {
        success: false,
        unavailable: true,
        error: 'Too many translation requests. Please try again later.',
      });
      return;
    }

    const targetLang = rawLang;
    const langName = LANG_NAMES[targetLang];
    const styleRule = getLangStyleRule(targetLang, langName);
    const systemInstruction = `You are a precise professional news translator. Translate only into ${langName}. ${styleRule} Preserve proper nouns, person names, places, organizations, publisher/source names, numbers, dates, scores, times, quotes, URLs, handles, and DWU24 accurately. Do not add or invent facts. Output strictly valid JSON only with no markdown fences or explanations.`;
    const mode = body.mode === 'article' ? 'article' : 'batch';
    const now = Date.now();
    const deadlineMs = now + REQUEST_TIMEOUT_MS;
    const providers = getConfiguredProviders();

    if (mode === 'article') {
      if (typeof body.title !== 'string' || !body.title.trim()) {
        sendJson(res, 400, {
          success: false,
          unavailable: true,
          error: 'Valid article title is required.',
        });
        return;
      }

      const title = normalizeText(body.title);
      const subHeadline = typeof body.subHeadline === 'string' ? normalizeText(body.subHeadline) : '';
      const rawParagraphs = Array.isArray(body.paragraphs) ? body.paragraphs : [];
      const paragraphs = [];
      for (const p of rawParagraphs.slice(0, MAX_ARTICLE_PARAGRAPHS)) {
        if (typeof p !== 'string') continue;
        const np = normalizeText(p);
        if (!np) continue;
        if (np.length > MAX_SINGLE_CHARS) {
          sendJson(res, 400, {
            success: false,
            unavailable: true,
            error: 'Single text exceeds maximum allowed length.',
          });
          return;
        }
        paragraphs.push(np);
      }

      const totalArticleChars =
        title.length +
        subHeadline.length +
        paragraphs.reduce((acc, p) => acc + p.length, 0);

      if (title.length > MAX_SINGLE_CHARS || subHeadline.length > MAX_SINGLE_CHARS || totalArticleChars > MAX_TOTAL_CHARS) {
        sendJson(res, 400, {
          success: false,
          unavailable: true,
          error: 'Translation input exceeds maximum allowed length.',
        });
        return;
      }

      const highlights = body.highlights && typeof body.highlights === 'object' ? body.highlights : {};
      const timeline = Array.isArray(body.timeline) ? body.timeline.slice(0, 6) : [];
      const cacheKey = `${targetLang}:art:${hashText(title + '|' + (paragraphs[0] || '').slice(0, 120) + '|' + paragraphs.length)}`;
      const cached = getCached(cacheKey, now);
      if (cached) {
        sendJson(res, 200, {
          success: true,
          cached: true,
          unavailable: false,
          article: cached,
        });
        return;
      }

      if (providers.length === 0) {
        sendJson(res, 503, {
          success: false,
          unavailable: true,
          error: 'Translation service is temporarily unavailable.',
        });
        return;
      }

      const payload = {
        title,
        subHeadline,
        paragraphs,
        what: normalizeText(highlights.what || '').slice(0, 1000),
        impact: normalizeText(highlights.impact || '').slice(0, 1000),
        next: normalizeText(highlights.next || '').slice(0, 1000),
        timeline: timeline.map((t) => ({
          date: normalizeText(t?.date || '').slice(0, 80),
          event: normalizeText(t?.event || '').slice(0, 400),
        })),
      };

      const prompt = `Translate this verified news article accurately into ${langName}.
RULES:
1. ${styleRule}
2. Preserve numbers, dates, scores, times, quotes, URLs, handles, DWU24, publisher/source names, proper nouns, person names, countries, places, and organizations.
3. Preserve exact array lengths for "paragraphs" and "timeline".
4. Do NOT add or invent facts. Keep empty strings as "".
5. Return ONLY valid JSON with keys: "title", "subHeadline", "paragraphs", "what", "impact", "next", "timeline". No markdown or commentary.

${JSON.stringify(payload)}`;

      const rawOutput = await runTranslationChain(providers, systemInstruction, prompt, deadlineMs);
      if (rawOutput) {
        const parsed = extractJsonPayload(rawOutput);
        if (parsed && typeof parsed === 'object' && typeof parsed.title === 'string' && parsed.title.trim()) {
          const translatedArticle = {
            title: parsed.title.trim(),
            subHeadline:
              typeof parsed.subHeadline === 'string' && parsed.subHeadline.trim()
                ? parsed.subHeadline.trim()
                : parsed.title.trim(),
            paragraphs:
              Array.isArray(parsed.paragraphs) && parsed.paragraphs.length > 0
                ? parsed.paragraphs
                    .map((p, idx) => String(p || paragraphs[idx] || '').trim())
                    .filter(Boolean)
                : paragraphs,
            what: typeof parsed.what === 'string' && parsed.what.trim() ? parsed.what.trim() : payload.what,
            impact: typeof parsed.impact === 'string' && parsed.impact.trim() ? parsed.impact.trim() : payload.impact,
            next: typeof parsed.next === 'string' && parsed.next.trim() ? parsed.next.trim() : payload.next,
            timeline: Array.isArray(parsed.timeline)
              ? parsed.timeline.map((t, idx) => ({
                  date: String(t?.date || payload.timeline[idx]?.date || ''),
                  event: String(t?.event || payload.timeline[idx]?.event || ''),
                }))
              : payload.timeline,
          };
          setCached(cacheKey, translatedArticle, now);
          sendJson(res, 200, {
            success: true,
            cached: false,
            unavailable: false,
            article: translatedArticle,
          });
          return;
        }
      }

      sendJson(res, 200, {
        success: false,
        unavailable: true,
      });
      return;
    }

    // Batch mode: supports items ([{ key, title, summary }]) or texts ([string])
    const rawItems = Array.isArray(body.items)
      ? body.items
      : Array.isArray(body.texts)
        ? body.texts.map((txt, idx) => ({ key: String(idx), title: String(txt || ''), summary: '' }))
        : [];

    if (rawItems.length === 0) {
      sendJson(res, 400, {
        success: false,
        unavailable: true,
        error: 'Valid translation items array is required.',
      });
      return;
    }

    if (rawItems.length > MAX_BATCH_ITEMS) {
      sendJson(res, 400, {
        success: false,
        unavailable: true,
        error: 'Batch translation exceeds maximum 30 items limit.',
      });
      return;
    }

    let totalBatchChars = 0;
    for (const it of rawItems) {
      const t = normalizeText(it?.title || '');
      const s = normalizeText(it?.summary || '');
      if (t.length > MAX_SINGLE_CHARS || s.length > MAX_SINGLE_CHARS) {
        sendJson(res, 400, {
          success: false,
          unavailable: true,
          error: 'Single text exceeds maximum 2000 characters limit.',
        });
        return;
      }
      totalBatchChars += t.length + s.length;
    }

    if (totalBatchChars > MAX_TOTAL_CHARS) {
      sendJson(res, 400, {
        success: false,
        unavailable: true,
        error: 'Batch translation exceeds maximum allowed length.',
      });
      return;
    }

    const resultMap = {};
    const orderedKeys = [];
    const uncached = [];

    rawItems.forEach((it, idx) => {
      const k = String(it?.key ?? idx);
      orderedKeys.push(k);
      const t = normalizeText(it?.title || '');
      const s = normalizeText(it?.summary || '');
      if (!t) return;
      const cacheKey = `${targetLang}:card:${hashText(t + '|' + s.slice(0, 160))}`;
      const hit = getCached(cacheKey, now);
      if (hit) {
        resultMap[k] = hit;
      } else {
        uncached.push({ key: k, cacheKey, title: t, summary: s.slice(0, 320) });
      }
    });

    if (uncached.length === 0) {
      sendJson(res, 200, {
        success: true,
        cached: true,
        unavailable: false,
        translations: resultMap,
        translatedTexts: orderedKeys.map((k) => resultMap[k]?.title || ''),
      });
      return;
    }

    if (providers.length === 0) {
      sendJson(res, 503, {
        success: false,
        unavailable: true,
        error: 'Translation service is temporarily unavailable.',
        translations: resultMap,
        translatedTexts: orderedKeys.map((k) => resultMap[k]?.title || ''),
      });
      return;
    }

    const inputArr = uncached.map((u, i) => ({ i, t: u.title, s: u.summary }));
    const prompt = `Translate each news headline ("t") and short summary ("s") into ${langName}.
RULES:
1. ${styleRule}
2. Keep each headline ("t") short and crisp like a real news headline.
3. Preserve numbers, dates, scores, quotes, URLs, handles, DWU24, publisher/source names, proper nouns, person names, countries, places, and organizations.
4. Do NOT add or invent facts. Keep empty "s" as "".
5. Return ONLY a valid JSON array in the exact same order: [{"i": 0, "t": "...", "s": "..."}]. No markdown or extra text.

${JSON.stringify(inputArr)}`;

    const rawOutput = await runTranslationChain(providers, systemInstruction, prompt, deadlineMs);
    if (rawOutput) {
      const parsed = extractJsonPayload(rawOutput);
      if (Array.isArray(parsed)) {
        let added = 0;
        for (const entry of parsed) {
          const idx = Number(entry?.i);
          if (!Number.isInteger(idx) || idx < 0 || idx >= uncached.length) continue;
          const targetItem = uncached[idx];
          const tOut = typeof entry?.t === 'string' && entry.t.trim() ? entry.t.trim() : '';
          const sOut = typeof entry?.s === 'string' && entry.s.trim() ? entry.s.trim() : targetItem.summary;
          if (!tOut) continue;
          const record = { title: tOut, summary: sOut };
          if (tOut !== targetItem.title) {
            setCached(targetItem.cacheKey, record, now);
          }
          resultMap[targetItem.key] = record;
          added += 1;
        }
        if (added > 0 || Object.keys(resultMap).length > 0) {
          sendJson(res, 200, {
            success: true,
            cached: false,
            unavailable: false,
            translations: resultMap,
            translatedTexts: orderedKeys.map((k) => resultMap[k]?.title || ''),
          });
          return;
        }
      }
    }

    sendJson(res, 200, {
      success: Object.keys(resultMap).length > 0,
      unavailable: true,
      translations: resultMap,
      translatedTexts: orderedKeys.map((k) => resultMap[k]?.title || ''),
    });
  } catch {
    sendJson(res, 500, {
      success: false,
      unavailable: true,
      error: 'Translation service is temporarily unavailable.',
    });
  }
}
