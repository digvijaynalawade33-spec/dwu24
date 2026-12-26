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
const MAX_CHUNK_ITEMS = 10;
const MAX_TOTAL_CHARS = 12000;
const MAX_SINGLE_CHARS = 2000;
const MAX_ARTICLE_PARAGRAPHS = 12;
const MAX_BODY_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 25000;
const PER_PROVIDER_MAX_MS = 10000;
const NO_KEY_TIMEOUT_MS = 6000;
const GTX_MAX_CONCURRENCY = 4;
const MYMEMORY_MAX_CONCURRENCY = 3;
const GTX_ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const MYMEMORY_ENDPOINT = 'https://api.mymemory.translated.net/get';
const GEMINI_REST_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
const DEPRECATED_GEMINI_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
  'gemini-flash-latest',
  'gemini-3.5-flash-lite',
]);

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
  if (geminiKey) {
    providers.push({
      type: 'gemini',
      name: 'gemini',
      apiKey: geminiKey,
    });
  }

  const groqKey = getEnvKey('GROQ_API_KEY');
  if (groqKey) {
    providers.push({
      type: 'openai_compat',
      name: 'groq',
      apiKey: groqKey,
      url: 'https://api.groq.com/openai/v1/chat/completions',
      models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant'],
    });
  }

  const openRouterKey = getEnvKey('OPENROUTER_API_KEY');
  if (openRouterKey) {
    providers.push({
      type: 'openai_compat',
      name: 'openrouter',
      apiKey: openRouterKey,
      url: 'https://openrouter.ai/api/v1/chat/completions',
      models: [
        'meta-llama/llama-3.1-8b-instruct:free',
        'google/gemma-2-9b-it:free',
        'mistralai/mistral-7b-instruct:free',
      ],
      extraHeaders: {
        'HTTP-Referer': 'https://dwu24.vercel.app',
        'X-Title': 'DWU24',
      },
    });
  }

  const mistralKey = getEnvKey('MISTRAL_API_KEY');
  if (mistralKey) {
    providers.push({
      type: 'openai_compat',
      name: 'mistral',
      apiKey: mistralKey,
      url: 'https://api.mistral.ai/v1/chat/completions',
      models: ['mistral-small-latest', 'mistral-medium-latest'],
    });
  }

  const githubKey = getEnvKey('GITHUB_MODELS_API_KEY', 'GITHUB_API_KEY');
  if (githubKey) {
    providers.push({
      type: 'openai_compat',
      name: 'github',
      apiKey: githubKey,
      url: 'https://models.github.ai/inference/chat/completions',
      models: ['gpt-4o-mini'],
    });
  }

  const grokKey = getEnvKey('XAI_API_KEY', 'GROK_API_KEY');
  if (grokKey) {
    providers.push({
      type: 'openai_compat',
      name: 'xai',
      apiKey: grokKey,
      url: 'https://api.x.ai/v1/chat/completions',
      models: ['grok-2-latest'],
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

function logProviderEvent(meta, status, errorCode) {
  // Safe server log only: never log API keys, prompts, article text, headers, cookies, or secrets.
  console.warn(
    JSON.stringify({
      scope: 'dwu24_translate',
      provider: meta.provider,
      status: status ?? 0,
      errorCode: String(errorCode || 'UNKNOWN'),
      batchSize: meta.batchSize,
      targetLang: meta.targetLang,
    })
  );
}

function classifyError(err) {
  const rawStatus = Number(err?.status ?? err?.statusCode ?? err?.code);
  const status = Number.isFinite(rawStatus) && rawStatus >= 100 && rawStatus <= 599 ? rawStatus : 0;
  const msg = String(err?.message || '');
  if (err?.name === 'AbortError' || /timeout|aborted/i.test(msg)) {
    return { status: status || 408, errorCode: 'TIMEOUT' };
  }
  if (/API_KEY_INVALID/i.test(msg)) return { status: status || 400, errorCode: 'API_KEY_INVALID' };
  if (/PERMISSION_DENIED/i.test(msg)) return { status: status || 403, errorCode: 'PERMISSION_DENIED' };
  if (/RESOURCE_EXHAUSTED|RATE_LIMIT/i.test(msg) || status === 429) return { status: 429, errorCode: 'RATE_LIMITED' };
  if (/NOT_FOUND/i.test(msg) || status === 404) return { status: 404, errorCode: 'HTTP_404' };
  if (status >= 400) return { status, errorCode: `HTTP_${status}` };
  return { status: 0, errorCode: 'NETWORK_ERROR' };
}

function extractGeminiText(payload) {
  if (!payload || typeof payload !== 'object') return { text: '', blocked: false };
  if (typeof payload.output_text === 'string' && payload.output_text.trim()) {
    return { text: payload.output_text.trim(), blocked: false };
  }
  if (typeof payload.text === 'string' && payload.text.trim()) {
    return { text: payload.text.trim(), blocked: false };
  }
  if (Array.isArray(payload.steps)) {
    const stepTexts = [];
    for (const step of payload.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const block of step.content) {
          if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
            stepTexts.push(block.text);
          }
        }
      } else if (typeof step?.text === 'string' && step.text.trim()) {
        stepTexts.push(step.text);
      }
    }
    if (stepTexts.length > 0) {
      return { text: stepTexts.join('').trim(), blocked: false };
    }
  }
  const blockReason = payload.promptFeedback?.blockReason;
  const candidate = Array.isArray(payload.candidates) ? payload.candidates[0] : null;
  if (blockReason || (candidate && ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(String(candidate.finishReason || '')))) {
    return { text: '', blocked: true };
  }
  if (Array.isArray(payload.candidates)) {
    for (const cand of payload.candidates) {
      const parts = cand?.content?.parts;
      if (!Array.isArray(parts)) continue;
      const joined = parts
        .filter((p) => !p?.thought && typeof p?.text === 'string' && p.text.trim())
        .map((p) => p.text)
        .join('')
        .trim();
      if (joined) return { text: joined, blocked: false };
    }
  }
  return { text: '', blocked: false };
}

