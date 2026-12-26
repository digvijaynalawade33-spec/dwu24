import crypto from 'node:crypto';

const WIKI_HOST = 'en.wikipedia.org';
const WIKI_TIMEOUT_MS = 6000;
const WIKI_MAX_REDIRECTS = 2;
const WIKI_CACHE_TTL_MS = 60 * 60 * 1000;
const WIKI_NEG_CACHE_TTL_MS = 5 * 60 * 1000;
const WIKI_CACHE_MAX = 500;
const WIKI_USER_AGENT = 'DailyWorldUpdate24/1.0 (https://dwu24.vercel.app; digvijaynalawade33@gmail.com)';

const EXPAND_CACHE_TTL_MS = 60 * 60 * 1000;
const EXPAND_CACHE_MAX = 300;
const EXPAND_TIMEOUT_MS = 20000;
const EXPAND_MAX_INPUT_CHARS = 8000;

const MAX_BODY_BYTES = 16 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_ENTRIES = 2000;
const RATE_LIMITS = {
  wiki: { limit: 60, windowMs: RATE_WINDOW_MS },
  click: { limit: 60, windowMs: RATE_WINDOW_MS },
  expand: { limit: 20, windowMs: RATE_WINDOW_MS },
  'poll-today': { limit: 60, windowMs: RATE_WINDOW_MS },
  'poll-vote': { limit: 20, windowMs: 10 * 60 * 1000 },
  'ai-chat': { limit: 20, windowMs: 10 * 60 * 1000 },
};

const GEMINI_MODELS = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL = 'llama-3.1-8b-instant';
const MISTRAL_ENDPOINT = 'https://api.mistral.ai/v1/chat/completions';
const MISTRAL_MODEL = 'mistral-small-latest';
const OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_MODEL = 'meta-llama/llama-3.1-8b-instruct:free';
const XAI_ENDPOINT = 'https://api.x.ai/v1/chat/completions';
const XAI_MODEL = 'grok-2-latest';

const AI_CHAT_TIMEOUT_MS = 25000;
const AI_CHAT_MAX_CHARS = 4000;
const AI_CHAT_SYSTEM_INSTRUCTION =
  'You are DWU24 assistant. Do not invent live news, facts, quotes or scores. If user asks latest news and no source context is supplied in request, say live source context is not available in chat and direct to DWU24 headlines. Answer in user\'s language when possible.';

const POLL_SALT = (typeof process.env.POLL_IP_SALT === 'string' && process.env.POLL_IP_SALT.trim())
  ? process.env.POLL_IP_SALT.trim()
  : crypto.randomBytes(16).toString('hex');
const POLL_MAX_STORED_DAYS = 14;

const wikiCache = new Map();
const expandCache = new Map();
const rateMap = new Map();
const pollStoreMap = new Map();

function setJsonHeaders(res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function sendJson(res, status, payload) {
  setJsonHeaders(res);
  res.statusCode = status;
  res.end(JSON.stringify(payload));
}

function setNoStoreHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
}

function logEvent(route, status, errorCode, provider) {
  if (errorCode) {
    const prov = provider ? ` provider=${provider}` : '';
    console.warn(`[DWU24 Extra] route=${route}${prov} status=${status} code=${errorCode}`);
  }
}

function setBoundedCache(map, key, value, maxEntries) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function getClientIp(req) {
  const xff = req.headers && req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim().slice(0, 64);
  }
  const realIp = req.headers && req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim().slice(0, 64);
  }
  return String(req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function checkRateLimit(route, req, res) {
  const cfg = RATE_LIMITS[route] || { limit: 30, windowMs: RATE_WINDOW_MS };
  const ipHash = crypto.createHash('sha256').update(`${POLL_SALT}|${getClientIp(req)}`, 'utf8').digest('hex').slice(0, 24);
  const key = `${route}:${ipHash}`;
  const now = Date.now();
  const entry = rateMap.get(key);

  if (!entry || now - entry.windowStart >= cfg.windowMs) {
    setBoundedCache(rateMap, key, { windowStart: now, count: 1 }, RATE_MAX_ENTRIES);
    return true;
  }

  if (entry.count >= cfg.limit) {
    const retryAfter = Math.max(1, Math.ceil((cfg.windowMs - (now - entry.windowStart)) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    logEvent(route, 429, 'RATE_LIMIT');
    sendJson(res, 429, {
      success: false,
      error: route === 'ai-chat'
        ? 'Too many AI requests. Please wait a few minutes and try again.'
        : 'Too many requests',
    });
    return false;
  }

  entry.count += 1;
  return true;
}

function getQueryParam(req, name) {
  if (req.query && req.query[name] !== undefined) {
    const v = req.query[name];
    return Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
  }
  const rawUrl = String(req.url || '');
  const qIndex = rawUrl.indexOf('?');
  if (qIndex === -1) return '';
  const params = new URLSearchParams(rawUrl.slice(qIndex + 1));
  return params.get(name) || '';
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body !== undefined && req.body !== null) {
      if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
        try {
          const size = Buffer.byteLength(JSON.stringify(req.body), 'utf8');
          if (size > MAX_BODY_BYTES) {
            const err = new Error('PAYLOAD_TOO_LARGE');
            err.code = 'PAYLOAD_TOO_LARGE';
            return reject(err);
          }
          return resolve(req.body);
        } catch {
          const err = new Error('INVALID_JSON');
          err.code = 'INVALID_JSON';
          return reject(err);
        }
      }
      const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
      if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
        const err = new Error('PAYLOAD_TOO_LARGE');
        err.code = 'PAYLOAD_TOO_LARGE';
        return reject(err);
      }
      if (!raw.trim()) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('INVALID_JSON');
          err.code = 'INVALID_JSON';
          return reject(err);
        }
        return resolve(parsed);
      } catch {
        const err = new Error('INVALID_JSON');
        err.code = 'INVALID_JSON';
        return reject(err);
      }
    }

    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        const err = new Error('PAYLOAD_TOO_LARGE');
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        req.resume();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('INVALID_JSON');
          err.code = 'INVALID_JSON';
          return reject(err);
        }
        resolve(parsed);
      } catch {
        const err = new Error('INVALID_JSON');
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });

    req.on('error', () => {
      if (settled) return;
      settled = true;
      const err = new Error('BODY_READ_ERROR');
      err.code = 'BODY_READ_ERROR';
      reject(err);
    });
  });
}

