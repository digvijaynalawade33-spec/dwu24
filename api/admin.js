import crypto from 'node:crypto';

const TOKEN_TTL_SECONDS = 12 * 60 * 60; // Maximum 12 hours
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX_FAILURES = 5;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_RATE_LIMIT_ENTRIES = 1000;

const failedLoginAttempts = new Map();

function setAdminSecurityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
}

function sendJson(res, statusCode, payload) {
  setAdminSecurityHeaders(res);
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

function getEnvSecrets() {
  const adminPassword = typeof process.env.ADMIN_PASSWORD === 'string'
    ? process.env.ADMIN_PASSWORD.trim()
    : '';
  const sessionSecret = typeof process.env.ADMIN_SESSION_SECRET === 'string'
    ? process.env.ADMIN_SESSION_SECRET.trim()
    : '';
  if (!adminPassword || !sessionSecret) {
    return null;
  }
  return { adminPassword, sessionSecret };
}

function timingSafeEqualString(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function signToken(secret) {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + TOKEN_TTL_SECONDS;
  const payload = {
    role: 'admin',
    iat: nowSec,
    exp: expSec,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', secret)
    .update(payloadB64, 'utf8')
    .digest('base64url');
  return {
    token: `${payloadB64}.${sigB64}`,
    expiresAt: expSec * 1000,
    expiresIn: TOKEN_TTL_SECONDS,
  };
}

function verifyToken(token, secret) {
  if (typeof token !== 'string' || !token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  const expectedSigB64 = crypto
    .createHmac('sha256', secret)
    .update(payloadB64, 'utf8')
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSigB64, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return false;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return false;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return false;
  }

  if (!payload || typeof payload !== 'object') return false;
  if (payload.role !== 'admin') return false;
  if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') return false;
  if (!Number.isFinite(payload.iat) || !Number.isFinite(payload.exp)) return false;

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.exp <= nowSec) return false;
  if (payload.iat > nowSec + 60) return false;
  if (payload.exp - payload.iat > TOKEN_TTL_SECONDS) return false;
  return true;
}

function extractBearerToken(req) {
  const raw = req.headers?.authorization || req.headers?.Authorization;
  if (typeof raw !== 'string') return '';
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : '';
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

function pruneRateLimitStore(now) {
  if (failedLoginAttempts.size < MAX_RATE_LIMIT_ENTRIES) return;
  for (const [ip, entry] of failedLoginAttempts.entries()) {
    if (now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
      failedLoginAttempts.delete(ip);
    }
  }
  if (failedLoginAttempts.size >= MAX_RATE_LIMIT_ENTRIES) {
    const oldestKey = failedLoginAttempts.keys().next().value;
    if (oldestKey !== undefined) failedLoginAttempts.delete(oldestKey);
  }
}

function checkLoginRateLimit(ip) {
  const now = Date.now();
  const entry = failedLoginAttempts.get(ip);
  if (!entry) return { allowed: true, retryAfterSec: 0 };
  if (now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
    failedLoginAttempts.delete(ip);
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= RATE_LIMIT_MAX_FAILURES) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.windowStart + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordFailedLogin(ip) {
  const now = Date.now();
  pruneRateLimitStore(now);
  const entry = failedLoginAttempts.get(ip);
  if (!entry || now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
    failedLoginAttempts.set(ip, { count: 1, windowStart: now });
  } else {
    entry.count += 1;
  }
}

function clearFailedLogin(ip) {
  failedLoginAttempts.delete(ip);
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

function resolveAdminRoute(req) {
  let pathname = '';
  let queryPath = '';
  try {
    const url = new URL(req.url || '/', 'https://dwu24.vercel.app');
    pathname = url.pathname || '';
    queryPath = url.searchParams.get('path') || '';
  } catch {
    pathname = String(req.url || '').split('?')[0];
  }

  if (!queryPath && req.query && req.query.path !== undefined) {
    queryPath = Array.isArray(req.query.path) ? req.query.path.join('/') : String(req.query.path);
  }

  let route = '';
  if (pathname.startsWith('/api/admin/')) {
    route = pathname.slice('/api/admin/'.length);
  } else if (pathname === '/api/admin' || pathname === '/api/admin.js') {
    route = queryPath;
  } else {
    route = queryPath;
  }

  try {
    route = decodeURIComponent(route);
  } catch {
    return '__invalid__';
  }

  return route.replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
}

function sendUnavailableAction(res, includeAutoFixFields = false) {
  const message = 'This admin action is available in Preview backend only.';
  const payload = {
    success: false,
    available: false,
    deployment: 'live',
    serverless: true,
    error: message,
    message,
  };
  if (includeAutoFixFields) {
    payload.fixedItems = [];
    payload.unfixedItems = [
      {
        bug: 'Backend Auto-Fix',
        reason: message,
        action: 'Run Auto-Fix in Preview backend.',
      },
    ];
    payload.needsKeyItems = [];
  }
  sendJson(res, 501, payload);
}

export default async function handler(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  const route = resolveAdminRoute(req);

  const secrets = getEnvSecrets();
  if (!secrets) {
    sendJson(res, 503, {
      success: false,
      error: 'Admin authentication is not configured.',
    });
    return;
  }

  // Public (unauthenticated) endpoint: POST /api/admin/login only
  if (route === 'login') {
    if (method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { success: false, error: 'Method not allowed.' });
      return;
    }

    const clientIp = getClientIp(req);
    const limit = checkLoginRateLimit(clientIp);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      sendJson(res, 429, {
        success: false,
        error: 'Too many failed login attempts. Please try again later.',
      });
      return;
    }

    const body = await readJsonBody(req);
    const suppliedPassword = body && typeof body.password === 'string' ? body.password : '';
    if (!suppliedPassword || !timingSafeEqualString(suppliedPassword, secrets.adminPassword)) {
      recordFailedLogin(clientIp);
      sendJson(res, 401, {
        success: false,
        error: 'Invalid admin credentials.',
      });
      return;
    }

    clearFailedLogin(clientIp);
    const issued = signToken(secrets.sessionSecret);
    sendJson(res, 200, {
      success: true,
      token: issued.token,
      expiresAt: issued.expiresAt,
      expiresIn: issued.expiresIn,
      deployment: 'live',
      authenticated: true,
    });
    return;
  }

  // All other /api/admin/* endpoints require a valid signed Bearer token
  const token = extractBearerToken(req);
  if (!token || !verifyToken(token, secrets.sessionSecret)) {
    sendJson(res, 401, {
      success: false,
      error: 'Admin authentication required.',
    });
    return;
  }

  if (route === 'metrics') {
    if (method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { success: false, error: 'Method not allowed.' });
      return;
    }
    sendJson(res, 200, {
      success: true,
      deployment: 'live',
      authenticated: true,
      serverless: true,
      stateAvailable: false,
      message: 'Live serverless deployment: preview in-memory metrics and feature state are unavailable.',
      activeRssCount: null,
      visitsToday: null,
      aiWorkLogs: [],
      providerStatus: [],
      aiConfig: {},
      rssFetchAudit: {},
      customRssFeeds: [],
      topCountries: [],
      topNewsRead: [],
      alerts: [
        {
          severity: 'info',
          message: 'Authenticated on live serverless deployment. In-memory metrics, bug history, AI config, and RSS mutations are available in Preview backend only.',
        },
      ],
      magnetMetrics: {
        date: new Date().toISOString().slice(0, 10),
        googleCrawlsToday: null,
        aiApiCallsToday: null,
        creatorKitsUsedToday: null,
        sharesToday: null,
      },
    });
    return;
  }

  if (route === 'bugs') {
    if (method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { success: false, error: 'Method not allowed.' });
      return;
    }
    sendJson(res, 200, {
      success: true,
      deployment: 'live',
      authenticated: true,
      serverless: true,
      stateAvailable: false,
      bugs: null,
      message: 'Live serverless deployment: preview in-memory bug state is unavailable.',
    });
    return;
  }

  if (route === 'bugs/fix' || route === 'ai-config' || route === 'rss-add') {
    if (method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { success: false, error: 'Method not allowed.' });
      return;
    }
    sendUnavailableAction(res, false);
    return;
  }

  if (route === 'auto-fix') {
    if (method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { success: false, error: 'Method not allowed.' });
      return;
    }
    sendUnavailableAction(res, true);
    return;
  }

  sendJson(res, 404, {
    success: false,
    error: 'Admin endpoint not found.',
  });
}