function extractOpenAiContent(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }
  const altText = data?.choices?.[0]?.text;
  return typeof altText === 'string' ? altText.trim() : '';
}

async function callGeminiRestGenerate(apiKey, model, systemInstruction, prompt, timeoutMs, useJsonMime) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const generationConfig = {
      maxOutputTokens: 2048,
      ...(useJsonMime ? { responseMimeType: 'application/json' } : {}),
    };
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
          'User-Agent': 'aistudio-build',
        },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig,
        }),
      }
    );
    if (!response.ok) {
      return { ok: false, status: response.status, errorCode: `HTTP_${response.status}`, text: '' };
    }
    const data = await response.json().catch(() => null);
    if (!data) {
      return { ok: false, status: response.status, errorCode: 'BAD_RESPONSE_JSON', text: '' };
    }
    const extracted = extractGeminiText(data);
    if (extracted.blocked) {
      return { ok: false, status: response.status, errorCode: 'BLOCKED', text: '' };
    }
    if (!extracted.text) {
      return { ok: false, status: response.status, errorCode: 'EMPTY', text: '' };
    }
    return { ok: true, status: response.status, errorCode: '', text: extracted.text };
  } catch (err) {
    const info = classifyError(err);
    return { ok: false, status: info.status, errorCode: info.errorCode, text: '' };
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini(apiKey, systemInstruction, prompt, timeoutMs, logMeta, parseFn) {
  const deadline = Date.now() + timeoutMs;

  // 1. Primary: @google/genai Interactions API (gemini-helium)
  try {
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
      Math.max(1500, Math.min(timeoutMs, 7000))
    );
    const extracted = extractGeminiText(interaction);
    if (extracted.blocked) {
      logProviderEvent({ ...logMeta, provider: 'gemini:interactions' }, 200, 'BLOCKED');
    } else if (!extracted.text) {
      logProviderEvent({ ...logMeta, provider: 'gemini:interactions' }, 200, 'EMPTY');
    } else {
      const parsed = parseFn ? parseFn(extracted.text) : extracted.text;
      if (parsed) return { text: extracted.text, parsed };
      logProviderEvent({ ...logMeta, provider: 'gemini:interactions' }, 200, 'BAD_JSON');
    }
  } catch (err) {
    const info = classifyError(err);
    logProviderEvent({ ...logMeta, provider: 'gemini:interactions' }, info.status, info.errorCode);
    if (info.errorCode === 'API_KEY_INVALID' || info.errorCode === 'PERMISSION_DENIED') {
      return null;
    }
  }

  // 2. Fallback: Active DWU24 generateContent REST models (never deprecated models)
  const restModels = GEMINI_REST_MODELS.filter((m) => !DEPRECATED_GEMINI_MODELS.has(m));
  for (const model of restModels) {
    const remaining = deadline - Date.now();
    if (remaining < 1200) break;
    let res = await callGeminiRestGenerate(apiKey, model, systemInstruction, prompt, remaining, true);
    if (!res.ok && res.status === 400 && deadline - Date.now() >= 1200) {
      res = await callGeminiRestGenerate(apiKey, model, systemInstruction, prompt, deadline - Date.now(), false);
    }
    if (!res.ok) {
      logProviderEvent({ ...logMeta, provider: `gemini:${model}` }, res.status, res.errorCode);
      if (res.status === 401 || res.status === 403) break;
      continue;
    }
    const parsed = parseFn ? parseFn(res.text) : res.text;
    if (parsed) return { text: res.text, parsed };
    logProviderEvent({ ...logMeta, provider: `gemini:${model}` }, res.status, 'BAD_JSON');
  }
  return null;
}