async function fetchWithDeadline(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(250, timeoutMs));
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWikipediaSummary(slug) {
  const deadline = Date.now() + WIKI_TIMEOUT_MS;
  let currentUrl = `https://${WIKI_HOST}/api/rest_v1/page/summary/${encodeURIComponent(slug)}`;

  for (let hop = 0; hop <= WIKI_MAX_REDIRECTS; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const err = new Error('TIMEOUT');
      err.code = 'TIMEOUT';
      throw err;
    }

    const res = await fetchWithDeadline(
      currentUrl,
      {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'application/json',
          'User-Agent': WIKI_USER_AGENT,
        },
      },
      remaining
    );

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || hop >= WIKI_MAX_REDIRECTS) return null;
      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        return null;
      }
      if (nextUrl.protocol !== 'https:' || nextUrl.hostname !== WIKI_HOST) {
        return null;
      }
      currentUrl = nextUrl.toString();
      continue;
    }

    return res;
  }
  return null;
}

async function handleWiki(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    logEvent('wiki', 405, 'METHOD_NOT_ALLOWED');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkRateLimit('wiki', req, res)) return;

  const rawEntity = (getQueryParam(req, 'entity') || getQueryParam(req, 'q')).trim();
  if (!rawEntity) {
    return sendJson(res, 400, { success: false, error: 'Entity parameter required' });
  }
  if (rawEntity.length > 120) {
    return sendJson(res, 400, { success: false, error: 'Entity parameter exceeds maximum length' });
  }

  const formattedEntity = rawEntity
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .trim()
    .replace(/\s+/g, '_');

  if (!formattedEntity) {
    return sendJson(res, 400, { success: false, error: 'Invalid entity parameter' });
  }

  const cacheKey = formattedEntity.toLowerCase();
  const now = Date.now();
  const cached = wikiCache.get(cacheKey);
  if (cached && now < cached.expiresAt) {
    return sendJson(res, 200, { ...cached.data, cached: true });
  }

  try {
    const response = await fetchWikipediaSummary(formattedEntity);
    if (!response) {
      logEvent('wiki', 502, 'UPSTREAM_REDIRECT');
      return sendJson(res, 200, { success: false, entity: rawEntity, error: 'Entity not found on Wikipedia' });
    }

    if (!response.ok) {
      const notFound = {
        success: false,
        entity: rawEntity,
        error: 'Entity not found on Wikipedia',
      };
      setBoundedCache(wikiCache, cacheKey, { expiresAt: now + WIKI_NEG_CACHE_TTL_MS, data: notFound }, WIKI_CACHE_MAX);
      if (response.status >= 500) logEvent('wiki', response.status, 'WIKI_UPSTREAM');
      return sendJson(res, 200, notFound);
    }

    const data = await response.json();
    const extract = typeof data?.extract === 'string' ? data.extract.trim() : '';
    const title = typeof data?.title === 'string' ? data.title.trim() : '';

    if (!title || (!extract && data?.type === 'no_extract')) {
      const notFound = {
        success: false,
        entity: rawEntity,
        error: 'Entity not found on Wikipedia',
      };
      setBoundedCache(wikiCache, cacheKey, { expiresAt: now + WIKI_NEG_CACHE_TTL_MS, data: notFound }, WIKI_CACHE_MAX);
      return sendJson(res, 200, notFound);
    }

    const rawPageUrl = data?.content_urls?.desktop?.page;
    let pageUrl = `https://${WIKI_HOST}/wiki/${encodeURIComponent(formattedEntity)}`;
    if (typeof rawPageUrl === 'string') {
      try {
        const parsed = new URL(rawPageUrl);
        if (parsed.protocol === 'https:' && parsed.hostname === WIKI_HOST) {
          pageUrl = parsed.toString();
        }
      } catch {
        // keep constructed safe URL
      }
    }

    const rawThumb = data?.thumbnail?.source;
    let thumbnail = null;
    if (typeof rawThumb === 'string' && rawThumb.startsWith('https://')) {
      thumbnail = rawThumb;
    }

    const result = {
      success: true,
      title,
      extract,
      description: typeof data?.description === 'string' ? data.description : '',
      thumbnail,
      pageUrl,
    };

    setBoundedCache(wikiCache, cacheKey, { expiresAt: now + WIKI_CACHE_TTL_MS, data: result }, WIKI_CACHE_MAX);
    return sendJson(res, 200, result);
  } catch (err) {
    const code = err?.name === 'AbortError' || err?.code === 'TIMEOUT' ? 'TIMEOUT' : 'FETCH_ERROR';
    logEvent('wiki', 200, code);
    return sendJson(res, 200, { success: false, entity: rawEntity, error: 'Request failed' });
  }
}

async function handleClick(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    logEvent('click', 405, 'METHOD_NOT_ALLOWED');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkRateLimit('click', req, res)) return;

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    logEvent('click', status, err?.code || 'BAD_BODY');
    return sendJson(res, status, {
      success: false,
      error: status === 413 ? 'Payload too large' : 'Invalid request body',
    });
  }

  const rawId = body.id !== undefined ? body.id : body.newsId;
  if (rawId !== undefined && rawId !== null) {
    if (typeof rawId !== 'string' || rawId.length > 200) {
      return sendJson(res, 400, { success: false, error: 'Invalid id parameter' });
    }
  }

  // Stateless handler: do not store personal data or invent click/view counts.
  return sendJson(res, 200, { success: true, recorded: false, count: null });
}

function getGeminiApiKey() {
  const candidates = [process.env.GEMINI_API_KEY, process.env.GEMINI_API_KEY_1];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

function getGroqApiKey() {
  const val = process.env.GROQ_API_KEY;
  return typeof val === 'string' && val.trim() ? val.trim() : '';
}

function splitCleanParagraphs(rawText) {
  return String(rawText || '')
    .split(/\n\s*\n+/)
    .map((p) => p.replace(/^[#*\-\s]+/, '').trim())
    .filter((p) => p.length > 20);
}

async function callGeminiExpand(apiKey, prompt, deadline) {
  for (const model of GEMINI_MODELS) {
    const remaining = deadline - Date.now();
    if (remaining <= 500) break;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    try {
      const res = await fetchWithDeadline(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              maxOutputTokens: 700,
              temperature: 0.2,
            },
          }),
        },
        Math.min(remaining, 12000)
      );

      if (!res.ok) {
        logEvent('expand', res.status, 'GEMINI_HTTP');
        if (res.status === 400 || res.status === 401 || res.status === 403) break;
        continue;
      }

      const json = await res.json();
      const parts = json?.candidates?.[0]?.content?.parts;
      const text = Array.isArray(parts)
        ? parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('').trim()
        : '';
      if (text) return text;
    } catch (err) {
      const code = err?.name === 'AbortError' ? 'GEMINI_TIMEOUT' : 'GEMINI_ERROR';
      logEvent('expand', 502, code);
    }
  }
  return '';
}

async function callGroqExpand(apiKey, prompt, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 500) return '';

  try {
    const res = await fetchWithDeadline(
      GROQ_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: GROQ_MODEL,
          max_tokens: 700,
          temperature: 0.2,
          messages: [{ role: 'user', content: prompt }],
        }),
      },
      Math.min(remaining, 12000)
    );

    if (!res.ok) {
      logEvent('expand', res.status, 'GROQ_HTTP');
      return '';
    }

    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content.trim() : '';
  } catch (err) {
    const code = err?.name === 'AbortError' ? 'GROQ_TIMEOUT' : 'GROQ_ERROR';
    logEvent('expand', 502, code);
    return '';
  }
}