async function callOpenAiCompat(provider, systemInstruction, prompt, timeoutMs, logMeta, parseFn) {
  const deadline = Date.now() + timeoutMs;
  const models = Array.isArray(provider.models) ? provider.models : [];

  for (const model of models) {
    const remaining = deadline - Date.now();
    if (remaining < 1200) break;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(remaining, 7000));
    try {
      const response = await fetch(provider.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${provider.apiKey}`,
          ...(provider.extraHeaders || {}),
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: prompt },
          ],
        }),
      });
      if (!response.ok) {
        logProviderEvent({ ...logMeta, provider: provider.name }, response.status, `HTTP_${response.status}`);
        if (response.status === 401 || response.status === 403 || response.status === 429) {
          break;
        }
        continue;
      }
      const data = await response.json().catch(() => null);
      const content = extractOpenAiContent(data);
      if (!content) {
        logProviderEvent({ ...logMeta, provider: provider.name }, response.status, 'EMPTY');
        continue;
      }
      const parsed = parseFn ? parseFn(content) : content;
      if (parsed) return { text: content, parsed };
      logProviderEvent({ ...logMeta, provider: provider.name }, response.status, 'BAD_JSON');
    } catch (err) {
      const info = classifyError(err);
      logProviderEvent({ ...logMeta, provider: provider.name }, info.status, info.errorCode);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function mapGtxLang(lang) {
  if (lang === 'zh') return 'zh-CN';
  if (lang === 'pt') return 'pt';
  if (lang === 'he') return 'iw';
  return lang;
}

function mapMyMemoryLang(lang) {
  if (lang === 'zh') return 'zh-CN';
  if (lang === 'pt') return 'pt';
  return lang;
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    });
}

function looksLikeHtml(str) {
  const s = String(str || '').trim();
  return /^<!doctype\s+html/i.test(s) || /^<html[\s>]/i.test(s) || /^<head[\s>]/i.test(s) || /^<body[\s>]/i.test(s);
}

function isMyMemoryErrorText(text, details) {
  const combined = `${String(text || '')} ${String(details || '')}`.toUpperCase();
  return (
    combined.includes('MYMEMORY WARNING') ||
    combined.includes('QUOTA') ||
    combined.includes('QUERY LENGTH LIMIT') ||
    combined.includes('USAGE LIMIT') ||
    combined.includes('INVALID LANGUAGE') ||
    combined.includes('INVALID') && combined.includes('PAIR') ||
    combined.includes('TOO MANY REQUESTS') ||
    combined.includes('PLEASE SELECT TWO DISTINCT LANGUAGES') ||
    combined.includes('NO QUERY SPECIFIED')
  );
}

async function runWithConcurrency(items, maxConcurrency, worker) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const limit = Math.max(1, Math.min(maxConcurrency, items.length));
  const results = new Array(items.length);
  let cursor = 0;

  const runWorker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

async function translateSingleGoogleGtx(text, targetLang, deadlineMs, logMeta) {
  const remaining = deadlineMs - Date.now();
  if (remaining < 900) return { text: '', blocked: false, failed: true };
  const timeoutMs = Math.min(remaining, NO_KEY_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const params = new URLSearchParams({
      client: 'gtx',
      sl: 'auto',
      tl: mapGtxLang(targetLang),
      dt: 't',
      q: text,
    });
    const response = await fetch(`${GTX_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      logProviderEvent({ ...logMeta, provider: 'google_gtx' }, response.status, `HTTP_${response.status}`);
      return {
        text: '',
        blocked: response.status === 403 || response.status === 429,
        failed: true,
      };
    }
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const raw = await response.text().catch(() => '');
    if (!raw || contentType.includes('text/html') || looksLikeHtml(raw)) {
      logProviderEvent({ ...logMeta, provider: 'google_gtx' }, response.status, contentType.includes('text/html') || looksLikeHtml(raw) ? 'HTML_RESPONSE' : 'EMPTY');
      return { text: '', blocked: false, failed: true };
    }
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      logProviderEvent({ ...logMeta, provider: 'google_gtx' }, response.status, 'PARSE_ERROR');
      return { text: '', blocked: false, failed: true };
    }
    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      logProviderEvent({ ...logMeta, provider: 'google_gtx' }, response.status, 'INVALID_SHAPE');
      return { text: '', blocked: false, failed: true };
    }
    const joined = data[0]
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('')
      .trim();
    if (!joined) {
      logProviderEvent({ ...logMeta, provider: 'google_gtx' }, response.status, 'EMPTY');
      return { text: '', blocked: false, failed: true };
    }
    return { text: joined, blocked: false, failed: false };
  } catch (err) {
    const info = classifyError(err);
    logProviderEvent({ ...logMeta, provider: 'google_gtx' }, info.status, info.errorCode);
    return { text: '', blocked: false, failed: true };
  } finally {
    clearTimeout(timer);
  }
}