async function handleExpand(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    logEvent('expand', 405, 'METHOD_NOT_ALLOWED');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkRateLimit('expand', req, res)) return;

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    logEvent('expand', status, err?.code || 'BAD_BODY');
    return sendJson(res, status, {
      success: false,
      error: status === 413 ? 'Payload too large' : 'Invalid request body',
    });
  }

  const rawId = body.id;
  const rawTitle = body.title;
  const rawText = body.text !== undefined ? body.text : body.summary;
  const rawSource = body.source;

  if (
    (rawId !== undefined && typeof rawId !== 'string') ||
    (rawTitle !== undefined && typeof rawTitle !== 'string') ||
    (rawText !== undefined && typeof rawText !== 'string') ||
    (rawSource !== undefined && typeof rawSource !== 'string')
  ) {
    return sendJson(res, 400, { success: false, error: 'Invalid input field types' });
  }

  const id = typeof rawId === 'string' ? rawId.trim().slice(0, 200) : '';
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  const text = typeof rawText === 'string' ? rawText.trim() : '';
  const source = typeof rawSource === 'string' && rawSource.trim() ? rawSource.trim().slice(0, 120) : 'Original Source';

  if (!text && !title) {
    return sendJson(res, 400, { success: false, error: 'Text or title required' });
  }
  if (title.length + text.length + source.length > EXPAND_MAX_INPUT_CHARS) {
    return sendJson(res, 400, { success: false, error: 'Input exceeds maximum length' });
  }

  const digest = crypto.createHash('sha256').update(`${id}\0${title}\0${text}`).digest('hex').slice(0, 24);
  const now = Date.now();
  const cached = expandCache.get(digest);
  if (cached && now < cached.expiresAt) {
    return sendJson(res, 200, {
      success: true,
      paragraphs: cached.paragraphs,
      source,
      cached: true,
      unavailable: false,
    });
  }

  // Natural multi-paragraph text does not need AI.
  const existingParagraphs = text
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 20);
  if (existingParagraphs.length >= 3) {
    setBoundedCache(expandCache, digest, { expiresAt: now + EXPAND_CACHE_TTL_MS, paragraphs: existingParagraphs }, EXPAND_CACHE_MAX);
    return sendJson(res, 200, {
      success: true,
      paragraphs: existingParagraphs,
      source,
      cached: false,
      unavailable: false,
    });
  }

  // Split 4+ real sentences naturally without calling AI.
  const sentences = (text.match(/[^.!?।]+[.!?।]+(?:\s+|$)/g) || (text ? [text] : [])).map((s) => s.trim()).filter(Boolean);
  if (sentences.length >= 4) {
    const p1 = sentences.slice(0, 2).join(' ').trim();
    const p2 = sentences.slice(2, 4).join(' ').trim();
    const p3 = sentences.slice(4).join(' ').trim();
    const naturalParagraphs = [p1, p2, p3].filter(Boolean);
    setBoundedCache(expandCache, digest, { expiresAt: now + EXPAND_CACHE_TTL_MS, paragraphs: naturalParagraphs }, EXPAND_CACHE_MAX);
    return sendJson(res, 200, {
      success: true,
      paragraphs: naturalParagraphs,
      source,
      cached: false,
      unavailable: false,
    });
  }

  const geminiKey = getGeminiApiKey();
  const groqKey = getGroqApiKey();

  if (geminiKey || groqKey) {
    const prompt = [
      'Structure ONLY the supplied verified news text into clear, factual paragraphs.',
      'STRICT RULES:',
      '1. Use ONLY facts explicitly stated in the Headline and Dispatch below.',
      '2. NEVER invent, infer, or add facts, quotes, numbers, names, dates, or speculation.',
      '3. Separate paragraphs with a blank line.',
      '4. If the supplied text does not contain enough facts for multiple paragraphs, return the original dispatch verbatim.',
      '',
      `[HEADLINE]: ${title}`,
      `[DISPATCH]: ${text}`,
      `[SOURCE]: ${source}`,
    ].join('\n');

    const deadline = Date.now() + EXPAND_TIMEOUT_MS;
    let aiText = '';
    if (geminiKey) {
      aiText = await callGeminiExpand(geminiKey, prompt, deadline);
    }
    if (!aiText && groqKey) {
      aiText = await callGroqExpand(groqKey, prompt, deadline);
    }

    if (aiText) {
      const paragraphs = splitCleanParagraphs(aiText);
      if (paragraphs.length >= 2) {
        setBoundedCache(expandCache, digest, { expiresAt: now + EXPAND_CACHE_TTL_MS, paragraphs }, EXPAND_CACHE_MAX);
        return sendJson(res, 200, {
          success: true,
          paragraphs,
          source,
          cached: false,
          unavailable: false,
        });
      }
    }
  }

  // Honest fallback: return supplied text only, no invented paragraphs.
  const originalParagraphs = [text || title].filter(Boolean);
  return sendJson(res, 200, {
    success: true,
    paragraphs: originalParagraphs,
    source,
    unavailable: true,
    cached: false,
  });
}

const DAILY_POLL_BANK = [
  {
    key: 'ai-classroom',
    question: {
      en: 'Should AI literacy and digital safety be a mandatory subject in schools?',
      mr: 'शाळांमध्ये AI साक्षरता आणि डिजिटल सुरक्षा हा विषय अनिवार्य असावा का?',
      hi: 'क्या स्कूलों में AI साक्षरता और डिजिटल सुरक्षा को अनिवार्य विषय बनाया जाना चाहिए?',
      es: '¿Debería ser obligatoria la alfabetización en IA y seguridad digital en las escuelas?',
      fr: 'La maîtrise de l’IA et la sécurité numérique doivent-elles être obligatoires à l’école ?',
    },
    options: [
      { id: 'a', label: { en: 'Yes, for all students', mr: 'होय, सर्व विद्यार्थ्यांसाठी', hi: 'हाँ, सभी छात्रों के लिए', es: 'Sí, para todos', fr: 'Oui, pour tous' } },
      { id: 'b', label: { en: 'Only for high school', mr: 'फक्त माध्यमिक वर्गांसाठी', hi: 'केवल उच्च कक्षाओं के लिए', es: 'Solo secundaria', fr: 'Uniquement au lycée' } },
      { id: 'c', label: { en: 'Keep it optional', mr: 'ऐच्छिक ठेवावा', hi: 'इसे वैकल्पिक रखें', es: 'Dejarlo opcional', fr: 'Garder optionnel' } },
    ],
  },
  {
    key: 'clean-energy',
    question: {
      en: 'Which clean energy source should receive the highest public investment first?',
      mr: 'कोणत्या स्वच्छ ऊर्जा स्रोतावर सर्वाधिक सार्वजनिक गुंतवणूक व्हावी?',
      hi: 'किस स्वच्छ ऊर्जा स्रोत में सबसे अधिक सार्वजनिक निवेश किया जाना चाहिए?',
      es: '¿Qué energía limpia debería recibir mayor inversión pública primero?',
      fr: 'Quelle énergie propre doit recevoir le plus d’investissements publics en priorité ?',
    },
    options: [
      { id: 'a', label: { en: 'Solar & rooftop microgrids', mr: 'सौर ऊर्जा आणि रूफटॉप ग्रीड', hi: 'सौर ऊर्जा और रूफटॉप ग्रिड', es: 'Solar y microrredes', fr: 'Solaire et microréseaux' } },
      { id: 'b', label: { en: 'Grid battery storage', mr: 'बॅटरी ऊर्जा साठवणूक', hi: 'बैटरी ऊर्जा भंडारण', es: 'Almacenamiento en baterías', fr: 'Stockage par batteries' } },
      { id: 'c', label: { en: 'Wind & hydro power', mr: 'पवन आणि जलविद्युत', hi: 'पवन और जलविद्युत', es: 'Eólica e hidroeléctrica', fr: 'Éolien et hydraulique' } },
      { id: 'd', label: { en: 'Nuclear energy', mr: 'अणुऊर्जा', hi: 'परमाणु ऊर्जा', es: 'Energía nuclear', fr: 'Énergie nucléaire' } },
    ],
  },
  {
    key: 'digital-privacy',
    question: {
      en: 'What matters most to you when choosing a news or messaging platform?',
      mr: 'बातम्या किंवा मेसेजिंग प्लॅटफॉर्म निवडताना तुम्हाला सर्वात महत्त्वाचे काय वाटते?',
      hi: 'समाचार या मैसेजिंग प्लेटफॉर्म चुनते समय आपके लिए सबसे महत्वपूर्ण क्या है?',
      es: '¿Qué es lo más importante al elegir una plataforma de noticias o mensajería?',
      fr: 'Qu’est-ce qui compte le plus lors du choix d’une plateforme d’actualités ?',
    },
    options: [
      { id: 'a', label: { en: 'Verified sources & accuracy', mr: 'सत्यापित स्रोत आणि अचूकता', hi: 'सत्यापित स्रोत और सटीकता', es: 'Fuentes verificadas', fr: 'Sources vérifiées' } },
      { id: 'b', label: { en: 'Strong user privacy', mr: 'मजबूत वापरकर्ता गोपनीयता', hi: 'मजबूत उपयोगकर्ता गोपनीयता', es: 'Privacidad sólida', fr: 'Confidentialité forte' } },
      { id: 'c', label: { en: 'Fast local & regional updates', mr: 'जलद स्थानिक व प्रादेशिक बातम्या', hi: 'तेज स्थानीय और क्षेत्रीय अपडेट', es: 'Actualizaciones locales rápidas', fr: 'Infos locales rapides' } },
    ],
  },
  {
    key: 'space-priority',
    question: {
      en: 'What should be the top focus of global space missions over the next decade?',
      mr: 'पुढील दशकात जागतिक अंतराळ मोहिमांचे मुख्य लक्ष्य काय असावे?',
      hi: 'अगले दशक में वैश्विक अंतरिक्ष अभियानों का मुख्य फोकस क्या होना चाहिए?',
      es: '¿Cuál debería ser el enfoque principal de las misiones espaciales?',
      fr: 'Quelle doit être la priorité des missions spatiales dans la décennie à venir ?',
    },
    options: [
      { id: 'a', label: { en: 'Climate & Earth monitoring satellites', mr: 'हवामान व पृथ्वी निरीक्षण उपग्रह', hi: 'जलवायु व पृथ्वी निगरानी उपग्रह', es: 'Satélites climáticos', fr: 'Satellites climatiques' } },
      { id: 'b', label: { en: 'Lunar research bases', mr: 'चंद्रावरील संशोधन मोहिमा', hi: 'चंद्र अनुसंधान आधार', es: 'Bases lunares', fr: 'Bases lunaires' } },
      { id: 'c', label: { en: 'Space debris cleanup', mr: 'अंतराळातील कचरा स्वच्छता', hi: 'अंतरिक्ष मलबे की सफाई', es: 'Limpieza espacial', fr: 'Nettoyage spatial' } },
    ],
  },
  {
    key: 'public-transport',
    question: {
      en: 'Which upgrade improves daily city life the most?',
      mr: 'शहरातील दैनंदिन जीवन सुधारण्यासाठी कोणता बदल सर्वात प्रभावी आहे?',
      hi: 'शहरी दैनिक जीवन को बेहतर बनाने में कौन सा सुधार सबसे अधिक मददगार है?',
      es: '¿Qué mejora impacta más positivamente en la vida urbana diaria?',
      fr: 'Quelle amélioration facilite le plus la vie quotidienne en ville ?',
    },
    options: [
      { id: 'a', label: { en: 'Metro & electric buses', mr: 'मेट्रो आणि इलेक्ट्रिक बस', hi: 'मेट्रो और इलेक्ट्रिक बसें', es: 'Metro y buses eléctricos', fr: 'Métro et bus électriques' } },
      { id: 'b', label: { en: 'Safer pedestrian & cycle lanes', mr: 'सुरक्षित पादचारी व सायकल मार्ग', hi: 'सुरक्षित पैदल व साइकिल पथ', es: 'Carriles peatonales', fr: 'Voies piétonnes sûres' } },
      { id: 'c', label: { en: 'Better traffic & drainage systems', mr: 'सुधारित वाहतूक व ड्रेनेज व्यवस्था', hi: 'बेहतर ट्रैफिक व जल निकासी', es: 'Mejor tráfico y drenaje', fr: 'Meilleur trafic urbain' } },
    ],
  },
  {
    key: 'health-focus',
    question: {
      en: 'Which public health area needs greater community attention today?',
      mr: 'आज कोणत्या सार्वजनिक आरोग्य क्षेत्राकडे अधिक लक्ष देण्याची गरज आहे?',
      hi: 'आज किस सार्वजनिक स्वास्थ्य क्षेत्र पर अधिक ध्यान देने की आवश्यकता है?',
      es: '¿Qué área de salud pública necesita mayor atención comunitaria hoy?',
      fr: 'Quel domaine de santé publique demande le plus d’attention aujourd’hui ?',
    },
    options: [
      { id: 'a', label: { en: 'Preventive checkups & nutrition', mr: 'प्रतिबंधात्मक तपासणी व पोषण', hi: 'निवारक जांच और पोषण', es: 'Prevención y nutrición', fr: 'Prévention et nutrition' } },
      { id: 'b', label: { en: 'Mental health support', mr: 'मानसिक आरोग्य सहाय्य', hi: 'मानसिक स्वास्थ्य सहायता', es: 'Salud mental', fr: 'Santé mentale' } },
      { id: 'c', label: { en: 'Affordable rural clinics', mr: 'परवडणारी ग्रामीण आरोग्य केंद्रे', hi: 'किफायती ग्रामीण क्लिनिक', es: 'Clínicas rurales', fr: 'Cliniques rurales' } },
    ],
  },
  {
    key: 'sports-grassroots',
    question: {
      en: 'How can countries best encourage youth participation in sports?',
      mr: 'युवकांचा खेळांमधील सहभाग वाढवण्यासाठी सर्वोत्तम मार्ग कोणता?',
      hi: 'देश युवाओं की खेलों में भागीदारी सबसे बेहतर कैसे बढ़ा सकते हैं?',
      es: '¿Cómo fomentar mejor la participación juvenil en el deporte?',
      fr: 'Comment encourager au mieux la pratique sportive chez les jeunes ?',
    },
    options: [
      { id: 'a', label: { en: 'Free local grounds & coaching', mr: 'मोफत मैदाने व प्रशिक्षण', hi: 'मुफ्त स्थानीय मैदान व कोचिंग', es: 'Campos y entrenamiento gratis', fr: 'Terrains et coaching gratuits' } },
      { id: 'b', label: { en: 'Daily sports hours in schools', mr: 'शाळांमध्ये दररोज खेळाचा तास', hi: 'स्कूलों में रोज खेल का समय', es: 'Deporte escolar diario', fr: 'Sport quotidien à l’école' } },
      { id: 'c', label: { en: 'Scholarships for athletes', mr: 'खेळाडूंसाठी शिष्यवृत्ती', hi: 'खिलाड़ियों के लिए छात्रवृत्ति', es: 'Becas deportivas', fr: 'Bourses sportives' } },
    ],
  },
  {
    key: 'work-balance',
    question: {
      en: 'Which work model do you think works best for long-term productivity?',
      mr: 'दीर्घकालीन कार्यक्षमतेसाठी कोणती कार्यपद्धती सर्वोत्तम वाटते?',
      hi: 'दीर्घकालिक उत्पादकता के लिए कौन सा कार्य मॉडल सबसे बेहतर है?',
      es: '¿Qué modelo laboral funciona mejor para la productividad a largo plazo?',
      fr: 'Quel modèle de travail fonctionne le mieux sur le long terme ?',
    },
    options: [
      { id: 'a', label: { en: 'Hybrid (office + remote)', mr: 'हायब्रिड (कार्यालय + घरून)', hi: 'हाइब्रिड (ऑफिस + रिमोट)', es: 'Híbrido', fr: 'Hybride' } },
      { id: 'b', label: { en: 'Full-time in office', mr: 'पूर्णवेळ कार्यालयात', hi: 'पूर्णकालिक ऑफिस', es: 'Presencial', fr: 'Présentiel' } },
      { id: 'c', label: { en: 'Fully remote', mr: 'पूर्णपणे रिमोट', hi: 'पूर्णतः रिमोट', es: 'Totalmente remoto', fr: 'Télétravail complet' } },
    ],
  },
];