async function translateSingleMyMemory(text, targetLang, deadlineMs, logMeta) {
  const remaining = deadlineMs - Date.now();
  if (remaining < 900) return { text: '', blocked: false, failed: true };
  const timeoutMs = Math.min(remaining, NO_KEY_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const params = new URLSearchParams({
      q: text,
      langpair: `en|${mapMyMemoryLang(targetLang)}`,
    });
    const optionalEmail = getEnvKey('MYMEMORY_EMAIL');
    if (optionalEmail) {
      params.set('de', optionalEmail);
    }
    const response = await fetch(`${MYMEMORY_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      logProviderEvent({ ...logMeta, provider: 'mymemory' }, response.status, `HTTP_${response.status}`);
      return {
        text: '',
        blocked: response.status === 403 || response.status === 429,
        failed: true,
      };
    }
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const raw = await response.text().catch(() => '');
    if (!raw || contentType.includes('text/html') || looksLikeHtml(raw)) {
      logProviderEvent({ ...logMeta, provider: 'mymemory' }, response.status, contentType.includes('text/html') || looksLikeHtml(raw) ? 'HTML_RESPONSE' : 'EMPTY');
      return { text: '', blocked: false, failed: true };
    }
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      logProviderEvent({ ...logMeta, provider: 'mymemory' }, response.status, 'PARSE_ERROR');
      return { text: '', blocked: false, failed: true };
    }
    const respStatus = Number(data?.responseStatus);
    const respDetails = typeof data?.responseDetails === 'string' ? data.responseDetails : '';
    const quotaFinished = Boolean(data?.quotaFinished);
    if (quotaFinished || (Number.isFinite(respStatus) && respStatus !== 200)) {
      const code = quotaFinished || respStatus === 429 ? 'QUOTA_EXCEEDED' : `MM_STATUS_${Number.isFinite(respStatus) ? respStatus : 0}`;
      logProviderEvent({ ...logMeta, provider: 'mymemory' }, Number.isFinite(respStatus) ? respStatus : response.status, code);
      return {
        text: '',
        blocked: quotaFinished || respStatus === 429 || respStatus === 403,
        failed: true,
      };
    }
    const rawTranslated = typeof data?.responseData?.translatedText === 'string' ? data.responseData.translatedText : '';
    const cleaned = decodeHtmlEntities(rawTranslated).trim();
    if (
      !cleaned ||
      /^INVALID\b/i.test(cleaned) ||
      (respDetails && cleaned.toLowerCase() === respDetails.trim().toLowerCase()) ||
      isMyMemoryErrorText(cleaned, respDetails)
    ) {
      logProviderEvent({ ...logMeta, provider: 'mymemory' }, response.status, 'INVALID_OR_QUOTA');
      return {
        text: '',
        blocked: /QUOTA|LIMIT/i.test(`${cleaned} ${respDetails}`),
        failed: true,
      };
    }
    return { text: cleaned, blocked: false, failed: false };
  } catch (err) {
    const info = classifyError(err);
    logProviderEvent({ ...logMeta, provider: 'mymemory' }, info.status, info.errorCode);
    return { text: '', blocked: false, failed: true };
  } finally {
    clearTimeout(timer);
  }
}

async function translateTextsNoKey(texts, targetLang, deadlineMs) {
  const output = new Array(texts.length).fill('');
  const logMeta = { batchSize: texts.length, targetLang };

  // Step 2: Google gtx (fixed host, max concurrency 4)
  let gtxBlocked = false;
  const gtxIndices = texts.map((t, i) => (t ? i : -1)).filter((i) => i >= 0);
  await runWithConcurrency(gtxIndices, GTX_MAX_CONCURRENCY, async (idx) => {
    if (gtxBlocked || deadlineMs - Date.now() < 900) return;
    const res = await translateSingleGoogleGtx(texts[idx], targetLang, deadlineMs, logMeta);
    if (res.blocked) gtxBlocked = true;
    if (!res.failed && res.text) {
      output[idx] = res.text;
    }
  });

  // Step 3: MyMemory (fixed host, max concurrency 3) for any remaining untranslated texts
  const mmIndices = texts.map((t, i) => (t && !output[i] ? i : -1)).filter((i) => i >= 0);
  if (mmIndices.length > 0 && deadlineMs - Date.now() >= 900) {
    let mmBlocked = false;
    const mmLogMeta = { batchSize: mmIndices.length, targetLang };
    await runWithConcurrency(mmIndices, MYMEMORY_MAX_CONCURRENCY, async (idx) => {
      if (mmBlocked || deadlineMs - Date.now() < 900) return;
      const res = await translateSingleMyMemory(texts[idx], targetLang, deadlineMs, mmLogMeta);
      if (res.blocked) mmBlocked = true;
      if (!res.failed && res.text) {
        output[idx] = res.text;
      }
    });
  }

  return output;
}

async function runTranslationChain(providers, systemInstruction, prompt, deadlineMs, logMeta, parseFn) {
  for (const provider of providers) {
    const remaining = deadlineMs - Date.now();
    if (remaining < 1200) break;
    const timeoutMs = Math.min(remaining, PER_PROVIDER_MAX_MS);
    try {
      const outcome = provider.type === 'gemini'
        ? await callGemini(provider.apiKey, systemInstruction, prompt, timeoutMs, logMeta, parseFn)
        : await callOpenAiCompat(provider, systemInstruction, prompt, timeoutMs, logMeta, parseFn);
      if (outcome && outcome.parsed) return outcome;
    } catch (err) {
      const info = classifyError(err);
      logProviderEvent({ ...logMeta, provider: provider.name || provider.type }, info.status, info.errorCode);
    }
  }
  return null;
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

      // Step 2 & 3: No-key providers (Google gtx -> MyMemory)
      const fieldSpecs = [];
      fieldSpecs.push({ kind: 'title', text: payload.title });
      if (payload.subHeadline) fieldSpecs.push({ kind: 'subHeadline', text: payload.subHeadline });
      payload.paragraphs.forEach((p, idx) => fieldSpecs.push({ kind: 'paragraph', idx, text: p }));
      if (payload.what) fieldSpecs.push({ kind: 'what', text: payload.what });
      if (payload.impact) fieldSpecs.push({ kind: 'impact', text: payload.impact });
      if (payload.next) fieldSpecs.push({ kind: 'next', text: payload.next });
      payload.timeline.forEach((t, idx) => {
        if (t.event) fieldSpecs.push({ kind: 'timelineEvent', idx, text: t.event });
      });

      const noKeyResults = await translateTextsNoKey(
        fieldSpecs.map((f) => f.text),
        targetLang,
        deadlineMs
      );
      const titleIdx = fieldSpecs.findIndex((f) => f.kind === 'title');
      if (titleIdx >= 0 && noKeyResults[titleIdx]) {
        const translatedParagraphs = [...payload.paragraphs];
        const translatedTimeline = payload.timeline.map((t) => ({ ...t }));
        let tSub = payload.subHeadline || noKeyResults[titleIdx];
        let tWhat = payload.what;
        let tImpact = payload.impact;
        let tNext = payload.next;
        let anyChanged = noKeyResults[titleIdx] !== payload.title;

        fieldSpecs.forEach((spec, idx) => {
          const val = noKeyResults[idx];
          if (!val) return;
          if (val !== spec.text) anyChanged = true;
          if (spec.kind === 'subHeadline') tSub = val;
          else if (spec.kind === 'paragraph') translatedParagraphs[spec.idx] = val;
          else if (spec.kind === 'what') tWhat = val;
          else if (spec.kind === 'impact') tImpact = val;
          else if (spec.kind === 'next') tNext = val;
          else if (spec.kind === 'timelineEvent') translatedTimeline[spec.idx].event = val;
        });

        const translatedArticle = {
          title: noKeyResults[titleIdx],
          subHeadline: tSub,
          paragraphs: translatedParagraphs,
          what: tWhat,
          impact: tImpact,
          next: tNext,
          timeline: translatedTimeline,
        };
        if (anyChanged) {
          setCached(cacheKey, translatedArticle, now);
        }
        sendJson(res, 200, {
          success: true,
          cached: false,
          unavailable: false,
          article: translatedArticle,
        });
        return;
      }

      // Step 4: Existing AI provider chain as final fallback
      if (providers.length > 0 && deadlineMs - Date.now() >= 1200) {
        const prompt = `Translate this verified news article accurately into ${langName}.
RULES:
1. ${styleRule}
2. Preserve numbers, dates, scores, times, quotes, URLs, handles, DWU24, publisher/source names, proper nouns, person names, countries, places, and organizations.
3. Preserve exact array lengths for "paragraphs" and "timeline".
4. Do NOT add or invent facts. Keep empty strings as "".
5. Return ONLY valid JSON with keys: "title", "subHeadline", "paragraphs", "what", "impact", "next", "timeline". No markdown or commentary.

${JSON.stringify(payload)}`;

        const outcome = await runTranslationChain(
          providers,
          systemInstruction,
          prompt,
          deadlineMs,
          { batchSize: 1 + paragraphs.length, targetLang },
          (raw) => {
            const parsed = extractJsonPayload(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.title === 'string' && parsed.title.trim()) {
              return parsed;
            }
            return null;
          }
        );
        if (outcome?.parsed) {
          const parsed = outcome.parsed;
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
          if (translatedArticle.title && translatedArticle.title !== payload.title) {
            setCached(cacheKey, translatedArticle, now);
          }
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

    let totalAdded = 0;
    const translatedTitleByKey = new Map();
    const translatedSummaryByKey = new Map();

    // Step 2 & 3: No-key providers (Google gtx concurrency 4 -> MyMemory concurrency 3)
    const noKeyTitles = await translateTextsNoKey(
      uncached.map((u) => u.title),
      targetLang,
      deadlineMs
    );
    uncached.forEach((u, idx) => {
      if (noKeyTitles[idx]) {
        translatedTitleByKey.set(u.key, noKeyTitles[idx]);
      }
    });

    const summaryItems = uncached.filter((u) => u.summary && translatedTitleByKey.has(u.key));
    if (summaryItems.length > 0 && deadlineMs - Date.now() >= 900) {
      const noKeySummaries = await translateTextsNoKey(
        summaryItems.map((u) => u.summary),
        targetLang,
        deadlineMs
      );
      summaryItems.forEach((u, idx) => {
        if (noKeySummaries[idx]) {
          translatedSummaryByKey.set(u.key, noKeySummaries[idx]);
        }
      });
    }

    const aiPending = [];
    for (const u of uncached) {
      const tOut = translatedTitleByKey.get(u.key);
      if (tOut && tOut !== u.title) {
        const sTranslated = translatedSummaryByKey.get(u.key);
        const hasTranslatedSummary = !u.summary || (Boolean(sTranslated) && sTranslated !== u.summary);
        const record = { title: tOut, summary: hasTranslatedSummary ? (sTranslated || '') : '' };
        if (hasTranslatedSummary) {
          setCached(u.cacheKey, record, now);
        }
        resultMap[u.key] = record;
        totalAdded += 1;
      } else {
        aiPending.push(u);
      }
    }

    // Step 4: Existing AI provider chain as final fallback for any remaining items
    if (aiPending.length > 0 && providers.length > 0) {
      for (let offset = 0; offset < aiPending.length; offset += MAX_CHUNK_ITEMS) {
        if (deadlineMs - Date.now() < 1200) break;
        const chunk = aiPending.slice(offset, offset + MAX_CHUNK_ITEMS);
        const inputArr = chunk.map((u, i) => ({ i, t: u.title, s: u.summary }));
        const prompt = `Translate each news headline ("t") and short summary ("s") into ${langName}.
RULES:
1. ${styleRule}
2. Keep each headline ("t") short and crisp like a real news headline.
3. Preserve numbers, dates, scores, quotes, URLs, handles, DWU24, publisher/source names, proper nouns, person names, countries, places, and organizations.
4. Do NOT add or invent facts. Keep empty "s" as "".
5. Return ONLY a valid JSON array in the exact same order: [{"i": 0, "t": "...", "s": "..."}]. No markdown or extra text.

${JSON.stringify(inputArr)}`;

        const outcome = await runTranslationChain(
          providers,
          systemInstruction,
          prompt,
          deadlineMs,
          { batchSize: chunk.length, targetLang },
          (raw) => {
            const parsed = extractJsonPayload(raw);
            if (!Array.isArray(parsed) || parsed.length === 0) return null;
            const valid = [];
            for (const entry of parsed) {
              const idx = Number(entry?.i);
              const tOut = typeof entry?.t === 'string' && entry.t.trim() ? entry.t.trim() : '';
              if (!Number.isInteger(idx) || idx < 0 || idx >= chunk.length || !tOut) continue;
              valid.push({ idx, tOut, sOut: typeof entry?.s === 'string' ? entry.s.trim() : '' });
            }
            return valid.length > 0 ? valid : null;
          }
        );

        if (!outcome?.parsed) continue;
        for (const entry of outcome.parsed) {
          const targetItem = chunk[entry.idx];
          if (!entry.tOut || entry.tOut === targetItem.title) continue;
          const hasTranslatedSummary = !targetItem.summary || (Boolean(entry.sOut) && entry.sOut !== targetItem.summary);
          const record = { title: entry.tOut, summary: hasTranslatedSummary ? (entry.sOut || '') : '' };
          if (hasTranslatedSummary) {
            setCached(targetItem.cacheKey, record, now);
          }
          resultMap[targetItem.key] = record;
          totalAdded += 1;
        }
      }
    }

    const translatedTexts = orderedKeys.map((k) => resultMap[k]?.title || '');
    const hasRealTranslation = translatedTexts.some((t) => typeof t === 'string' && t.trim().length > 0);
    if (hasRealTranslation) {
      sendJson(res, 200, {
        success: true,
        cached: totalAdded === 0,
        unavailable: false,
        translations: resultMap,
        translatedTexts,
      });
      return;
    }

    sendJson(res, 200, {
      success: false,
      unavailable: true,
      translations: resultMap,
      translatedTexts,
    });
  } catch {
    sendJson(res, 500, {
      success: false,
      unavailable: true,
      error: 'Translation service is temporarily unavailable.',
    });
  }
}