function getKolkataDateString(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs));
  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

function hashVoterIp(req) {
  const rawIp = getClientIp(req);
  return crypto.createHash('sha256').update(`${POLL_SALT}|${rawIp}`, 'utf8').digest('hex').slice(0, 24);
}

function getTodayPollContext() {
  const dateStr = getKolkataDateString();
  const [y, m, d] = dateStr.split('-').map(Number);
  const epochDays = Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / 86400000);
  const dayIndex = ((epochDays % DAILY_POLL_BANK.length) + DAILY_POLL_BANK.length) % DAILY_POLL_BANK.length;
  const def = DAILY_POLL_BANK[dayIndex] || DAILY_POLL_BANK[0];
  const pollId = `poll-${dateStr}-${def.key}`;

  if (pollStoreMap.size > POLL_MAX_STORED_DAYS) {
    const oldestEntries = Array.from(pollStoreMap.entries()).sort((a, b) => a[1].createdAt - b[1].createdAt);
    while (oldestEntries.length > POLL_MAX_STORED_DAYS) {
      const oldest = oldestEntries.shift();
      if (oldest && oldest[0] !== pollId) pollStoreMap.delete(oldest[0]);
    }
  }

  let state = pollStoreMap.get(pollId);
  if (!state) {
    const counts = {};
    for (const opt of def.options) counts[opt.id] = 0;
    state = { counts, voterHashes: new Set(), totalVotes: 0, createdAt: Date.now() };
    pollStoreMap.set(pollId, state);
  }
  return { dateStr, pollId, def, state };
}

function buildPollPayload(ctx, voterHash) {
  const { dateStr, pollId, def, state } = ctx;
  const totalVotes = state.totalVotes;
  return {
    success: true,
    pollId,
    date: dateStr,
    question: def.question,
    options: def.options.map((opt) => {
      const votes = Number(state.counts[opt.id] || 0);
      const percentage = totalVotes > 0 ? Math.round((votes / totalVotes) * 1000) / 10 : 0;
      return {
        id: opt.id,
        label: opt.label,
        votes,
        percentage,
      };
    }),
    totalVotes,
    alreadyVoted: state.voterHashes.has(voterHash),
    storageMode: 'temporary',
    persistent: false,
  };
}

async function handlePollToday(req, res) {
  setNoStoreHeaders(res);
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    logEvent('poll-today', 405, 'METHOD_NOT_ALLOWED');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkRateLimit('poll-today', req, res)) return;

  const ctx = getTodayPollContext();
  const voterHash = hashVoterIp(req);
  return sendJson(res, 200, buildPollPayload(ctx, voterHash));
}

async function handlePollVote(req, res) {
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    logEvent('poll-vote', 405, 'METHOD_NOT_ALLOWED');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkRateLimit('poll-vote', req, res)) return;

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    logEvent('poll-vote', status, err?.code || 'BAD_BODY');
    return sendJson(res, status, {
      success: false,
      error: status === 413 ? 'Payload too large' : 'Invalid request body',
    });
  }

  const requestedPollId = typeof body.pollId === 'string' ? body.pollId.trim() : '';
  const optionId = typeof body.optionId === 'string' ? body.optionId.trim() : '';
  const ctx = getTodayPollContext();

  if (!requestedPollId || requestedPollId !== ctx.pollId) {
    return sendJson(res, 400, { success: false, error: 'Invalid or expired pollId' });
  }
  if (!optionId || !ctx.def.options.some((opt) => opt.id === optionId)) {
    return sendJson(res, 400, { success: false, error: 'Invalid poll option' });
  }

  const voterHash = hashVoterIp(req);
  if (ctx.state.voterHashes.has(voterHash)) {
    return sendJson(res, 200, {
      ...buildPollPayload(ctx, voterHash),
      alreadyVoted: true,
      duplicate: true,
    });
  }

  if (ctx.state.voterHashes.size < 50000) {
    ctx.state.voterHashes.add(voterHash);
  }
  ctx.state.counts[optionId] = (ctx.state.counts[optionId] || 0) + 1;
  ctx.state.totalVotes += 1;

  return sendJson(res, 200, {
    ...buildPollPayload(ctx, voterHash),
    alreadyVoted: true,
    votedOptionId: optionId,
  });
}

function getEnvTrimmed(names) {
  for (const name of names) {
    const val = process.env[name];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

async function callGeminiChat(apiKey, userPrompt, deadline) {
  for (const model of GEMINI_MODELS) {
    const remaining = deadline - Date.now();
    if (remaining <= 500) break;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    try {
      const res = await fetchWithDeadline(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: AI_CHAT_SYSTEM_INSTRUCTION }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: { maxOutputTokens: 1024, temperature: 0.4 },
          }),
        },
        Math.min(remaining, 12000)
      );
      if (!res.ok) {
        logEvent('ai-chat', res.status, 'HTTP_ERROR', 'gemini');
        if (res.status === 400 || res.status === 401 || res.status === 403) break;
        continue;
      }
      const json = await res.json();
      const parts = json?.candidates?.[0]?.content?.parts;
      const text = Array.isArray(parts)
        ? parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('').trim()
        : '';
      if (text) return text;
    } catch (err) {
      logEvent('ai-chat', 502, err?.name === 'AbortError' ? 'TIMEOUT' : 'FETCH_ERROR', 'gemini');
    }
  }
  return '';
}

async function callOpenAiCompatChat(provider, endpoint, model, apiKey, userPrompt, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 500) return '';
  try {
    const res = await fetchWithDeadline(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          max_tokens: 1024,
          temperature: 0.4,
          messages: [
            { role: 'system', content: AI_CHAT_SYSTEM_INSTRUCTION },
            { role: 'user', content: userPrompt },
          ],
        }),
      },
      Math.min(remaining, 10000)
    );
    if (!res.ok) {
      logEvent('ai-chat', res.status, 'HTTP_ERROR', provider);
      return '';
    }
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content.trim() : '';
  } catch (err) {
    logEvent('ai-chat', 502, err?.name === 'AbortError' ? 'TIMEOUT' : 'FETCH_ERROR', provider);
    return '';
  }
}

async function lookupWikiSnippetSafe(entity) {
  const clean = entity.replace(/[^\p{L}\p{N}\s-]/gu, ' ').trim().replace(/\s+/g, '_');
  if (!clean) return '';
  const cacheKey = clean.toLowerCase();
  const cached = wikiCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt && cached.data?.success && cached.data?.extract) {
    return `${cached.data.title || entity}: ${String(cached.data.extract).slice(0, 260)}`;
  }
  try {
    const res = await fetchWithDeadline(
      `https://${WIKI_HOST}/api/rest_v1/page/summary/${encodeURIComponent(clean)}`,
      {
        method: 'GET',
        redirect: 'manual',
        headers: { Accept: 'application/json', 'User-Agent': WIKI_USER_AGENT },
      },
      2500
    );
    if (!res.ok) return '';
    const data = await res.json();
    if (typeof data?.extract === 'string' && data.extract.trim()) {
      return `${String(data.title || entity).trim()}: ${data.extract.trim().slice(0, 260)}`;
    }
  } catch {
    // Optional context enrichment; ignore failures safely
  }
  return '';
}

async function handleAiChat(req, res) {
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    logEvent('ai-chat', 405, 'METHOD_NOT_ALLOWED');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkRateLimit('ai-chat', req, res)) return;

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    logEvent('ai-chat', status, err?.code || 'BAD_BODY');
    return sendJson(res, status, {
      success: false,
      error: status === 413 ? 'Payload too large' : 'Invalid request body',
    });
  }

  const rawText = body.prompt !== undefined ? body.prompt : body.message;
  if (typeof rawText !== 'string') {
    return sendJson(res, 400, { success: false, error: 'Valid message text is required' });
  }
  let userPrompt = rawText.trim();
  if (!userPrompt) {
    return sendJson(res, 400, { success: false, error: 'Message cannot be empty' });
  }
  if (userPrompt.length > AI_CHAT_MAX_CHARS) {
    return sendJson(res, 400, { success: false, error: 'Message exceeds maximum length' });
  }

  const wikiEntity = typeof body.wikiEntity === 'string' ? body.wikiEntity.trim().slice(0, 120) : '';

  const providers = [
    { name: 'gemini', key: getEnvTrimmed(['GEMINI_API_KEY', 'GEMINI_API_KEY_1']) },
    { name: 'groq', key: getEnvTrimmed(['GROQ_API_KEY']), endpoint: GROQ_ENDPOINT, model: GROQ_MODEL },
    { name: 'mistral', key: getEnvTrimmed(['MISTRAL_API_KEY']), endpoint: MISTRAL_ENDPOINT, model: MISTRAL_MODEL },
    { name: 'openrouter', key: getEnvTrimmed(['OPENROUTER_API_KEY']), endpoint: OPENROUTER_ENDPOINT, model: OPENROUTER_MODEL },
    { name: 'grok', key: getEnvTrimmed(['XAI_API_KEY', 'GROK_API_KEY']), endpoint: XAI_ENDPOINT, model: XAI_MODEL },
  ].filter((p) => Boolean(p.key));

  if (providers.length === 0) {
    logEvent('ai-chat', 503, 'NO_PROVIDER', 'none');
    return sendJson(res, 503, {
      success: false,
      unavailable: true,
      error: 'AI service is not configured.',
    });
  }

  const startMs = Date.now();
  const deadline = startMs + AI_CHAT_TIMEOUT_MS;

  if (wikiEntity) {
    const wikiSnippet = await lookupWikiSnippetSafe(wikiEntity);
    if (wikiSnippet) {
      userPrompt += `\n\n[WIKIPEDIA BACKGROUND FOR "${wikiEntity}"]:\n${wikiSnippet}`;
    }
  }

  for (const p of providers) {
    if (Date.now() >= deadline - 500) break;
    const text = p.name === 'gemini'
      ? await callGeminiChat(p.key, userPrompt, deadline)
      : await callOpenAiCompatChat(p.name, p.endpoint, p.model, p.key, userPrompt, deadline);
    if (text) {
      return sendJson(res, 200, {
        success: true,
        text,
        latency: Date.now() - startMs,
      });
    }
  }

  logEvent('ai-chat', 502, 'ALL_FAILED', 'all');
  return sendJson(res, 502, {
    success: false,
    unavailable: true,
    error: 'AI service is temporarily unavailable.',
  });
}

export default async function handler(req, res) {
  try {
    const type = getQueryParam(req, 'type').trim().toLowerCase();
    if (type === 'wiki') return await handleWiki(req, res);
    if (type === 'click') return await handleClick(req, res);
    if (type === 'expand') return await handleExpand(req, res);
    if (type === 'poll-today') return await handlePollToday(req, res);
    if (type === 'poll-vote') return await handlePollVote(req, res);
    if (type === 'ai-chat') return await handleAiChat(req, res);

    logEvent('unknown', 404, 'UNKNOWN_TYPE');
    return sendJson(res, 404, { success: false, error: 'Not found' });
  } catch {
    logEvent('extra', 500, 'UNHANDLED');
    return sendJson(res, 500, { success: false, error: 'Request failed' });
  }
};
