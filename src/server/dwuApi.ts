// DWU24 Unified Backend API - For BOTH Vite Preview & Express Production
// Live Model Auto-Discovery + 1-Hour Caching + Modern Dec 2026 Fallbacks
// Zero SafeFetch / Zero Browser CORS / Real Latency & Status

import fs from 'fs';
import path from 'path';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';


// FIRST DATA ORDER: Fastest Google News Search RSS first -> BBC -> NDTV/Wires -> Global -> Tech/Business -> Local & YouTube RSS
export const ALL_67_RSS_FEEDS: string[] = [
  // Tier 1: Google News Search RSS (Fastest, <10s real arrivals)
  'https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en',
  'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=BREAKING+OR+Earthquake+OR+Election&hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=India+News&hl=en-IN&gl=IN&ceid=IN:en',
  'https://news.google.com/rss/search?q=Maharashtra+OR+Pune+OR+Mumbai+OR+Kolhapur+OR+Sangli&hl=en-IN&gl=IN&ceid=IN:en',
  'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/headlines/section/topic/SPORTS?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=H-1B+OR+USCIS+OR+Visa&hl=en&gl=US&ceid=US:en',
  // Tier 2: BBC & NDTV & Global Wires
  'https://feeds.bbci.co.uk/news/world/rss.xml',
  'https://feeds.bbci.co.uk/news/technology/rss.xml',
  'https://feeds.bbci.co.uk/sport/rss.xml',
  'https://feeds.feedburner.com/ndtvnews-topstories',
  'https://feeds.feedburner.com/ndtvnews-india-news',
  'https://www.aljazeera.com/xml/rss/all.xml',
  'https://rss.dw.com/rdf/rss-en-all',
  'https://www.france24.com/en/rss',
  'https://feeds.skynews.com/feeds/rss/world.xml',
  'https://rss.nytimes.com/services/xml/rss/nyt/World.xml',
  // Tier 3: National, Tech, Business
  'https://timesofindia.indiatimes.com/rssfeedstopstories.cms',
  'https://www.hindustantimes.com/feeds/rss/india-news/rssfeed.xml',
  'https://www.indiatoday.in/rss/home',
  'https://www.thehindu.com/news/national/feeder/default.rss',
  'https://techcrunch.com/feed/',
  'https://www.wired.com/feed/rss',
  'https://www.theverge.com/rss/index.xml',
  'https://economictimes.indiatimes.com/rssfeedstopstories.cms',
  'https://www.cnbc.com/id/100003114/device/rss/rss.html',
  'https://www.forbes.com/business/feed/',
  'https://www.livemint.com/rss/news',
  // Tier 4: Regional Marathi / Local Search RSS
  'https://news.google.com/rss/search?q=Satara+OR+Karad+OR+Vita+OR+Khanapur&hl=en-IN&gl=IN&ceid=IN:en'
];

export const BACKUP_GOOGLE_RSS_FEEDS: string[] = [
  'https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en',
  'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/headlines/section/topic/SPORTS?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=Maharashtra&hl=en-IN&gl=IN&ceid=IN:en'
];

// Public News YouTube RSS Feeds (safe Atom feeds)
export const YOUTUBE_RSS_FEEDS: string[] = [
  'https://www.youtube.com/feeds/videos.xml?channel_id=UC16niRr50-MSBwiO3YDb3RA', // BBC News
  'https://www.youtube.com/feeds/videos.xml?channel_id=UCNye-wNBqNL5ZzHSJj3l8Bg'  // Al Jazeera English
];

interface RssCacheData {
  news: any[];
  fetchedAt: number;
  total: number;
  stats: Record<string, { count: number; lastTime: string }>;
}

export interface LivePoolStats {
  livePoolCount: number;
  breakingCount: number;
  sourceCount: number;
  countryCount: number;
}

export function computeLivePoolStats(items: any[], now = Date.now()): LivePoolStats {
  const list = Array.isArray(items) ? items : [];
  const sourceSet = new Set<string>();
  const countrySet = new Set<string>();
  let breakingCount = 0;

  for (const item of list) {
    const src = String(item?.source || '').trim().toLowerCase();
    if (src) sourceSet.add(src);
    const cty = String(item?.country || '').trim().toLowerCase();
    if (cty && cty !== 'global' && cty !== 'all' && cty !== 'all world') {
      countrySet.add(cty);
    }
    const pub = Number(item?.pubDate || 0);
    const hasValidPubDate = Number.isFinite(pub) && pub > 0 && pub <= now + MAX_FUTURE_NEWS_SKEW_MS;
    const ageMin = hasValidPubDate ? Math.max(0, (now - pub) / 60000) : Infinity;
    const headline = String(item?.title?.en || item?.title || '').toLowerCase();
    const isBreakingKeywords = /\b(breaking|earthquake|election result|tsunami|emergency|red alert|cyclone|attack|ceasefire)\b/i.test(headline);
    if (hasValidPubDate && ageMin <= 60 && (Boolean(item?.isBreaking) || isBreakingKeywords)) {
      breakingCount += 1;
    }
  }

  return {
    livePoolCount: list.length,
    breakingCount,
    sourceCount: sourceSet.size,
    countryCount: countrySet.size,
  };
}

let rssCache: RssCacheData | null = null;
const RSS_CACHE_TTL = 60 * 1000; // 60 seconds (DWU24 FIRST Fresh Magnet)
const firstSeenMap = new Map<string, number>();
let rssRetryTimer: any = null;
let lastSitemapPingAt = 0;

// Real Daily Magnet Engine Counters (resets cleanly on UTC day rollover, NEVER fake)
let magnetDateStr = new Date().toISOString().slice(0, 10);
let googleCrawlsToday = 0;
let aiApiCallsToday = 0;
let creatorKitsUsedToday = 0;
let sharesToday = 0;

function ensureMagnetDay() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== magnetDateStr) {
    magnetDateStr = today;
    googleCrawlsToday = 0;
    aiApiCallsToday = 0;
    creatorKitsUsedToday = 0;
    sharesToday = 0;
  }
}

function getMagnetMetricsSnapshot() {
  ensureMagnetDay();
  return {
    date: magnetDateStr,
    googleCrawlsToday,
    aiApiCallsToday,
    creatorKitsUsedToday,
    sharesToday
  };
}
let consecutiveRssFailures = 0;
let usingBackupRss = false;
const workerStartedAt = Date.now();
let lastWorkingAiProvider = '';
let lastAiChainFailed = false;
let lastAiChainError = '';
let lastAiLatencyMs = 0;
let lastTranslateFailed = false;
let lastSitemapError = '';
let lastRssDurationMs = 0;
let aiLastWork: { timeTs: number; task: string; provider: string; model: string } | null = null;
let lastAiAutoEnhanceAt = 0;
const aiAutoEnhancedKeys = new Set<string>();

interface BackendBugEntry {
  id: string;
  ts: number;
  time: string;
  bug: string;
  where: string;
  severity: 'red' | 'yellow';
  status: string;
  suggestion: string;
  resolved?: boolean;
}
const backendBugReports: BackendBugEntry[] = [];

function recordBackendBug(
  idKey: string,
  bug: string,
  where: string,
  severity: 'red' | 'yellow',
  status: string,
  suggestion: string
) {
  const nowTs = Date.now();
  const existingIdx = backendBugReports.findIndex(b => b.id === idKey && !b.resolved);
  const entry: BackendBugEntry = {
    id: idKey,
    ts: nowTs,
    time: new Date(nowTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    bug,
    where,
    severity,
    status,
    suggestion,
    resolved: false
  };
  if (existingIdx >= 0) {
    backendBugReports[existingIdx] = entry;
  } else {
    backendBugReports.unshift(entry);
    if (backendBugReports.length > 30) backendBugReports.pop();
  }
}

function resolveBackendBug(idKey: string) {
  for (const b of backendBugReports) {
    if (b.id === idKey && !b.resolved) {
      b.resolved = true;
      b.status = `Resolved (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
    }
  }
}

function normalizeHeadlineKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/\s+-\s+[a-z0-9 .&|'-]{2,40}$/i, '')
    .replace(/[^a-z0-9\u0900-\u097F\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const DEDUPE_STOPWORDS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'after', 'amid', 'says', 'will', 'has', 'have', 'are', 'was', 'new', 'news', 'live', 'update']);

function getTitleTokens(normTitle: string): Set<string> {
  const words = normTitle.split(' ').filter(w => w.length >= 3 && !DEDUPE_STOPWORDS.has(w));
  return new Set(words);
}

function computeTitleSimilarity(tokensA: Set<string>, tokensB: Set<string>): number {
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let intersection = 0;
  for (const w of tokensA) {
    if (tokensB.has(w)) intersection++;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function getTrustScore30(sourceName: string, sourcesCount = 1): number {
  const s = (sourceName || '').toLowerCase();
  let base = 18;
  if (/(reuters|ap news|associated press|afp|pti|ani|press trust)/i.test(s)) base = 30;
  else if (/(pib|gov|ministry|uscis|who|united nations|nasa|isro|rbi|supreme court)/i.test(s)) base = 30;
  else if (/(bbc|al jazeera|dw|france 24|sky news|npr|dd news)/i.test(s)) base = 27;
  else if (/(ndtv|times of india|the hindu|hindustan times|india today|nyt|cnbc|techcrunch|wired|verge|forbes|livemint|economic times)/i.test(s)) base = 24;
  return Math.min(30, base + Math.max(0, sourcesCount - 1) * 2);
}

function computeSmartRankScoreServer(item: any): number {
  const now = Date.now();
  const hasValidPubDate = typeof item?.pubDate === 'number' && Number.isFinite(item.pubDate) && item.pubDate > 0;
  const ageMin = hasValidPubDate ? Math.max(0, (now - item.pubDate) / 60000) : Infinity;
  const freshness = hasValidPubDate ? Math.max(0, 50 * Math.exp(-ageMin / 360)) : 0; // 50% weight
  const trust = getTrustScore30(item?.source || '', Number(item?.sourcesCount || item?.sourcesList?.length || 1)); // 30% weight
  const locScore = item?.isLocal ? 20 : (String(item?.country || '').toLowerCase() === 'india' ? 14 : 8); // 20% weight
  const headlineLower = String(item?.title?.en || '').toLowerCase();
  const isBreakingKeywords = /\b(breaking|earthquake|election result|tsunami|emergency|red alert|cyclone|attack|ceasefire)\b/i.test(headlineLower);
  const breakingBoost = (hasValidPubDate && isBreakingKeywords && ageMin <= 60) ? 100 : 0; // Top for 1 hour
  return Math.round((freshness + trust + locScore + breakingBoost) * 100) / 100;
}

function getCleanConfirmedSourcesServer(item: any): string[] {
  const rawList: string[] = Array.isArray(item?.sourcesList) && item.sourcesList.length > 0
    ? item.sourcesList
    : [String(item?.source || 'Verified Source')];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of rawList) {
    const clean = String(s || '').replace(/\s*\(\d+\)\s*$/, '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out.length > 0 ? out : ['Verified Source'];
}

function computeSourceScoreServer(item: any): {
  sourceScore: number;
  sourceScoreBreakdown: string;
  sourceTrustStatus: 'High Trust' | 'Check Source';
  confirmedSources: string[];
} {
  const confirmedSources = getCleanConfirmedSourcesServer(item);
  const sourcesCount = confirmedSources.length;
  const allSourcesText = confirmedSources.join(' ').toLowerCase();

  // 1. Sources Count weight (max 30)
  const sourcesPts = sourcesCount >= 4 ? 30 : sourcesCount === 3 ? 25 : sourcesCount === 2 ? 20 : 10;

  // 2. Freshness weight (max 20)
  const hasValidPubDate = typeof item?.pubDate === 'number' && Number.isFinite(item.pubDate) && item.pubDate > 0;
  const ageHours = hasValidPubDate ? Math.max(0, (Date.now() - item.pubDate) / 3600000) : Infinity;
  const freshnessPts = !hasValidPubDate ? 0 : ageHours <= 6 ? 20 : ageHours <= 24 ? 15 : ageHours <= 48 ? 10 : 5;

  // 3. Official / Trusted Source weight (max 30)
  let officialPts = 10;
  let officialLabel = '';
  if (/(reuters|ap news|associated press|afp|pti|ani|press trust|pib|gov|ministry|uscis|who|united nations|nasa|isro|rbi|supreme court|court|official)/i.test(allSourcesText)) {
    officialPts = 30;
    officialLabel = 'Official';
  } else if (/(bbc|al jazeera|dw|france 24|sky news|npr|dd news|ndtv|times of india|\btoi\b|the hindu|hindustan times|india today|indian express|nyt|washington post|cnbc|techcrunch|wired|verge|forbes|livemint|economic times|bloomberg)/i.test(allSourcesText)) {
    officialPts = sourcesCount >= 2 ? 25 : 20;
    officialLabel = 'Trusted Media';
  }

  // 4. Verified source link weight (max 20)
  const hasRealLink = Boolean(item?.link && item.link !== '#');
  const verifiedPts = hasRealLink ? 20 : 10;

  // Never fake 100 (real cap 98)
  const sourceScore = Math.min(98, sourcesPts + freshnessPts + officialPts + verifiedPts);

  const parts: string[] = [`${sourcesCount} ${sourcesCount === 1 ? 'Source' : 'Sources'}`];
  if (officialLabel) parts.push(officialLabel);
  if (freshnessPts >= 15) parts.push('Fresh');
  if (parts.length === 1) parts.push(hasRealLink ? 'Verified' : 'Unlinked');
  const sourceScoreBreakdown = `${parts.join(' + ')} = ${sourceScore}`;

  return {
    sourceScore,
    sourceScoreBreakdown,
    sourceTrustStatus: sourceScore >= 90 ? 'High Trust' : 'Check Source',
    confirmedSources
  };
}

function extractRealFactCheckServer(item: any): {
  status: 'True' | 'False' | 'Half True' | 'Not Checked Yet';
  label: string;
  evidence: string;
  checked: boolean;
} {
  const title = String(item?.title?.en || item?.title || '').trim();
  const summary = String(item?.summary?.en || item?.summary || '').trim();
  const fullStory = String(item?.fullStory?.en || item?.fullStory || '').trim();
  const combined = `${title}. ${summary}. ${fullStory}`.trim();

  const findSentence = (rx: RegExp): string => {
    const sentences = combined.split(/(?<=[.?!।])\s+/);
    const match = sentences.find(s => rx.test(s));
    return (match || title).trim().slice(0, 220);
  };

  const falseRx = /\b(fact[- ]?check[:\s-]*(?:false|fake|hoax|baseless|misleading)|pib fact check.*?(?:fake|false|misleading|baseless)|claim is false|claims? (?:are|is) false|fake news alert|debunked|fabricated claim|hoax|doctored|morphed|digitally altered|falsely claimed|false claim)\b/i;
  if (falseRx.test(combined)) {
    return {
      status: 'False',
      label: '❌ False',
      evidence: findSentence(falseRx),
      checked: true
    };
  }

  const halfRx = /\b(half[- ]?true|partly true|partially true|misleading claim|out of context|lacks context|missing context|needs context|exaggerated claim)\b/i;
  if (halfRx.test(combined)) {
    return {
      status: 'Half True',
      label: '⚠️ Half True',
      evidence: findSentence(halfRx),
      checked: true
    };
  }

  const trueRx = /\b(fact[- ]?check[:\s-]*true|claim is true|confirmed true|verified true|pib fact check.*?true|officially confirmed|official confirmation|govt confirms|government confirms|supreme court rules|ministry confirms|uscis confirms)\b/i;
  if (trueRx.test(combined)) {
    return {
      status: 'True',
      label: '✅ True',
      evidence: findSentence(trueRx),
      checked: true
    };
  }

  return {
    status: 'Not Checked Yet',
    label: 'Not Checked Yet',
    evidence: '',
    checked: false
  };
}

async function pingSearchEnginesSitemap(): Promise<void> {
  const now = Date.now();
  if (now - lastSitemapPingAt < 30 * 1000) return;
  lastSitemapPingAt = now;
  const targets = [
    'https://www.google.com/ping?sitemap=https://dwu24.vercel.app/sitemap.xml',
    'https://www.bing.com/ping?sitemap=https://dwu24.vercel.app/sitemap.xml'
  ];
  await Promise.allSettled(
    targets.map(url =>
      fetchWithTimeout(url, { method: 'GET' }, 4000).catch(() => null)
    )
  );
}

// -------------------------------------------------------------
// MODEL AUTO-DISCOVERY CACHE (1-Hour TTL)
// -------------------------------------------------------------
const MODEL_CACHE_TTL = 60 * 60 * 1000; // 1 hour
interface ModelCacheEntry {
  models: string[];
  fetchedAt: number;
}
const modelsCache: Record<string, ModelCacheEntry> = {};

// Mistral Rate Limit Tracker & Background Auto-Retry (Single auto-retry per 429 window)
let mistralRateLimitUntil = 0;
let mistralAutoRetryTimer: any = null;
let mistralLastWorkingResult: { model: string; latency: number } | null = null;
let mistralRetryExhausted = false;

// Voyage 401 Key Invalid Auto-Disable Tracker (stops repeated 401 loops until key updated or manual Test All)
let voyageDisabledKeyHash = '';
let voyageLastErrorMsg = '';

// CoArena 401/403 Auto-Disable Tracker (stops repeated 403 WAF/endpoint blocks until key/endpoint updated or manual Test All)
let coarenaDisabledKeyHash = '';

// Cloud environment detection for Ollama (expected offline in cloud)
function isCloudEnvironment(): boolean {
  if (process.env.OLLAMA_HOST) return false;
  return Boolean(
    process.env.K_SERVICE ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GAE_ENV ||
    process.env.CLOUD_RUN_JOB ||
    process.env.FLY_APP_NAME ||
    process.env.RENDER
  );
}

function scheduleMistralAutoRetry(key: string) {
  if (mistralAutoRetryTimer || mistralRetryExhausted) return;
  mistralAutoRetryTimer = setTimeout(async () => {
    mistralAutoRetryTimer = null;
    try {
      const start = Date.now();
      const res = await fetchWithTimeout('https://api.mistral.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
          model: 'mistral-small-latest',
          messages: [{ role: 'user', content: 'Ping' }]
        })
      }, 10000);

      if (res.ok) {
        mistralLastWorkingResult = { model: 'mistral-small-latest', latency: Date.now() - start };
        mistralRateLimitUntil = 0;
        mistralRetryExhausted = false;
      } else if (res.status === 429) {
        mistralRateLimitUntil = Date.now() + 60000;
        mistralRetryExhausted = true;
      }
    } catch {
      // handled silently in auto-retry state
    }
  }, 60000);
}

// Resolve API Keys from process.env merged with manualKeys
export function resolveKey(name: string, manualKeys?: Record<string, string>): string {
  if (manualKeys) {
    if (typeof manualKeys[name] === 'string' && manualKeys[name].trim()) {
      return manualKeys[name].trim();
    }
    if (name === 'CoArena') {
      const cKey = manualKeys['CoArena Key'] || manualKeys['coarenaKey'];
      if (cKey && typeof cKey === 'string' && cKey.trim()) return cKey.trim();
    }
  }
  const upper = name.toUpperCase();
  const candidates: string[] = [
    `${upper}_API_KEY`,
    `${name}_API_KEY`
  ];
  if (name === 'Gemini') candidates.push('GEMINI_API_KEY_1');
  if (name === 'GitHub') candidates.push('GITHUB_MODELS_API_KEY');
  if (name === 'Grok') candidates.push('XAI_API_KEY', 'GROK_API_KEY');
  if (name === 'Bedrock') candidates.push('AWS_BEARER_TOKEN_BEDROCK', 'BEDROCK_API_KEY');
  for (const c of candidates) {
    const val = process.env[c];
    if (val && typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

// Resolve Cloudflare Account ID from env or manualKeys
export function resolveCloudflareAccountId(manualKeys?: Record<string, string>): string {
  const direct = manualKeys?.cloudflareAccountId ||
                 manualKeys?.CloudflareAccountId ||
                 manualKeys?.CLOUDFLARE_ACCOUNT_ID ||
                 manualKeys?.cloudflare_account_id ||
                 manualKeys?.['Cloudflare Account ID'] ||
                 manualKeys?.['cloudflare-account-id'];
  if (direct && typeof direct === 'string' && direct.trim()) {
    return direct.trim();
  }

  // Check if manualKeys.Cloudflare contains a combined key like "accountId:apiKey" or "apiKey:accountId"
  const cfKey = manualKeys?.Cloudflare || manualKeys?.cloudflare;
  if (cfKey && typeof cfKey === 'string' && cfKey.includes(':')) {
    const parts = cfKey.split(':').map(s => s.trim()).filter(Boolean);
    const hex32 = parts.find(p => /^[a-f0-9]{32}$/i.test(p));
    if (hex32) return hex32;
    if (parts.length >= 2) return parts[0];
  }

  const candidates = [
    'CLOUDFLARE_ACCOUNT_ID',
    'CF_ACCOUNT_ID',
    'CLOUDFLARE_ACC_ID'
  ];
  for (const c of candidates) {
    const val = process.env[c];
    if (val && typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

// Resolve CoArena custom endpoint from env or manualKeys
export function resolveCoArenaEndpoint(manualKeys?: Record<string, string>): string {
  const direct = manualKeys?.coarenaEndpoint ||
                 manualKeys?.CoArenaEndpoint ||
                 manualKeys?.coarena_endpoint ||
                 manualKeys?.COARENA_ENDPOINT ||
                 manualKeys?.['CoArena Endpoint'] ||
                 manualKeys?.['coarena-endpoint'];
  if (direct && typeof direct === 'string' && direct.trim()) {
    return direct.trim();
  }
  const envCandidates = ['COARENA_ENDPOINT'];
  for (const c of envCandidates) {
    const val = process.env[c];
    if (val && typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}



// Fetch with AbortController timeout
async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 10000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    return response;
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

// Safe JSON parser that handles plain text like "OK", HTML, and malformed strings
function safeParseJson(text: string): any {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed === 'OK' || trimmed.startsWith('<')) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

// Generic model auto-discovery with 1-hour cache and safe fallback
async function getLiveModels(
  provider: string,
  fetchFn: () => Promise<string[]>,
  fallbacks: string[]
): Promise<string[]> {
  const cached = modelsCache[provider];
  const now = Date.now();
  if (cached && (now - cached.fetchedAt < MODEL_CACHE_TTL) && cached.models.length > 0) {
    return cached.models;
  }

  try {
    const live = await fetchFn();
    if (live && live.length > 0) {
      modelsCache[provider] = { models: live, fetchedAt: now };
      return live;
    }
  } catch {
    // Gracefully fall back to curated provider models on /models discovery error
  }

  modelsCache[provider] = { models: fallbacks, fetchedAt: now };
  return fallbacks;
}

function decodeHtmlEntities(str: string): string {
  if (!str) return '';
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;|&#x0*27;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return code > 0 && code < 1114111 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return code > 0 && code < 1114111 ? String.fromCodePoint(code) : '';
    });
}

// Clean XML / HTML text completely (handles entity-encoded Google News HTML like &lt;a href=...&gt;)
function cleanXmlText(str: string): string {
  if (!str) return '';
  let out = String(str).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  // Decode entities BEFORE stripping tags so &lt;a href="..."&gt; is stripped cleanly
  out = decodeHtmlEntities(out);
  out = decodeHtmlEntities(out);
  out = out
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/<[^>]*$/g, ' ')
    .replace(/\b(?:href|target|rel|oc|style|class)=["'][^"']*["']/gi, ' ');
  out = decodeHtmlEntities(out)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return out;
}

// Convert HTML paragraphs (<p>, <br>, <div>) into clean \n\n paragraphs for newspaper reading
function cleanXmlParagraphs(str: string): string {
  if (!str) return '';
  let out = String(str).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  out = decodeHtmlEntities(out);
  out = decodeHtmlEntities(out);
  out = out
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(?:p|div|section|article|h[1-6]|li)>/gi, '\n\n')
    .replace(/<br\s*[\/]?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/<[^>]*$/g, ' ')
    .replace(/\b(?:href|target|rel|oc|style|class)=["'][^"']*["']/gi, ' ');
  out = decodeHtmlEntities(out)
    .replace(/<[^>]*>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
  return out;
}

function extractImage(itemXml: string): { url: string; isReal: boolean } {
  // Extract image ONLY from RSS: media:content -> media:thumbnail -> enclosure -> description img tag
  const mediaContent = itemXml.match(/<media:content[^>]+url=["']([^"']+)["']/i);
  if (mediaContent && mediaContent[1] && mediaContent[1].startsWith('http')) {
    return { url: mediaContent[1].trim(), isReal: true };
  }
  const mediaThumb = itemXml.match(/<media:thumbnail[^>]+url=["']([^"']+)["']/i);
  if (mediaThumb && mediaThumb[1] && mediaThumb[1].startsWith('http')) {
    return { url: mediaThumb[1].trim(), isReal: true };
  }
  const enclosure = itemXml.match(/<enclosure[^>]+url=["']([^"']+)["']/i);
  if (enclosure && enclosure[1] && enclosure[1].startsWith('http')) {
    return { url: enclosure[1].trim(), isReal: true };
  }
  const img = itemXml.match(/<img[^>]+src=["']([^"']+)["']/i) || decodeHtmlEntities(itemXml).match(/<img[^>]+src=["']([^"']+)["']/i);
  if (img && img[1] && img[1].startsWith('http')) {
    return { url: img[1].trim(), isReal: true };
  }
  // Zero fake illustrations / fake Unsplash photos - honest empty fallback
  return { url: '', isReal: false };
}

function extractVideo(itemXml: string): string {
  const mediaVideo = itemXml.match(/<media:content[^>]+type=["']video\/[^"']+["'][^>]+url=["']([^"']+)["']/i) ||
                     itemXml.match(/<media:content[^>]+url=["']([^"']+)["'][^>]+type=["']video\/[^"']+["']/i);
  if (mediaVideo && mediaVideo[1] && mediaVideo[1].startsWith('http')) {
    return mediaVideo[1].trim();
  }
  const enclosureVideo = itemXml.match(/<enclosure[^>]+type=["']video\/[^"']+["'][^>]+url=["']([^"']+)["']/i) ||
                         itemXml.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]+type=["']video\/[^"']+["']/i);
  if (enclosureVideo && enclosureVideo[1] && enclosureVideo[1].startsWith('http')) {
    return enclosureVideo[1].trim();
  }
  return '';
}

function extractAuthor(itemXml: string): string {
  const dcCreator = (itemXml.match(/<dc:creator[\s>]([\s\S]*?)<\/dc:creator>/i) || [])[1];
  if (dcCreator) {
    const cleaned = cleanXmlText(dcCreator);
    if (cleaned) return cleaned;
  }
  const authorTag = (itemXml.match(/<author[\s>]([\s\S]*?)<\/author>/i) || [])[1];
  if (authorTag) {
    const nameMatch = (authorTag.match(/<name[\s>]([\s\S]*?)<\/name>/i) || [])[1];
    const cleaned = cleanXmlText(nameMatch || authorTag);
    if (cleaned) return cleaned;
  }
  return '';
}

let rssIdSeq = 0;

const COUNTRY_SIGNALS: Array<{ country: string; exactRx?: RegExp; rx: RegExp }> = [
  { country: 'USA', exactRx: /\b(?:US|U\.S\.A?\.?|USA)\b/, rx: /\b(?:united states|america|american|new york|nyc|manhattan|brooklyn|washington|los angeles|san francisco|california|texas|florida|chicago|boston|seattle|atlanta|miami|houston|dallas|white house|pentagon|wall street|new england)\b/i },
  { country: 'India', rx: /\b(?:india|indian|bharat|new delhi|delhi|mumbai|maharashtra|pune|kolhapur|bengaluru|bangalore|chennai|hyderabad|kolkata|ahmedabad|jaipur|lucknow|patna|kerala|tamil nadu|karnataka|gujarat|rajasthan|punjab|haryana|uttar pradesh|madhya pradesh|west bengal|odisha|assam|bihar|jharkhand|chhattisgarh|uttarakhand|himachal|jammu|kashmir|goa|manchar|ambegaon|sangli|satara|nagpur|nashik|thane|surat|indore|bhopal|chandigarh|kochi)\b|भारत|महाराष्ट्र|मुंबई|पुणे|कोल्हापूर/i },
  { country: 'UK', exactRx: /\b(?:UK|U\.K\.)\b/, rx: /\b(?:united kingdom|britain|british|england|scotland|wales|london|manchester|liverpool)\b/i },
  { country: 'Ukraine', rx: /\b(?:ukraine|ukrainian|kyiv|kiev|kharkiv|odesa|odessa)\b/i },
  { country: 'Russia', rx: /\b(?:russia|russian|moscow|kremlin|siberia)\b/i },
  { country: 'Israel', rx: /\b(?:israel|israeli|jerusalem|tel aviv|haifa)\b/i },
  { country: 'Palestine', rx: /\b(?:palestine|palestinian|gaza|west bank|ramallah|rafah)\b/i },
  { country: 'China', rx: /\b(?:china|chinese|beijing|shanghai|shenzhen|hong kong)\b/i },
  { country: 'Japan', rx: /\b(?:japan|japanese|tokyo|osaka|kyoto)\b/i },
  { country: 'Pakistan', rx: /\b(?:pakistan|pakistani|islamabad|karachi|lahore|rawalpindi|peshawar)\b/i },
  { country: 'Bangladesh', rx: /\b(?:bangladesh|bangladeshi|dhaka|chittagong)\b/i },
  { country: 'Nepal', rx: /\b(?:nepal|nepali|nepalese|kathmandu|pokhara)\b/i },
  { country: 'Sri Lanka', rx: /\b(?:sri lanka|sri lankan|colombo|kandy)\b/i },
  { country: 'Australia', rx: /\b(?:australia|australian|sydney|melbourne|canberra|brisbane|perth)\b/i },
  { country: 'Canada', rx: /\b(?:canada|canadian|toronto|ottawa|vancouver|montreal)\b/i },
  { country: 'Germany', rx: /\b(?:germany|german|berlin|munich|frankfurt|hamburg)\b/i },
  { country: 'France', rx: /\b(?:france|french|paris|lyon|marseille)\b/i },
  { country: 'Italy', rx: /\b(?:italy|italian|rome|milan|venice|naples)\b/i },
  { country: 'Spain', rx: /\b(?:spain|spanish|madrid|barcelona|seville)\b/i },
  { country: 'Brazil', rx: /\b(?:brazil|brazilian|brasilia|rio de janeiro|sao paulo)\b/i },
  { country: 'South Korea', rx: /\b(?:south korea|south korean|korean|seoul|busan)\b/i },
  { country: 'Iran', rx: /\b(?:iran|iranian|tehran|isfahan)\b/i },
  { country: 'Iraq', rx: /\b(?:iraq|iraqi|baghdad|basra)\b/i },
  { country: 'Turkey', rx: /\b(?:turkey|turkish|ankara|istanbul|turkiye|türkiye)\b/i },
  { country: 'UAE', exactRx: /\b(?:UAE|U\.A\.E\.)\b/, rx: /\b(?:united arab emirates|dubai|abu dhabi|sharjah|emirates)\b/i },
  { country: 'Saudi Arabia', rx: /\b(?:saudi arabia|saudi|riyadh|jeddah|mecca|medina)\b/i },
  { country: 'Qatar', rx: /\b(?:qatar|qatari|doha)\b/i },
  { country: 'Afghanistan', rx: /\b(?:afghanistan|afghan|kabul|kandahar)\b/i },
  { country: 'Myanmar', rx: /\b(?:myanmar|burma|burmese|yangon|naypyidaw)\b/i },
  { country: 'Thailand', rx: /\b(?:thailand|thai|bangkok|phuket)\b/i },
  { country: 'Indonesia', rx: /\b(?:indonesia|indonesian|jakarta|bali)\b/i },
  { country: 'Malaysia', rx: /\b(?:malaysia|malaysian|kuala lumpur|penang)\b/i },
  { country: 'Singapore', rx: /\b(?:singapore|singaporean)\b/i },
  { country: 'South Africa', rx: /\b(?:south africa|south african|johannesburg|cape town|pretoria)\b/i },
  { country: 'Nigeria', rx: /\b(?:nigeria|nigerian|lagos|abuja)\b/i },
  { country: 'Kenya', rx: /\b(?:kenya|kenyan|nairobi|mombasa)\b/i },
  { country: 'Egypt', rx: /\b(?:egypt|egyptian|cairo|alexandria)\b/i },
  { country: 'Mexico', rx: /\b(?:mexico|mexican|mexico city|tijuana|cancun)\b/i },
  { country: 'Argentina', rx: /\b(?:argentina|argentine|buenos aires)\b/i }
];

const COUNTRY_FLAGS: Record<string, string> = {
  India: '🇮🇳', USA: '🇺🇸', UK: '🇬🇧', Ukraine: '🇺🇦', Russia: '🇷🇺',
  Israel: '🇮🇱', Palestine: '🇵🇸', China: '🇨🇳', Japan: '🇯🇵', Pakistan: '🇵🇰',
  Bangladesh: '🇧🇩', Nepal: '🇳🇵', 'Sri Lanka': '🇱🇰', Australia: '🇦🇺', Canada: '🇨🇦',
  Germany: '🇩🇪', France: '🇫🇷', Italy: '🇮🇹', Spain: '🇪🇸', Brazil: '🇧🇷',
  'South Korea': '🇰🇷', Iran: '🇮🇷', Iraq: '🇮🇶', Turkey: '🇹🇷', UAE: '🇦🇪',
  'Saudi Arabia': '🇸🇦', Qatar: '🇶🇦', Afghanistan: '🇦🇫', Myanmar: '🇲🇲', Thailand: '🇹🇭',
  Indonesia: '🇮🇩', Malaysia: '🇲🇾', Singapore: '🇸🇬', 'South Africa': '🇿🇦', Nigeria: '🇳🇬',
  Kenya: '🇰🇪', Egypt: '🇪🇬', Mexico: '🇲🇽', Argentina: '🇦🇷', World: '🌍'
};

function stripPublisherFromText(text: string, source: string): string {
  let out = String(text || '').replace(/\s+(?:-|–|—|\|)\s+[^-–—|]{2,60}$/, ' ').trim();
  if (source && source.length > 2) {
    const esc = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`(^|[^\\w])${esc}(?=$|[^\\w])`, 'gi'), '$1 ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

function findEarliestCountry(text: string): string {
  if (!text) return '';
  let bestCountry = '';
  let bestIdx = Infinity;
  for (const entry of COUNTRY_SIGNALS) {
    if (entry.exactRx) {
      const em = entry.exactRx.exec(text);
      if (em && em.index < bestIdx) {
        bestIdx = em.index;
        bestCountry = entry.country;
      }
    }
    const m = entry.rx.exec(text);
    if (m && m.index < bestIdx) {
      bestIdx = m.index;
      bestCountry = entry.country;
    }
  }
  return bestCountry;
}

function detectCountryFromItem(title: string, summary: string, source: string): string {
  const titleMatch = findEarliestCountry(stripPublisherFromText(title, source));
  if (titleMatch) return titleMatch;
  const summaryMatch = findEarliestCountry(stripPublisherFromText(summary, source));
  if (summaryMatch) return summaryMatch;
  return 'World';
}

const BLOCKED_SPAM_DOMAINS_RX = /(?:zigwheels\.com|bikedekho\.com|cardekho\.com|carwale\.com|91mobiles\.com|justdial\.com|magicbricks\.com|olx\.in|quikr\.com|\b(?:zigwheels|bikedekho|cardekho|carwale|91mobiles|justdial|magicbricks|quikr)\b|\bolx\b)/i;
const COMMERCIAL_TITLE_RX = /(?:\bon[\s-]+road\s+prices?\b|\bex[\s-]+showroom\s+prices?\b|\bprice\s+in\s+[a-z][a-z\s,.-]{1,35}\b20\d{2}\b|\bemi\s+calculator\b|\b(?:buy|sell)\s+(?:used|second[\s-]+hand|new)?\s*(?:cars?|bikes?|scooters?|mobiles?|phones?|flats?|apartments?|plots?|property|properties)\b.*\b(?:in|online|near)\b|\b(?:flats?|apartments?|houses?|plots?|villas?|property|properties|1\s*bhk|2\s*bhk|3\s*bhk|commercial\s+space)\s+(?:for\s+(?:sale|rent|lease)|in\s+[a-z]))/i;

function isCommercialSpamItem(title: any, summary: any, urlOrDomain: any, source: any): boolean {
  if (BLOCKED_SPAM_DOMAINS_RX.test(`${urlOrDomain || ''} ${source || ''}`)) return true;
  if (COMMERCIAL_TITLE_RX.test(String(title || '')) || COMMERCIAL_TITLE_RX.test(String(summary || ''))) return true;
  return false;
}

function isValidNewsHeadline(title: any): boolean {
  const t = String(title || '').trim();
  if (!t || t.length < 12) return false;
  if (/^https?:\/\//i.test(t)) return false;
  return true;
}

// Parse RSS XML item or Atom entry
const MAX_LIVE_NEWS_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_NEWS_SKEW_MS = 6 * 60 * 60 * 1000;

function normalizeLivePubDate(raw: string, now = Date.now()): number {
  if (!raw) return 0;
  const ms = new Date(raw).getTime();
  if (!Number.isFinite(ms) || ms < 946684800000 || ms > now + MAX_FUTURE_NEWS_SKEW_MS) return 0;
  return ms;
}

function isWithinLiveFreshnessWindow(pubDate: number, now = Date.now()): boolean {
  if (!Number.isFinite(pubDate) || pubDate <= 0) return true;
  if (pubDate > now + MAX_FUTURE_NEWS_SKEW_MS) return false;
  return now - pubDate <= MAX_LIVE_NEWS_AGE_MS;
}

function classifyNewsCategory(title: string, summary: string, feedCategory: string, country: string): string {
  const head = String(title || '').toLowerCase();
  const body = `${head} ${String(summary || '').toLowerCase()}`;
  const isForeignWarOrDiplomacy = /\b(gaza|israel|hamas|hezbollah|ukraine|russia|kyiv|moscow|nato|pentagon|un security council|united nations|airstrike|airstrikes|missile strike|shelling|ceasefire|frontline|battlefield|military offensive|troops|invasion|war crimes)\b/i.test(body);
  const hasForeignPrimaryPlace = /\b(gaza|israel|hamas|ukraine|russia|kyiv|moscow|white house|u\.s\. president|us president|donald trump|joe biden|kamala harris|u\.s\. election|us election|congressional|senate|pentagon|uk election|britain|london|paris|france|berlin|germany|beijing|china|tokyo|japan|iran|tehran|iraq|syria|lebanon|yemen|sudan|myanmar|european union|united nations|un chief)\b/i.test(head);
  const hasIndianPlaceOrInst = /\b(india|indian|bharat|new delhi|delhi|east delhi|mumbai|maharashtra|pune|kolhapur|sangli|satara|karad|thane|nagpur|nashik|bengaluru|bangalore|kanakapura|chennai|hyderabad|vijayawada|kolkata|ahmedabad|surat|jaipur|lucknow|patna|indore|bhopal|chandigarh|kochi|kerala|tamil nadu|karnataka|telangana|andhra pradesh|gujarat|rajasthan|punjab|haryana|uttar pradesh|madhya pradesh|west bengal|odisha|assam|bihar|jharkhand|chhattisgarh|uttarakhand|himachal|jammu|kashmir|goa|lok sabha|rajya sabha|modi|rbi|sebi|isro|supreme court of india|high court)\b|भारत|महाराष्ट्र|मुंबई|पुणे|कोल्हापूर|सांगली|दिल्ली/i.test(head)
    || (country === 'India' && !hasForeignPrimaryPlace && !isForeignWarOrDiplomacy);

  // 1. Sports
  if (/\b(cricket|ipl|bcci|icc|odi|t20|test match|virat kohli|rohit sharma|kohli|dhoni|bumrah|sachin|football|soccer|fifa|premier league|champions league|la liga|tennis|wimbledon|grand slam|us open|french open|australian open|badminton|hockey|kabaddi|volleyball|basketball|nba|f1|formula 1|olympics|olympic|paralympic|wicket|wickets|century|half-century|innings|runs scored|hat-trick|goalscorer|tournament|semi-final|final match|world cup|championship)\b/i.test(body)) {
    return 'Sports';
  }
  // 2. Crime (exclude war/military conflict)
  if (!isForeignWarOrDiplomacy && /\b(murder|murdered|homicide|dacoity|robbery|robbed|looted|burglary|kidnap|kidnapped|abducted|rape|sexual assault|arrest|arrested|police|fir|chargesheet|charge sheet|court sentence|convicted|sentenced|jailed|jail term|fraud case|scam|cyber fraud|extortion|body found|dead body|corpse|gunshot|gun shot|shot dead|stabbed|spine injury|mysterious death|unnatural death|deaths in|killed in attack|shooting incident|accused|suspect|detained by police|smuggling|drug bust)\b/i.test(body)) {
    return 'Crime';
  }
  // 3. Politics
  if (/\b(lok sabha|rajya sabha|parliament|election|elections|simultaneous elections|one nation one election|bjp|congress|youth congress|aap|tmc|dmk|shiv sena|ncp|jdu|tdp|minister|chief minister|prime minister|cabinet|jpc|parliamentary panel|joint parliamentary committee|amendment bill|bill passed|bill tabled|waqf bill|finance bill|government policy|political party|ruling party|opposition party|party leader|party workers|manifesto|poll campaign|polling|assembly polls|by-poll|senate|white house|u\.s\. president|us president|democrats|republicans|mp|mla)\b/i.test(body)) {
    return 'Politics';
  }
  // 4. Economy
  if (/\b(rbi|reserve bank|sensex|nifty|bse|nse|stock market|share market|bond market|market rally|market crash|bank loan|home loan|loan fraud|interest rate|repo rate|inflation|cpi|wpi|gdp|union budget|state budget|fiscal deficit|tax|income tax|gst|tariff|customs duty|earnings|quarterly profit|net profit|revenue|ipo|rupee|dollar|crude oil|gold price|silver price|economic growth|recession|federal reserve|imf|world bank)\b/i.test(body)) {
    return 'Economy';
  }
  // 5. Tech
  if (/\b(artificial intelligence|ai|openai|gemini|chatgpt|machine learning|software|smartphone|iphone|android|pixel|samsung|startup|start-up|semiconductor|chipmaker|nvidia|cybersecurity|data breach|app launch|cloud computing|robotics|5g|6g|tech company|technology company)\b/i.test(head) || /\b(mou with .{0,30}(tech|software|ai|semiconductor|chip)|artificial intelligence|ai model|smartphone launch|software update)\b/i.test(body)) {
    return 'Tech';
  }
  // 6. Existing secondary categories
  if (/\b(nasa|isro|spacex|spacecraft|rocket launch|satellite|astronaut|asteroid|black hole|quantum|scientific study|researchers discover|scientists find|climate study)\b/i.test(body)) {
    return 'Science';
  }
  if (/\b(weather|imd|mausam|heavy rain|rainfall|monsoon|cyclone|storm|heatwave|cold wave|thunderstorm|hailstorm|flood alert|red alert|orange alert|yellow alert|fog warning|temperature drops|aqi)\b/i.test(body)) {
    return 'Weather';
  }
  if (/\b(bollywood|hollywood|box office|movie release|film release|trailer|actor|actress|singer|concert|album|netflix|oscar|grammy|bigg boss|celebrity)\b/i.test(body)) {
    return 'Entertainment';
  }
  if (/\b(hospital|health ministry|vaccine|virus|outbreak|disease|cancer|diabetes|heart attack|who warns|medical|doctor|surgery|mental health)\b/i.test(body)) {
    return 'Health';
  }
  if (/\b(exam|neet|jee|upsc|mpsc|board exam|university|college|school|admission|scholarship|result declared|syllabus|education policy)\b/i.test(body)) {
    return 'Education';
  }
  if (/\b(horoscope|rashifal|astrology|zodiac|mercury retrograde|eclipse prediction)\b/i.test(body)) {
    return 'Astrology';
  }
  if (/\b(recruitment|vacancy|vacancies|hiring|job opening|layoff|layoffs|campus placement|sarkari naukri)\b/i.test(body)) {
    return 'Jobs';
  }
  if (/\b(farmer|farmers|msp|crop|kharif|rabi|kisan|agriculture|mandi|onion price|sugarcane|cotton price)\b/i.test(body)) {
    return 'Farmer';
  }
  if (/\b(ev launch|electric car|suv launch|car launch|motorcycle|maruti|tata motors|mahindra|hyundai|tesla|automobile|auto sector)\b/i.test(body)) {
    return 'Auto';
  }
  if (feedCategory === 'Local' && hasIndianPlaceOrInst) {
    return 'Local';
  }
  // 7. India (main event/place is India, not foreign diplomacy/war)
  if (hasIndianPlaceOrInst && !hasForeignPrimaryPlace && !isForeignWarOrDiplomacy) {
    return 'India';
  }
  if (feedCategory && feedCategory !== 'World' && feedCategory !== 'Local' && !hasForeignPrimaryPlace) {
    return feedCategory;
  }
  // 8. World = last fallback
  return 'World';
}

const CL_STOPWORDS = new Set([
  'the', 'a', 'an', 'in', 'on', 'at', 'to', 'for', 'of', 'by', 'with', 'from', 'as', 'is', 'are', 'was', 'were',
  'be', 'been', 'has', 'have', 'had', 'will', 'would', 'shall', 'should', 'may', 'might', 'can', 'could', 'do',
  'does', 'did', 'this', 'that', 'these', 'those', 'it', 'its', 'into', 'over', 'after', 'before', 'during',
  'under', 'about', 'amid', 'new', 'today', 'latest', 'report', 'reports', 'reported', 'news', 'breaking',
  'live', 'update', 'updates', 'say', 'says', 'said', 'tell', 'tells', 'told', 'via', 'and', 'or', 'but', 'not',
  'up', 'out', 'all', 'more', 'most', 'now', 'here', 'what', 'why', 'how', 'who', 'when', 'where', 'just',
  'day', 'days', 'week', 'month', 'year', 'years', 'time', 'first', 'last', 'back', 'also', 'than', 'then',
  'their', 'there', 'they', 'his', 'her', 'our', 'your', 'him', 'she', 'he', 'we', 'us', 'who', 'which'
]);

const CL_WORD_NUMS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  ten: '10', eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15', sixteen: '16',
  seventeen: '17', eighteen: '18', nineteen: '19', twenty: '20', thirty: '30', forty: '40', fifty: '50',
  sixty: '60', seventy: '70', eighty: '80', ninety: '90'
};

const CL_SYNONYMS: Record<string, string> = {
  beat: 'win', beats: 'win', beaten: 'win', defeat: 'win', defeats: 'win', defeated: 'win',
  win: 'win', wins: 'win', won: 'win', clinch: 'win', clinches: 'win', clinched: 'win',
  victory: 'win', triumph: 'win', triumphs: 'win',
  kill: 'death', kills: 'death', killed: 'death', dead: 'death', die: 'death', dies: 'death',
  died: 'death', death: 'death', deaths: 'death', fatality: 'death', fatalities: 'death',
  versus: 'vs', against: 'vs', vs: 'vs'
};

const CL_MAJOR_PLACES = new Set([
  'india', 'usa', 'us', 'america', 'uk', 'britain', 'england', 'china', 'russia', 'ukraine', 'israel', 'gaza',
  'palestine', 'iran', 'iraq', 'syria', 'lebanon', 'yemen', 'pakistan', 'afghanistan', 'bangladesh', 'nepal',
  'srilanka', 'myanmar', 'australia', 'japan', 'korea', 'taiwan', 'france', 'germany', 'italy', 'spain',
  'canada', 'mexico', 'brazil', 'africa', 'delhi', 'mumbai', 'bengaluru', 'bangalore', 'hyderabad', 'chennai',
  'kolkata', 'pune', 'ahmedabad', 'jaipur', 'lucknow', 'patna', 'bhopal', 'indore', 'surat', 'nagpur',
  'sangli', 'kolhapur', 'satara', 'thane', 'nashik', 'vijayawada', 'kanakapura', 'kerala', 'maharashtra',
  'gujarat', 'karnataka', 'tamilnadu', 'london', 'paris', 'berlin', 'moscow', 'kyiv', 'beijing', 'tokyo',
  'washington', 'york', 'california', 'texas', 'dubai', 'tehran', 'jerusalem'
]);

const CL_SPORTS_TEAMS = new Set([
  'india', 'australia', 'pakistan', 'england', 'southafrica', 'newzealand', 'srilanka', 'bangladesh',
  'afghanistan', 'westindies', 'ireland', 'zimbabwe', 'netherlands', 'scotland', 'nepal',
  'mumbaiindians', 'csk', 'rcb', 'kkr', 'srh', 'dc', 'rr', 'pbks', 'lsg', 'gt', 'usa', 'brazil',
  'argentina', 'france', 'germany', 'spain', 'portugal', 'italy'
]);

const CL_PUB_PRIORITY = new Map<string, number>([
  ['reuters', 3], ['associated press', 3], ['ap', 3], ['afp', 3], ['bbc', 3], ['al jazeera', 3],
  ['the hindu', 3], ['indian express', 3], ['the guardian', 3], ['new york times', 3], ['washington post', 3],
  ['ndtv', 2], ['times of india', 2], ['hindustan times', 2], ['cnn', 2], ['dw', 2], ['pti', 2], ['ani', 2],
  ['loksatta', 2], ['maharashtra times', 2], ['sakal', 2], ['cnbc', 2], ['bloomberg', 2], ['financial times', 2]
]);

const CL_WIRE_RX = /\b(?:via|by|source|inputs\s+from|credit)?\s*(pti|ani|ians|reuters|afp|associated\s+press|\bap\b)\b/i;
const CL_NUMBER_UNITS = new Set(['wicket', 'run', 'goal', 'death', 'injured', 'hurt', 'arrested', 'crore', 'lakh', 'million', 'billion', 'percent', 'year', 'seat', 'vote']);

interface ClFeatures {
  idx: number;
  item: any;
  rawTitle: string;
  cleanTitle: string;
  rawSummary: string;
  titleNormStr: string;
  tokens: string[];
  tokenSet: Set<string>;
  numbers: Set<string>;
  scaledNumbers: Set<string>;
  unitNumbers: Map<string, string>;
  sumTokenSet: Set<string>;
  entities: Set<string>;
  places: Set<string>;
  teams: Set<string>;
  subtype: string;
  category: string;
  pubDate: number;
  url: string;
  displaySource: string;
  normSource: string;
  wireTag: string;
  hasRealImg: boolean;
  pubPriority: number;
  summaryQuality: number;
  rawSources: string[];
}

function clHashFnv1a(str: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function clCleanTitle(raw: string): string {
  let s = String(raw || '').replace(/【entity-[^¦]+¦canonical_name=([^】]+)】/g, '$1').trim();
  s = s.replace(/^[A-Za-z][A-Za-z0-9 .&'-]{1,28}:\s+/, '');
  s = s.replace(/\s+(?:[-–—|•]+)\s+[A-Za-z0-9 .&'()/-]{2,40}$/, '');
  s = s.replace(/\s+\bvia\s+[A-Za-z0-9 .&'-]{2,30}$/i, '');
  return s.trim();
}

function clNormPublisher(raw: string): string {
  const s = String(raw || '')
    .replace(/【entity-[^¦]+¦canonical_name=([^】]+)】/g, '$1')
    .replace(/\s*\(\d+\)\s*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(news|india|tv|digital|online|com|in|org|net|desk|world|live|english|bureau)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s === 'associated press') return 'ap';
  return s || 'unknown';
}

function clGetDisplayPublisher(raw: string): string {
  return String(raw || '')
    .replace(/【entity-[^¦]+¦canonical_name=([^】]+)】/g, '$1')
    .replace(/\s*\(\d+\)\s*$/, '')
    .trim() || 'Verified Source';
}

function clDetectWireTag(rawTitle: string, rawSummary: string, rawSource: string): string {
  const combined = `${rawSource || ''} ${rawTitle || ''} ${String(rawSummary || '').slice(0, 220)}`;
  const explicit = combined.match(/\((pti|ani|ians|reuters|afp|ap)\)|(?:^|\s)(pti|ani|ians)\s*[-:–—]|(?:via|inputs\s+from|courtesy)\s+(pti|ani|ians|reuters|afp|ap|associated\s+press)/i);
  if (!explicit) return '';
  const tag = (explicit[1] || explicit[2] || explicit[3] || '').toLowerCase().trim();
  return tag === 'associated press' ? 'ap' : tag;
}

function clStemToken(tok: string): string {
  if (tok.length > 4 && tok.endsWith('ies')) return tok.slice(0, -3) + 'y';
  if (tok.length > 4 && /(ches|shes|xes|zes)$/.test(tok)) return tok.slice(0, -2);
  if (tok.length > 3 && tok.endsWith('s') && !tok.endsWith('ss') && tok !== 'series' && tok !== 'news' && tok !== 'us' && tok !== 'vs') {
    return tok.slice(0, -1);
  }
  return tok;
}

function clTokenize(text: string) {
  let s = String(text || '').toLowerCase();
  s = s.replace(/【entity-[^¦]+¦canonical_name=([^】]+)】/g, '$1');
  s = s.replace(/(\d+)\s*[-–]\s*([a-z]+)/g, '$1 $2');
  s = s.replace(/([a-z]+)\s*[-–]\s*([a-z]+)/g, '$1 $2');
  s = s.replace(/[^a-z0-9.\u0900-\u097F\s]/g, ' ');
  const raw = s.split(/\s+/).filter(Boolean);
  const tokens: string[] = [];
  const numbers = new Set<string>();
  const scaledNumbers = new Set<string>();
  const unitNumbers = new Map<string, string>();

  for (let i = 0; i < raw.length; i++) {
    let w = raw[i];
    if (CL_WORD_NUMS[w] !== undefined) w = CL_WORD_NUMS[w];
    if (CL_SYNONYMS[w] !== undefined) {
      w = CL_SYNONYMS[w];
      if (!w) continue;
    }
    if (/^\d+(?:\.\d+)?$/.test(w)) {
      numbers.add(w);
      const nextRaw = raw[i + 1] || '';
      const next = clStemToken(CL_SYNONYMS[nextRaw] || nextRaw);
      if (next === 'crore' || next === 'lakh' || next === 'million' || next === 'billion' || next === 'thousand') {
        scaledNumbers.add(`${w}_${next}`);
      }
      if (CL_NUMBER_UNITS.has(next)) {
        unitNumbers.set(next, w);
      } else {
        const prevRaw = raw[i - 1] || '';
        const prev = clStemToken(CL_SYNONYMS[prevRaw] || prevRaw);
        if (CL_NUMBER_UNITS.has(prev)) {
          unitNumbers.set(prev, w);
        }
      }
      tokens.push(w);
      continue;
    }
    if (CL_STOPWORDS.has(w)) continue;
    w = clStemToken(w);
    if (w.length < 2 && !/^\d+$/.test(w)) continue;
    if (CL_STOPWORDS.has(w)) continue;
    tokens.push(w);
  }
  return { tokens, tokenSet: new Set(tokens), numbers, scaledNumbers, unitNumbers };
}

function clDetectSubtype(rawTitle: string): string {
  const s = String(rawTitle || '').toLowerCase();
  if (/\b(live\s+updates?|live\s+blog|live\s+score|ball-by-ball|minute-by-minute|as\s+it\s+happened)\b/.test(s)) return 'liveblog';
  if (/\b(announce[sd]?\s+squad|squad\s+announced|named?\s+squad|squad\s+for|picks?\s+squad|drops?\s+.{0,20}squad|injury\s+update|ruled\s+out)\b/.test(s)) return 'squad';
  if (/\b(preview|ahead of|speaks?\s+before|talks?\s+before|gearing up|likely xi|playing xi|set to face|probable xi|watch out)\b/.test(s)) return 'preview';
  if (/\b(reacts?|reaction|speaks?\s+after|post-match|press\s+conference|admits|blames|praises|lauds|slams|hails)\b/.test(s)) return 'reaction';
  if (/\b(beat|beats|defeat|defeats|defeated|win|wins|won|clinch|clinches|clinched|eliminated|qualified|crowned|champions?|final\s+over|wickets?)\b/.test(s)) return 'result';
  return 'general';
}

function clExtractEntities(origTitle: string, tokenSet: Set<string>) {
  const entities = new Set<string>();
  const places = new Set<string>();
  const teams = new Set<string>();
  const clean = clCleanTitle(origTitle);
  const words = clean.split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const bare = words[i].replace(/[^A-Za-z0-9'-]/g, '');
    if (bare.length >= 2 && /^[A-Z][a-zA-Z0-9'-]+$/.test(bare)) {
      const low = bare.toLowerCase();
      if (!CL_STOPWORDS.has(low) && !CL_SYNONYMS[low] && !CL_WORD_NUMS[low]) {
        entities.add(low);
        if (CL_MAJOR_PLACES.has(low)) places.add(low);
        if (CL_SPORTS_TEAMS.has(low)) teams.add(low);
      }
    }
  }
  for (const tok of tokenSet) {
    if (CL_MAJOR_PLACES.has(tok)) {
      entities.add(tok);
      places.add(tok);
    }
    if (CL_SPORTS_TEAMS.has(tok)) {
      teams.add(tok);
    }
  }
  return { entities, places, teams };
}

function clCompatibleCategory(catA: string, catB: string): boolean {
  if (!catA || !catB || catA === catB) return true;
  const general = new Set(['World', 'India', 'Politics', 'Crime', 'Economy', 'Local']);
  if (general.has(catA) && general.has(catB)) return true;
  const techSci = new Set(['Tech', 'Science']);
  if (techSci.has(catA) && techSci.has(catB)) return true;
  const sport = new Set(['Sports', 'Cricket']);
  if (sport.has(catA) && sport.has(catB)) return true;
  return false;
}

function clExtractFeatures(item: any, idx: number): ClFeatures {
  const rawTitle = String(item?.title?.en || item?.headline || (typeof item?.title === 'string' ? item.title : '') || '').trim();
  const rawSummary = String(item?.summary?.en || item?.summary || '').trim();
  const cleanTitle = clCleanTitle(rawTitle);
  const titleTok = clTokenize(cleanTitle);
  const sumTok = clTokenize(rawSummary.slice(0, 500));
  const { entities, places, teams } = clExtractEntities(rawTitle, titleTok.tokenSet);
  const pubDate = Number(item?.pubDate || 0);
  const validPubDate = Number.isFinite(pubDate) && pubDate > 0 ? pubDate : 0;
  const category = String(item?.category || 'World').trim();
  const url = String(item?.link || item?.url || '').trim();

  const rawSources: string[] = Array.isArray(item?.confirmedSources) && item.confirmedSources.length > 0
    ? item.confirmedSources
    : (Array.isArray(item?.sourcesList) && item.sourcesList.length > 0 ? item.sourcesList : [item?.source || 'Verified Source']);
  const displaySource = clGetDisplayPublisher(rawSources[0] || item?.source);
  const normSource = clNormPublisher(displaySource);
  const wireTag = clDetectWireTag(rawTitle, rawSummary, displaySource);

  const hasRealImg = Boolean(item?.isRealImage) || (typeof item?.image === 'string' && item.image.startsWith('https://'));
  const pubPriority = CL_PUB_PRIORITY.get(normSource) || (normSource !== 'unknown' ? 1 : 0);
  const summaryQuality = Math.min(400, rawSummary.length);

  return {
    idx,
    item,
    rawTitle,
    cleanTitle,
    rawSummary,
    titleNormStr: cleanTitle.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim(),
    tokens: titleTok.tokens,
    tokenSet: titleTok.tokenSet,
    numbers: titleTok.numbers,
    scaledNumbers: titleTok.scaledNumbers,
    unitNumbers: titleTok.unitNumbers,
    sumTokenSet: sumTok.tokenSet,
    entities,
    places,
    teams,
    subtype: clDetectSubtype(cleanTitle),
    category,
    pubDate: validPubDate,
    url,
    displaySource,
    normSource,
    wireTag,
    hasRealImg,
    pubPriority,
    summaryQuality,
    rawSources: rawSources.map(clGetDisplayPublisher),
  };
}

function clJaccard(setA: Set<string>, setB: Set<string>): number {
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  const [small, big] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const v of small) if (big.has(v)) inter++;
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function clIntersectionCount(setA: Set<string>, setB: Set<string>): number {
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  const [small, big] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const v of small) if (big.has(v)) inter++;
  return inter;
}

function clHasNumberConflict(a: ClFeatures, b: ClFeatures): boolean {
  if (a.scaledNumbers.size > 0 && b.scaledNumbers.size > 0) {
    if (clIntersectionCount(a.scaledNumbers, b.scaledNumbers) === 0) return true;
  }
  for (const [unit, valA] of a.unitNumbers.entries()) {
    const valB = b.unitNumbers.get(unit);
    if (valB !== undefined && valB !== valA) return true;
  }
  if (a.numbers.size > 0 && b.numbers.size > 0) {
    const overlap = clIntersectionCount(a.numbers, b.numbers);
    if (overlap === 0) {
      const eventNumContext = a.tokenSet.has('death') || b.tokenSet.has('death') ||
        a.tokenSet.has('fire') || b.tokenSet.has('fire') ||
        a.tokenSet.has('crash') || b.tokenSet.has('crash') ||
        a.tokenSet.has('blast') || b.tokenSet.has('blast') ||
        a.tokenSet.has('wicket') || b.tokenSet.has('wicket') ||
        a.tokenSet.has('run') || b.tokenSet.has('run') ||
        a.tokenSet.has('score') || b.tokenSet.has('score') ||
        a.tokenSet.has('crore') || b.tokenSet.has('crore') ||
        a.tokenSet.has('lakh') || b.tokenSet.has('lakh');
      if (eventNumContext) return true;
    }
  }
  return false;
}

function clMatchScore(a: ClFeatures, b: ClFeatures): number | null {
  if (a.pubDate <= 0 || b.pubDate <= 0) return null;
  const timeDiffMs = Math.abs(a.pubDate - b.pubDate);
  const isLongWindow = a.category === 'Sports' || a.category === 'Cricket' || b.category === 'Sports' || b.category === 'Cricket' || a.category === 'Politics' || b.category === 'Politics';
  const maxWindowMs = (isLongWindow ? 24 : 12) * 3600000;
  if (timeDiffMs > maxWindowMs) return null;
  if (!clCompatibleCategory(a.category, b.category)) return null;

  if (a.subtype !== 'general' && b.subtype !== 'general' && a.subtype !== b.subtype) return null;
  if (clHasNumberConflict(a, b)) return null;
  if (a.places.size > 0 && b.places.size > 0 && clIntersectionCount(a.places, b.places) === 0) return null;
  if (a.teams.size >= 2 && b.teams.size >= 2 && clIntersectionCount(a.teams, b.teams) < 2) return null;

  const sharedTokens = clIntersectionCount(a.tokenSet, b.tokenSet);
  if (sharedTokens < 2) return null;

  const jac = clJaccard(a.tokenSet, b.tokenSet);
  const cos = (a.tokenSet.size > 0 && b.tokenSet.size > 0)
    ? sharedTokens / Math.sqrt(a.tokenSet.size * b.tokenSet.size)
    : 0;
  const entInter = clIntersectionCount(a.entities, b.entities);
  const entMin = Math.min(a.entities.size, b.entities.size);
  const entScore = entMin > 0 ? entInter / entMin : 0;

  const bothHaveSummary = a.rawSummary.length >= 25 && b.rawSummary.length >= 25;
  const sumJac = bothHaveSummary ? clJaccard(a.sumTokenSet, b.sumTokenSet) : 0;

  let score = bothHaveSummary
    ? jac * 0.38 + cos * 0.22 + entScore * 0.20 + sumJac * 0.12
    : jac * 0.42 + cos * 0.26 + entScore * 0.22;

  const numOverlap = clIntersectionCount(a.numbers, b.numbers);
  if (numOverlap > 0) score += 0.10;
  if (timeDiffMs <= 3 * 3600000) score += 0.05;
  else if (timeDiffMs <= 6 * 3600000) score += 0.02;
  if (a.category === b.category) score += 0.03;

  const hasUnitMatch = (() => {
    for (const [u, v] of a.unitNumbers.entries()) {
      if (b.unitNumbers.get(u) === v) return true;
    }
    return false;
  })();

  const minThreshold = (sharedTokens >= 3 && hasUnitMatch) ? 0.40 : 0.46;
  if (score < minThreshold) return null;
  return Math.min(0.99, Math.round(score * 100) / 100);
}

function clIsSyndicatedDuplicate(member: ClFeatures, groupMembers: ClFeatures[]): boolean {
  for (const existing of groupMembers) {
    if (member.normSource === existing.normSource) return true;
    if (member.wireTag && existing.wireTag && member.wireTag === existing.wireTag) return true;
    const headJac = clJaccard(member.tokenSet, existing.tokenSet);
    const exactTitle = member.titleNormStr && member.titleNormStr === existing.titleNormStr;
    const sumJac = (member.rawSummary.length >= 30 && existing.rawSummary.length >= 30)
      ? clJaccard(member.sumTokenSet, existing.sumTokenSet)
      : 0;
    const nearCopy = exactTitle || (headJac >= 0.90 && (sumJac >= 0.85 || member.rawSummary.length < 30 || existing.rawSummary.length < 30));
    if (nearCopy && (member.wireTag || existing.wireTag || CL_WIRE_RX.test(member.rawTitle) || CL_WIRE_RX.test(existing.rawTitle))) {
      return true;
    }
  }
  return false;
}

export function applyCrossSourceClustering(items: any[]): any[] {
  if (!Array.isArray(items) || items.length === 0) return items;

  const features = items.map((it, idx) => clExtractFeatures(it, idx));
  const docFreq = new Map<string, number>();
  for (const f of features) {
    for (const tok of f.tokenSet) {
      docFreq.set(tok, (docFreq.get(tok) || 0) + 1);
    }
  }
  const maxCommonDf = Math.max(40, Math.floor(features.length * 0.12));

  const order = [...features].sort((a, b) => {
    const aHas = a.pubDate > 0 ? 1 : 0;
    const bHas = b.pubDate > 0 ? 1 : 0;
    if (bHas !== aHas) return bHas - aHas;
    if (b.pubDate !== a.pubDate) return b.pubDate - a.pubDate;
    if (b.hasRealImg !== a.hasRealImg) return (b.hasRealImg ? 1 : 0) - (a.hasRealImg ? 1 : 0);
    if (b.summaryQuality !== a.summaryQuality) return b.summaryQuality - a.summaryQuality;
    if (b.pubPriority !== a.pubPriority) return b.pubPriority - a.pubPriority;
    return a.idx - b.idx;
  });

  const clusters: Array<{ primary: ClFeatures; members: ClFeatures[]; matchScores: Map<number, number> }> = [];
  const invertedIndex = new Map<string, number[]>();

  for (const f of order) {
    if (f.pubDate <= 0) {
      clusters.push({ primary: f, members: [f], matchScores: new Map([[f.idx, 1]]) });
      continue;
    }

    const candidates = new Set<number>();
    const rareTokens: Array<{ tok: string; df: number }> = [];
    for (const tok of f.tokenSet) {
      const df = docFreq.get(tok) || 0;
      if (df <= maxCommonDf) rareTokens.push({ tok, df });
    }
    rareTokens.sort((a, b) => a.df - b.df || (a.tok < b.tok ? -1 : 1));
    const blockTokens = rareTokens.slice(0, 12).map((x) => x.tok);

    for (const tok of blockTokens) {
      const hits = invertedIndex.get(tok);
      if (!hits) continue;
      for (const cIdx of hits) {
        candidates.add(cIdx);
        if (candidates.size >= 60) break;
      }
      if (candidates.size >= 60) break;
    }

    let bestIdx = -1;
    let bestScore = -1;
    const sortedCandidates = Array.from(candidates).sort((a, b) => a - b);
    for (const cIdx of sortedCandidates) {
      const sc = clMatchScore(clusters[cIdx].primary, f);
      if (sc !== null && sc > bestScore) {
        bestScore = sc;
        bestIdx = cIdx;
      }
    }

    if (bestIdx >= 0) {
      clusters[bestIdx].members.push(f);
      clusters[bestIdx].matchScores.set(f.idx, bestScore);
    } else {
      const newIdx = clusters.length;
      clusters.push({ primary: f, members: [f], matchScores: new Map([[f.idx, 1]]) });
      for (const tok of blockTokens) {
        let arr = invertedIndex.get(tok);
        if (!arr) { arr = []; invertedIndex.set(tok, arr); }
        if (arr.length < 40) arr.push(newIdx);
      }
    }
  }

  for (const cl of clusters) {
    const members = cl.members;
    const independentAccepted: ClFeatures[] = [];
    const independentDisplay: string[] = [];
    const seenIndependentKeys = new Set<string>();

    for (const m of members) {
      if (!clIsSyndicatedDuplicate(m, independentAccepted)) {
        independentAccepted.push(m);
        if (!seenIndependentKeys.has(m.normSource)) {
          seenIndependentKeys.add(m.normSource);
          independentDisplay.push(m.displaySource);
        }
      }
    }

    for (const rs of cl.primary.rawSources) {
      const nk = clNormPublisher(rs);
      if (nk && nk !== 'unknown' && !seenIndependentKeys.has(nk)) {
        seenIndependentKeys.add(nk);
        independentDisplay.push(rs);
      }
    }

    const independentCount = independentDisplay.length;
    const isConfirmedMulti = independentCount >= 2;

    if (!isConfirmedMulti) {
      for (const m of members) {
        const ts = m.pubDate > 0 ? m.pubDate : null;
        m.item.clusterId = null;
        m.item.clusterSize = 1;
        m.item.sourceCount = 1;
        m.item.confirmedSources = [m.displaySource];
        m.item.isClusterPrimary = true;
        m.item.clusterFirstReportedAt = ts;
        m.item.clusterLatestUpdateAt = ts;
        m.item.clusterSources = [{
          source: m.displaySource,
          title: m.rawTitle,
          url: m.url,
          publishedAt: ts,
          category: m.category
        }];
        m.item.clusterMatchConfidence = null;
      }
      continue;
    }

    const primary = cl.primary;
    const validDates = members.map((m) => m.pubDate).filter((d) => d > 0);
    const firstReportedAt = validDates.length > 0 ? Math.min(...validDates) : null;
    const latestUpdateAt = validDates.length > 0 ? Math.max(...validDates) : null;
    const dateKey = firstReportedAt ? new Date(firstReportedAt).toISOString().slice(0, 10) : 'undated';
    const topToks = Array.from(primary.tokenSet).sort().slice(0, 6).join('-');
    const clusterId = `cl-${clHashFnv1a(`${dateKey}|${primary.category}|${topToks}|${primary.titleNormStr.slice(0, 40)}`)}`;

    const clusterSources = [...members]
      .sort((a, b) => (b.pubDate - a.pubDate) || (a.displaySource < b.displaySource ? -1 : 1))
      .slice(0, 8)
      .map((m) => ({
        source: m.displaySource,
        title: m.rawTitle,
        url: m.url,
        publishedAt: m.pubDate > 0 ? m.pubDate : null,
        category: m.category
      }));

    const peerScores = members.filter((m) => m.idx !== primary.idx).map((m) => cl.matchScores.get(m.idx) || 0.5);
    const avgConfidence = peerScores.length > 0
      ? Math.round((peerScores.reduce((s, v) => s + v, 0) / peerScores.length) * 100) / 100
      : null;

    for (const m of members) {
      const isPrim = m.idx === primary.idx;
      m.item.clusterId = clusterId;
      m.item.clusterSize = members.length;
      m.item.sourceCount = independentCount;
      m.item.confirmedSources = independentDisplay;
      m.item.isClusterPrimary = isPrim;
      m.item.clusterFirstReportedAt = firstReportedAt;
      m.item.clusterLatestUpdateAt = latestUpdateAt;
      m.item.clusterSources = clusterSources;
      m.item.clusterMatchConfidence = isPrim ? avgConfidence : (cl.matchScores.get(m.idx) ?? avgConfidence);
    }
  }

  return items;
}

function parseXmlFeed(xmlText: string, feedUrl: string, healthStats?: { freshCount: number; staleCount: number; missingImageCount: number }) {
  const items: any[] = [];
  const fLower = feedUrl.toLowerCase();

  let category = 'World';
  if (fLower.includes('tech') || fLower.includes('artificial') || fLower.includes('wired') || fLower.includes('verge') || fLower.includes('arstechnica')) category = 'Tech';
  else if (fLower.includes('sport') || fLower.includes('cricket') || fLower.includes('football') || fLower.includes('espn') || fLower.includes('olympic')) category = 'Sports';
  else if (fLower.includes('science') || fLower.includes('space') || fLower.includes('nasa') || fLower.includes('sciencedaily')) category = 'Science';
  else if (fLower.includes('econom') || fLower.includes('moneycontrol') || fLower.includes('business') || fLower.includes('livemint') || fLower.includes('cnbc') || fLower.includes('stock')) category = 'Economy';
  else if (fLower.includes('politic') || fLower.includes('election')) category = 'Politics';
  else if (fLower.includes('entertainment') || fLower.includes('bollywood') || fLower.includes('hollywood') || fLower.includes('variety') || fLower.includes('deadline')) category = 'Entertainment';
  else if (fLower.includes('lokmat') || fLower.includes('esakal') || fLower.includes('kolhapur') || fLower.includes('pune') || fLower.includes('sangli') || fLower.includes('mumbai') || fLower.includes('maharashtra') || fLower.includes('loksatta')) category = 'Local';
  else if (fLower.includes('weather') || fLower.includes('mausam') || fLower.includes('earthobservatory')) category = 'Weather';
  else if (fLower.includes('good') || fLower.includes('education') || fLower.includes('exam')) category = 'GoodNews';

  const isLocal = category === 'Local' || fLower.includes('lokmat') || fLower.includes('esakal') || fLower.includes('maharashtra');

  let source = 'Global RSS';
  if (fLower.includes('bbc')) source = 'BBC News';
  else if (fLower.includes('aljazeera')) source = 'Al Jazeera';
  else if (fLower.includes('dw.com')) source = 'DW News';
  else if (fLower.includes('france24')) source = 'France 24';
  else if (fLower.includes('skynews')) source = 'Sky News';
  else if (fLower.includes('nytimes')) source = 'New York Times';
  else if (fLower.includes('hindustantimes')) source = 'Hindustan Times';
  else if (fLower.includes('indiatoday')) source = 'India Today';
  else if (fLower.includes('bloomberg')) source = 'Bloomberg';
  else if (fLower.includes('forbes')) source = 'Forbes';
  else if (fLower.includes('techcrunch')) source = 'TechCrunch';
  else if (fLower.includes('verge')) source = 'The Verge';
  else if (fLower.includes('wired')) source = 'Wired';
  else if (fLower.includes('espn')) source = 'ESPN';
  else if (fLower.includes('nasa')) source = 'NASA';
  else if (fLower.includes('economictimes')) source = 'Economic Times';
  else if (fLower.includes('moneycontrol')) source = 'MoneyControl';
  else if (fLower.includes('livemint')) source = 'Livemint';
  else if (fLower.includes('ndtv')) source = 'NDTV';
  else if (fLower.includes('thehindu')) source = 'The Hindu';
  else if (fLower.includes('indianexpress')) source = 'Indian Express';
  else if (fLower.includes('timesofindia')) source = 'Times of India';
  else if (fLower.includes('lokmat')) source = 'Lokmat';
  else if (fLower.includes('esakal')) source = 'Sakal';
  else if (fLower.includes('loksatta')) source = 'Loksatta';
  else if (fLower.includes('mausam')) source = 'IMD Mausam';
  else if (fLower.includes('news.google.com')) source = 'Google News';

  // 1. Check RSS <item> tags
  const itemMatches = xmlText.match(/<item[\s>]([\s\S]*?)<\/item>/gi) || [];
  for (const itemXml of itemMatches) {
    const rawTitle = (itemXml.match(/<title[\s>]([\s\S]*?)<\/title>/i) || [])[1] || '';
    const rawDesc = (itemXml.match(/<description[\s>]([\s\S]*?)<\/description>/i) || [])[1] || '';
    const rawContent = (itemXml.match(/<content:encoded[\s>]([\s\S]*?)<\/content:encoded>/i) || [])[1]
      || (itemXml.match(/<content[\s>]([\s\S]*?)<\/content>/i) || [])[1]
      || '';
    const rawPubDate = (itemXml.match(/<pubDate[\s>]([\s\S]*?)<\/pubDate>/i) || [])[1] || (itemXml.match(/<dc:date[\s>]([\s\S]*?)<\/dc:date>/i) || [])[1] || '';
    const rawUpdated = (itemXml.match(/<atom:updated[\s>]([\s\S]*?)<\/atom:updated>/i) || [])[1] || (itemXml.match(/<updated[\s>]([\s\S]*?)<\/updated>/i) || [])[1] || '';
    let rawLink = (itemXml.match(/<link[\s>]([\s\S]*?)<\/link>/i) || [])[1] || '';
    if (!rawLink) {
      const linkHrefMatch = itemXml.match(/<link[^>]+href=["']([^"']+)["']/i);
      if (linkHrefMatch) rawLink = linkHrefMatch[1];
    }

    const srcOpenTag = (itemXml.match(/<source([^>]*)>/i) || [])[1] || '';
    const srcDomainUrl = (srcOpenTag.match(/url=["']([^"']+)["']/i) || [])[1] || '';
    const itemSourceRaw = (itemXml.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || '';
    const itemSourceClean = cleanXmlText(itemSourceRaw);
    const effectiveSource = (source === 'Google News' && itemSourceClean) ? itemSourceClean : source;

    const title = cleanXmlText(rawTitle);
    const fullStoryCandidate = cleanXmlParagraphs(rawContent || rawDesc);
    const rawCleanSummary = cleanXmlText(rawDesc || rawContent) || title;
    const summary = rawCleanSummary.length > 200 ? `${rawCleanSummary.slice(0, 197).trim()}...` : rawCleanSummary;
    const fullStory = fullStoryCandidate && fullStoryCandidate.length >= rawCleanSummary.length ? fullStoryCandidate : rawCleanSummary;
    const link = rawLink.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() || '#';
    const parseNow = Date.now();
    const pubDate = normalizeLivePubDate(rawPubDate, parseNow);
    const updatedDate = normalizeLivePubDate(rawUpdated, parseNow) || pubDate;
    if (pubDate > 0 && !isWithinLiveFreshnessWindow(pubDate, parseNow)) {
      if (healthStats) healthStats.staleCount += 1;
      continue;
    }
    const author = extractAuthor(itemXml);
    const videoUrl = extractVideo(itemXml);
    const imgInfo = extractImage(itemXml);
    const realImpactMatch = (fullStory || rawCleanSummary).match(/([^.?!।]*\b(?:impact|effect|affect|consequence|result|ban|policy|decision|order|deal|sanction|tariff|visa|agreement)\b[^.?!।]*[.?!।])/i);
    const realImpactLine = realImpactMatch && realImpactMatch[0] ? realImpactMatch[0].trim() : '';
    const country = detectCountryFromItem(title, fullStory || rawCleanSummary, effectiveSource);
    const itemCategory = classifyNewsCategory(title, fullStory || rawCleanSummary, category, country);

    if (isValidNewsHeadline(title) && !isCommercialSpamItem(title, rawCleanSummary, `${link} ${srcDomainUrl}`, effectiveSource)) {
      items.push({
        id: `rss-${(++rssIdSeq).toString(36)}-${Math.random().toString(36).substring(2, 7)}`,
        title: { en: title },
        summary: { en: summary },
        fullStory: { en: fullStory },
        aiOneLiner: { en: title },
        whyItMatters: realImpactLine ? { en: realImpactLine } : {},
        gkFact: '',
        timeline: [],
        category: itemCategory,
        country,
        flagEmoji: COUNTRY_FLAGS[country] || '🌍',
        timeAgo: pubDate > 0 ? 'Just now' : 'Date Unknown',
        pubDate,
        updatedDate,
        author,
        videoUrl,
        source: effectiveSource,
        readTime: '3 min read',
        isNew: pubDate > 0 ? (parseNow - pubDate < 3 * 3600000) : false,
        impact: 'High',
        sourceTag: itemCategory,
        isLocal,
        graphicType: itemCategory === 'Tech' ? 'AI_ROBOT' : itemCategory === 'Science' ? 'ROCKET' : 'GRAPH',
        link,
        image: imgInfo.url,
        isRealImage: imgInfo.isReal
      });
      if (healthStats) {
        healthStats.freshCount += 1;
        if (!imgInfo.isReal) healthStats.missingImageCount += 1;
      }
    }
  }

  // 2. Check Atom <entry> tags if no items found
  if (items.length === 0) {
    const entryMatches = xmlText.match(/<entry[\s>]([\s\S]*?)<\/entry>/gi) || [];
    for (const entryXml of entryMatches) {
      const rawTitle = (entryXml.match(/<title[\s>]([\s\S]*?)<\/title>/i) || [])[1] || '';
      const rawDesc = (entryXml.match(/<summary[\s>]([\s\S]*?)<\/summary>/i) || [])[1] || '';
      const rawContent = (entryXml.match(/<content[\s>]([\s\S]*?)<\/content>/i) || [])[1] || '';
      const rawPublished = (entryXml.match(/<published[\s>]([\s\S]*?)<\/published>/i) || [])[1] || '';
      const rawUpdated = (entryXml.match(/<updated[\s>]([\s\S]*?)<\/updated>/i) || [])[1] || '';
      const rawDate = rawPublished || rawUpdated;
      const linkMatch = entryXml.match(/<link[^>]+href=["']([^"']+)["']/i);
      const rawLink = linkMatch ? linkMatch[1] : (entryXml.match(/<link[\s>]([\s\S]*?)<\/link>/i) || [])[1] || '';

      const title = cleanXmlText(rawTitle);
      const fullStoryCandidate = cleanXmlParagraphs(rawContent || rawDesc);
      const rawCleanSummary = cleanXmlText(rawDesc || rawContent) || title;
      const summary = rawCleanSummary.length > 200 ? `${rawCleanSummary.slice(0, 197).trim()}...` : rawCleanSummary;
      const fullStory = fullStoryCandidate && fullStoryCandidate.length >= rawCleanSummary.length ? fullStoryCandidate : rawCleanSummary;
      const link = rawLink.trim() || '#';
      const parseNow = Date.now();
      const pubDate = normalizeLivePubDate(rawDate, parseNow);
      const updatedDate = normalizeLivePubDate(rawUpdated, parseNow) || pubDate;
      if (pubDate > 0 && !isWithinLiveFreshnessWindow(pubDate, parseNow)) {
        if (healthStats) healthStats.staleCount += 1;
        continue;
      }
      const author = extractAuthor(entryXml);
      const videoUrl = extractVideo(entryXml);
      const imgInfo = extractImage(entryXml);
      const realImpactMatch = (fullStory || summary).match(/([^.?!।]*\b(?:impact|effect|affect|consequence|result|ban|policy|decision|order|deal|sanction|tariff|visa|agreement)\b[^.?!।]*[.?!।])/i);
      const realImpactLine = realImpactMatch && realImpactMatch[0] ? realImpactMatch[0].trim() : '';
      const country = detectCountryFromItem(title, fullStory || rawCleanSummary, source);
      const itemCategory = classifyNewsCategory(title, fullStory || rawCleanSummary, category, country);

      if (isValidNewsHeadline(title) && !isCommercialSpamItem(title, rawCleanSummary, link, source)) {
        items.push({
          id: `atom-${(++rssIdSeq).toString(36)}-${Math.random().toString(36).substring(2, 7)}`,
          title: { en: title },
          summary: { en: summary },
          fullStory: { en: fullStory },
          aiOneLiner: { en: title },
          whyItMatters: realImpactLine ? { en: realImpactLine } : {},
          gkFact: '',
          timeline: [],
          category: itemCategory,
          country,
          flagEmoji: COUNTRY_FLAGS[country] || '🌍',
          timeAgo: pubDate > 0 ? 'Just now' : 'Date Unknown',
          pubDate,
          updatedDate,
          author,
          videoUrl,
          source,
          readTime: '3 min read',
          isNew: pubDate > 0 ? (parseNow - pubDate < 3 * 3600000) : false,
          impact: 'High',
          sourceTag: itemCategory,
          isLocal,
          graphicType: itemCategory === 'Tech' ? 'AI_ROBOT' : itemCategory === 'Science' ? 'ROCKET' : 'GRAPH',
          link,
          image: imgInfo.url,
          isRealImage: imgInfo.isReal
        });
        if (healthStats) {
          healthStats.freshCount += 1;
          if (!imgInfo.isReal) healthStats.missingImageCount += 1;
        }
      }
    }
  }

  return items;
}

// -------------------------------------------------------------
// PROVIDER IMPLEMENTATIONS WITH LIVE MODEL DISCOVERY
// -------------------------------------------------------------

// 1. Gemini: Active SDK models ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] + live fallbacks with retry & timeout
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

async function discoverGeminiModels(key: string): Promise<string[]> {
  const primary = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
  const discovered = await getLiveModels('Gemini', async () => {
    const res = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
      { headers: { 'User-Agent': 'aistudio-build' } },
      6000
    );
    if (!res.ok) return primary;
    const rawText = await res.text().catch(() => '');
    const json = safeParseJson(rawText);
    const list: any[] = json?.models || [];
    const extras = list
      .filter((m: any) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m: any) => String(m.name || '').replace(/^models\//, ''))
      .filter((id: string) => {
        if (!id || DEPRECATED_GEMINI_MODELS.has(id) || primary.includes(id)) return false;
        const lower = id.toLowerCase();
        return (lower.includes('flash') || lower.includes('hydrogen')) && !lower.includes('image') && !lower.includes('tts') && !lower.includes('live');
      });
    return [...primary, ...extras.slice(0, 3)];
  }, primary);

  return discovered.filter(id => !DEPRECATED_GEMINI_MODELS.has(id));
}

async function callGemini(key: string, prompt: string, fastMode = false): Promise<{ text: string; model: string }> {
  const models = await discoverGeminiModels(key);
  const ai = new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  let lastError = 'Gemini failed';

  for (const model of models) {
    // Up to 2 attempts on transient 503/unavailable errors with brief backoff
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 18000);
      try {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            abortSignal: controller.signal,
            maxOutputTokens: 1024,
            ...(fastMode ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          },
        });
        clearTimeout(timer);
        const text = response.text;
        if (text && text.trim()) {
          return { text: text.trim(), model };
        }
        lastError = `Gemini (${model}): Empty response`;
        break;
      } catch (e: any) {
        clearTimeout(timer);
        const msg = e?.message || String(e);
        const status = e?.status || e?.code;
        lastError = `Gemini (${model}): ${msg.slice(0, 140)}`;

        // Fast-fail on invalid API key or permission errors
        if (status === 400 || status === 401 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
          throw new Error(lastError);
        }

        // Retry once on transient 503 / UNAVAILABLE / overloaded
        const isTransient503 = status === 503 || /503|UNAVAILABLE|overloaded/i.test(msg);
        if (isTransient503 && attempt === 0) {
          await new Promise(r => setTimeout(r, 700));
          continue;
        }
        break;
      }
    }
  }
  throw new Error(lastError);
}

const isValidGroqChatModel = (id: string): boolean => {
  if (!id || typeof id !== 'string') return false;
  const lower = id.toLowerCase();
  if (lower.includes('llama-3.3-70b-versatile')) return false; // Dead 404
  if (
    lower.includes('prompt-guard') ||
    lower.includes('llama-guard') ||
    lower.includes('safeguard') ||
    lower.includes('whisper') ||
    lower.includes('orpheus') ||
    lower.includes('embed') ||
    lower.includes('tts') ||
    lower.includes('audio')
  ) {
    return false;
  }
  return lower.includes('gpt-oss') || lower.includes('llama');
};

const GROQ_FALLBACK_MODELS = ['llama-3.1-8b-instant', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'];

// 2. Groq: Auto-Discover via /models - NEVER use llama-3.3-70b-versatile or guard/classifier models
async function discoverGroqModels(key: string): Promise<string[]> {
  return getLiveModels('Groq', async () => {
    const res = await fetchWithTimeout('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${key}` }
    }, 6000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rawText = await res.text().catch(() => '');
    const json = safeParseJson(rawText);
    if (!json) return GROQ_FALLBACK_MODELS;
    const list = json?.data || [];
    const valid = list
      .map((m: any) => m.id)
      .filter((id: string) => isValidGroqChatModel(id));
    // Prefer fast non-reasoning llama chat models first, then gpt-oss models
    valid.sort((a: string, b: string) => {
      const rank = (m: string) =>
        m.includes('llama-3.1-8b-instant') ? 0
          : m.includes('llama') && !m.includes('guard') ? 1
            : m.includes('gpt-oss-20b') ? 2
              : m.includes('gpt-oss') ? 3
                : 4;
      return rank(a) - rank(b);
    });
    return valid.length > 0 ? valid : GROQ_FALLBACK_MODELS;
  }, GROQ_FALLBACK_MODELS);
}

async function callGroq(key: string, prompt: string): Promise<{ text: string; model: string }> {
  const discovered = (await discoverGroqModels(key)).filter(isValidGroqChatModel);
  const models = discovered.length > 0 ? discovered : GROQ_FALLBACK_MODELS;
  let lastError = 'Groq failed: no usable chat model response';

  for (const model of models) {
    try {
      const bodyPayload: Record<string, any> = {
        model,
        max_tokens: 2048,
        messages: [{ role: 'user', content: prompt }]
      };
      if (model.toLowerCase().includes('gpt-oss')) {
        bodyPayload.reasoning_effort = 'low';
      }
      const res = await fetchWithTimeout('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify(bodyPayload)
      }, 10000);

      if (res.ok) {
        const json = await res.json();
        const choice = json?.choices?.[0];
        const rawContent = choice?.message?.content;
        const text = typeof rawContent === 'string' ? rawContent.trim() : '';
        if (text) return { text, model };
        const finishReason = choice?.finish_reason || 'unknown';
        lastError = `Groq (${model}): Empty content (finish_reason=${finishReason})`;
      } else {
        const errBody = await res.text().catch(() => '');
        lastError = `Groq (${model}): HTTP ${res.status} - ${errBody.slice(0, 100)}`;
      }
    } catch (e: any) {
      lastError = `Groq (${model}): ${e.message}`;
    }
  }
  throw new Error(lastError);
}

// 3. Sarvam: sarvam-105b with BOTH Bearer and api-subscription-key - WORKING
async function callSarvam(key: string, prompt: string): Promise<{ text: string; model: string }> {
  const res = await fetchWithTimeout('https://api.sarvam.ai/v2/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${key}`,
      'api-subscription-key': key
    },
    body: JSON.stringify({
      model: 'sarvam-105b',
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }]
    })
  }, 10000);

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Sarvam: HTTP ${res.status} - ${errText.slice(0, 100)}`);
  }
  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content;
  if (!text) throw new Error('Sarvam returned empty content');
  return { text, model: 'sarvam-105b' };
}

// 4. NVIDIA: Auto-Discover via /models - NEVER use meta/llama-3.3-70b-instruct
async function discoverNvidiaModels(key: string): Promise<string[]> {
  const fallbacks = [
    'meta/llama-3.1-70b-instruct',
    'nvidia/llama-3.1-nemotron-70b-instruct',
    'meta/llama-3.1-405b-instruct'
  ];
  return getLiveModels('NVIDIA', async () => {
    const res = await fetchWithTimeout('https://integrate.api.nvidia.com/v1/models', {
      headers: { Authorization: `Bearer ${key}` }
    }, 6000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rawText = await res.text().catch(() => '');
    const json = safeParseJson(rawText);
    if (!json) return fallbacks;
    const list = json?.data || [];
    const valid = list
      .map((m: any) => m.id)
      .filter((id: string) => {
        if (!id || typeof id !== 'string') return false;
        if (id.includes('llama-3.3-70b-instruct')) return false; // Dead 410
        return true;
      });
    // Prioritize stable chat instruct models: llama-3.1 and nemotron
    valid.sort((a: string, b: string) => {
      const aPri = (a.includes('llama-3.1') || a.includes('nemotron')) ? 1 : 0;
      const bPri = (b.includes('llama-3.1') || b.includes('nemotron')) ? 1 : 0;
      return bPri - aPri;
    });
    return valid.length > 0 ? valid : fallbacks;
  }, fallbacks);
}

async function callNvidia(key: string, prompt: string): Promise<{ text: string; model: string }> {
  const discovered = await discoverNvidiaModels(key);
  const fallbacks = ['meta/llama-3.1-70b-instruct', 'nvidia/llama-3.1-nemotron-70b-instruct', 'meta/llama-3.1-405b-instruct'];
  const candidateModels = Array.from(new Set([...discovered, ...fallbacks])).filter(m => !m.includes('llama-3.3-70b-instruct'));
  let lastError = 'NVIDIA failed';

  for (const model of candidateModels) {
    try {
      const res = await fetchWithTimeout('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
          model,
          max_tokens: 1024,
          messages: [{ role: 'user', content: prompt }]
        })
      }, 10000);

      if (res.ok) {
        const json = await res.json();
        const text = json?.choices?.[0]?.message?.content;
        if (text) return { text, model };
      } else {
        const errText = await res.text().catch(() => '');
        lastError = `NVIDIA (${model}): HTTP ${res.status} - ${errText.slice(0, 100)}`;
      }
    } catch (e: any) {
      lastError = `NVIDIA (${model}): ${e.message}`;
    }
  }
  throw new Error(lastError);
}

// 5. Mistral: Auto-Discover via /models + Rate Limit Protection (Wait 60s, do not hammer)
async function discoverMistralModels(key: string): Promise<string[]> {
  const fallbacks = ['mistral-small-latest', 'mistral-medium-latest'];
  if (Date.now() < mistralRateLimitUntil) {
    return fallbacks;
  }

  return getLiveModels('Mistral', async () => {
    const res = await fetchWithTimeout('https://api.mistral.ai/v1/models', {
      headers: { Authorization: `Bearer ${key}` }
    }, 3500);
    if (res.status === 429) {
      mistralRateLimitUntil = Date.now() + 60000;
      return fallbacks;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rawText = await res.text().catch(() => '');
    const json = safeParseJson(rawText);
    if (!json) return fallbacks;
    const list = json?.data || [];
    const valid = list
      .map((m: any) => m.id)
      .filter((id: string) => {
        if (!id || typeof id !== 'string') return false;
        const lower = id.toLowerCase();
        return lower.includes('mistral-small') || lower.includes('mistral-medium');
      });
    return valid.length > 0 ? valid : fallbacks;
  }, fallbacks);
}

async function callMistral(key: string, prompt: string): Promise<{ text: string; model: string }> {
  if (Date.now() < mistralRateLimitUntil) {
    scheduleMistralAutoRetry(key);
    throw new Error('Rate Limit - Waiting 60s');
  }

  const deadline = Date.now() + 10000; // Strict 10-second total budget
  const models = await Promise.race([
    discoverMistralModels(key),
    new Promise<string[]>(resolve => setTimeout(() => resolve(['mistral-small-latest']), 3500))
  ]);
  let lastError = 'Mistral timed out (10s)';

  for (const model of models.slice(0, 2)) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 1200) break;
    try {
      const res = await fetchWithTimeout('https://api.mistral.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
          model,
          max_tokens: 1024,
          messages: [{ role: 'user', content: prompt }]
        })
      }, Math.min(8000, remainingMs));

      if (res.status === 429) {
        mistralRateLimitUntil = Date.now() + 60000;
        scheduleMistralAutoRetry(key);
        throw new Error('Rate Limit - Waiting 60s');
      }

      if (res.ok) {
        const json = await res.json();
        const text = json?.choices?.[0]?.message?.content;
        if (text) {
          mistralLastWorkingResult = { model, latency: 150 };
          mistralRateLimitUntil = 0;
          return { text, model };
        }
      } else {
        const errText = await res.text().catch(() => '');
        lastError = `Mistral (${model}): HTTP ${res.status} - ${errText.slice(0, 100)}`;
      }
    } catch (e: any) {
      lastError = e.message;
      if (e.message.includes('Rate Limit') || e.message.includes('429')) {
        mistralRateLimitUntil = Date.now() + 60000;
        scheduleMistralAutoRetry(key);
        throw e;
      }
    }
  }
  throw new Error(lastError);
}

// 6. OpenRouter: Auto-Discover FREE models (pricing.prompt == 0)
async function discoverOpenRouterModels(key: string): Promise<string[]> {
  const fallbacks = [
    'meta-llama/llama-3.1-8b-instruct:free',
    'google/gemma-2-9b-it:free',
    'mistralai/mistral-7b-instruct:free'
  ];
  return getLiveModels('OpenRouter', async () => {
    const res = await fetchWithTimeout('https://openrouter.ai/api/v1/models', {
      headers: { Authorization: `Bearer ${key}` }
    }, 6000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rawText = await res.text().catch(() => '');
    const json = safeParseJson(rawText);
    if (!json) return fallbacks;
    const list = json?.data || [];
    const valid = list
      .filter((m: any) => {
        if (!m || !m.id) return false;
        const promptPrice = m.pricing ? Number(m.pricing.prompt) : null;
        const isFreePrice = promptPrice === 0;
        const isFreeId = typeof m.id === 'string' && m.id.endsWith(':free');
        return isFreePrice || isFreeId;
      })
      .map((m: any) => m.id);
    return valid.length > 0 ? valid : fallbacks;
  }, fallbacks);
}

async function callOpenRouter(key: string, prompt: string): Promise<{ text: string; model: string }> {
  const models = await discoverOpenRouterModels(key);
  let lastError = 'OpenRouter failed';

  for (const model of models.slice(0, 3)) {
    try {
      const res = await fetchWithTimeout('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`,
          'HTTP-Referer': 'https://dailyworldupdate24.com',
          'X-Title': 'DWU24'
        },
        body: JSON.stringify({
          model,
          max_tokens: 1024,
          messages: [{ role: 'user', content: prompt }]
        })
      }, 10000);

      if (res.ok) {
        const json = await res.json();
        const text = json?.choices?.[0]?.message?.content;
        if (text) return { text, model };
      } else {
        const errText = await res.text().catch(() => '');
        lastError = `OpenRouter (${model}): HTTP ${res.status} - ${errText.slice(0, 100)}`;
      }
    } catch (e: any) {
      lastError = `OpenRouter (${model}): ${e.message}`;
    }
  }
  throw new Error(lastError);
}

// 7. Cohere: Auto-Discover via /models - NEVER use command-r-plus
async function discoverCohereModels(key: string): Promise<string[]> {
  const fallbacks = ['command-r7b', 'command-r', 'command-light'];
  return getLiveModels('Cohere', async () => {
    const res = await fetchWithTimeout('https://api.cohere.com/v1/models', {
      headers: { Authorization: `Bearer ${key}` }
    }, 6000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rawText = await res.text().catch(() => '');
    const json = safeParseJson(rawText);
    if (!json) return fallbacks;
    const list = json?.models || json?.data || [];
    const valid = list
      .map((m: any) => (typeof m === 'string' ? m : m.name || m.id))
      .filter((id: string) => {
        if (!id || typeof id !== 'string') return false;
        const lower = id.toLowerCase();
        if (lower.includes('command-r-plus') || lower.includes('command-r+')) return false; // Dead 404
        return lower.includes('command');
      });
    // Sort command-r7b first
    valid.sort((a: string, b: string) => {
      if (a.includes('r7b') && !b.includes('r7b')) return -1;
      if (!a.includes('r7b') && b.includes('r7b')) return 1;
      return 0;
    });
    return valid.length > 0 ? valid : fallbacks;
  }, fallbacks);
}

async function callCohere(key: string, prompt: string): Promise<{ text: string; model: string }> {
  const models = await discoverCohereModels(key);
  let lastError = 'Cohere failed';

  for (const model of models) {
    // Try v2 chat
    try {
      const res = await fetchWithTimeout('https://api.cohere.com/v2/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
          model,
          max_tokens: 1024,
          messages: [{ role: 'user', content: prompt }]
        })
      }, 10000);

      if (res.ok) {
        const json = await res.json();
        const text = json?.message?.content?.[0]?.text || json?.text;
        if (text) return { text, model };
      }
    } catch {}

    // Fallback v1 chat
    try {
      const res1 = await fetchWithTimeout('https://api.cohere.com/v1/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
          model,
          message: prompt
        })
      }, 10000);

      if (res1.ok) {
        const json1 = await res1.json();
        const text = json1?.text;
        if (text) return { text, model };
      } else {
        const errText = await res1.text().catch(() => '');
        lastError = `Cohere (${model}): HTTP ${res1.status} - ${errText.slice(0, 100)}`;
      }
    } catch (e: any) {
      lastError = `Cohere (${model}): ${e.message}`;
    }
  }
  throw new Error(lastError);
}

// 8. GitHub Models: Auto-Discover via /models + Handle Plain Text & JSON both ("OK" is valid)
async function discoverGitHubModels(key: string): Promise<string[]> {
  const fallbacks = ['openai/gpt-4o-mini', 'gpt-4o-mini', 'openai/gpt-4o'];
  return getLiveModels('GitHub', async () => {
    const res = await fetchWithTimeout('https://models.github.ai/inference/models', {
      headers: { Authorization: `Bearer ${key}` }
    }, 6000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rawText = await res.text().catch(() => '');
    if (rawText.trim() === 'OK' || !rawText.trim()) {
      return fallbacks;
    }
    let json: any = null;
    try {
      json = JSON.parse(rawText);
    } catch {
      return fallbacks;
    }
    const list = Array.isArray(json) ? json : json?.data || [];
    const valid = list
      .map((m: any) => (typeof m === 'string' ? m : m.id || m.name))
      .filter((id: string) => {
        if (!id || typeof id !== 'string') return false;
        const lower = id.toLowerCase();
        return lower.includes('gpt-4o-mini') || lower.includes('gpt-4o');
      });
    valid.sort((a: string, b: string) => {
      if (a.includes('mini') && !b.includes('mini')) return -1;
      if (!a.includes('mini') && b.includes('mini')) return 1;
      return 0;
    });
    return valid.length > 0 ? valid : fallbacks;
  }, fallbacks);
}

async function callGitHub(key: string, prompt: string): Promise<{ text: string; model: string }> {
  const models = await discoverGitHubModels(key);
  let lastError = 'GitHub Models failed';

  for (const model of models) {
    try {
      const res = await fetchWithTimeout('https://models.github.ai/inference/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }]
        })
      }, 10000);

      // Read response as TEXT first to handle plain-text "OK" or malformed text
      const rawText = await res.text().catch(() => '');

      if (!res.ok) {
        lastError = `GitHub Models (${model}): HTTP ${res.status} - ${rawText.slice(0, 100)}`;
        continue;
      }

      // If text is "OK", treat as success with text "OK"
      if (rawText.trim() === 'OK') {
        return { text: 'OK', model };
      }

      // Try parsing JSON
      try {
        const json = JSON.parse(rawText);
        const text = json?.choices?.[0]?.message?.content || json?.choices?.[0]?.text;
        if (text) return { text, model };
      } catch {
        // If valid response but plain text, return rawText
        if (rawText.trim()) return { text: rawText.trim(), model };
      }
    } catch (e: any) {
      lastError = `GitHub (${model}): ${e.message}`;
    }
  }
  throw new Error(lastError);
}

// 9. Cloudflare Workers AI: Exact path /client/v4/accounts/{ACCOUNT_ID}/ai/run/@cf/meta/llama-3.1-8b-instruct
async function callCloudflare(key: string, prompt: string, manualKeys?: Record<string, string>): Promise<{ text: string; model: string }> {
  const model = '@cf/meta/llama-3.1-8b-instruct';
  const accountId = resolveCloudflareAccountId(manualKeys);

  if (!accountId) {
    throw new Error('Add Cloudflare Account ID in Admin > Manual Keys > Cloudflare Account ID');
  }

  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${key}`
    },
    body: JSON.stringify({
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }]
    })
  }, 10000);

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Cloudflare: HTTP ${res.status} - ${errText.slice(0, 100)}`);
  }
  const json = await res.json();
  const text = json?.result?.response || json?.choices?.[0]?.message?.content;
  if (!text) throw new Error('Cloudflare returned empty content');
  return { text, model };
}

// 10. CoArena: Auto-Discover via /models + endpoint support
async function discoverCoArenaModels(key: string, manualKeys?: Record<string, string>): Promise<string[]> {
  const fallbacks = ['deepseek-chat', 'ergo-1.0', 'gpt-4o', 'llama-3.1-70b-instruct'];
  const customEp = resolveCoArenaEndpoint(manualKeys);
  const baseUrls: string[] = [];
  if (customEp) {
    // derive base URL from chat endpoint if possible, e.g. https://coarena.ai/api/v1/chat/completions -> https://coarena.ai/api/v1
    const cleanEp = customEp.replace(/\/chat\/completions\/?$/, '');
    baseUrls.push(cleanEp);
  }
  baseUrls.push(
    'https://coarena.ai/api/v1',
    'https://api.coarena.ai/v1',
    'https://api.coarena.com/v1'
  );

  return getLiveModels('CoArena', async () => {
    for (const base of Array.from(new Set(baseUrls))) {
      try {
        const res = await fetchWithTimeout(`${base}/models`, {
          headers: {
            'Authorization': `Bearer ${key}`,
            'Accept': 'application/json',
            'User-Agent': 'DWU24-NewsBot/1.0'
          }
        }, 4500);
        if (!res.ok) {
          continue;
        }
        const rawText = await res.text().catch(() => '');
        const json = safeParseJson(rawText);
        if (!json) continue;
        const list = json?.data || json?.models || [];
        const valid = list
          .map((m: any) => (typeof m === 'string' ? m : m.id || m.name))
          .filter((id: string) => {
            if (!id || typeof id !== 'string') return false;
            const lower = id.toLowerCase();
            if (lower.includes('coarena-1m')) return false; // dead model
            return true;
          });

        // Sort preference: deepseek, ergo, gpt, then others
        valid.sort((a: string, b: string) => {
          const score = (name: string) => {
            const l = name.toLowerCase();
            if (l.includes('deepseek')) return 3;
            if (l.includes('ergo')) return 2;
            if (l.includes('gpt')) return 1;
            return 0;
          };
          return score(b) - score(a);
        });

        if (valid.length > 0) return valid;
      } catch {
        // Try next candidate endpoint
      }
    }
    return fallbacks;
  }, fallbacks);
}

async function callCoArena(key: string, prompt: string, manualKeys?: Record<string, string>): Promise<{ text: string; model: string }> {
  const models = await discoverCoArenaModels(key, manualKeys);
  const customEp = resolveCoArenaEndpoint(manualKeys);
  const endpoints = Array.from(new Set([
    ...(customEp ? [customEp] : []),
    'https://coarena.ai/api/v1/chat/completions',
    'https://api.coarena.ai/v1/chat/completions',
    'https://api.coarena.com/v1/chat/completions'
  ]));

  const blockedEndpoints = new Set<string>();
  let allBlockedOrAuthFailed = true;
  let lastError = 'CoArena unavailable - Check Key or Endpoint';

  for (const model of models) {
    for (const ep of endpoints) {
      if (blockedEndpoints.has(ep)) continue;
      try {
        const res = await fetchWithTimeout(ep, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'Authorization': `Bearer ${key}`,
            'User-Agent': 'DWU24-NewsBot/1.0'
          },
          body: JSON.stringify({
            model,
            max_tokens: 1024,
            messages: [{ role: 'user', content: prompt }]
          })
        }, 6000);

        const rawText = await res.text().catch(() => '');
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            blockedEndpoints.add(ep);
          } else {
            allBlockedOrAuthFailed = false;
          }
          lastError = `CoArena (${model}): HTTP ${res.status} - ${rawText.slice(0, 100)}`;
          continue;
        }

        const json = safeParseJson(rawText);
        if (json) {
          const text = json?.choices?.[0]?.message?.content || json?.choices?.[0]?.text;
          if (text) {
            coarenaDisabledKeyHash = '';
            return { text, model };
          }
        } else if (rawText.trim() && !rawText.trim().startsWith('<')) {
          coarenaDisabledKeyHash = '';
          return { text: rawText.trim(), model };
        }
        allBlockedOrAuthFailed = false;
      } catch (e: any) {
        allBlockedOrAuthFailed = false;
        lastError = e.message;
      }
    }
    if (blockedEndpoints.size === endpoints.length) break;
  }

  if (allBlockedOrAuthFailed || blockedEndpoints.size === endpoints.length) {
    coarenaDisabledKeyHash = simpleHash(`${key}|${customEp}`);
  }

  throw new Error(lastError);
}



// 12. Voyage: Embeddings only - EXCLUDED from chat Single Chain - WORKING
async function probeVoyage(key: string): Promise<{ latency: number; model: string }> {
  const model = 'voyage-4-lite';
  const start = Date.now();
  const res = await fetchWithTimeout('https://api.voyageai.com/v1/embeddings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${key}`
    },
    body: JSON.stringify({
      model,
      input: ['DWU24 RAG probe']
    })
  }, 10000);

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Voyage: HTTP ${res.status} - ${errText.slice(0, 100)}`);
  }
  return { latency: Date.now() - start, model };
}

// 13. Ollama: Probe GET http://localhost:11434/api/tags with 1.5s timeout - WORKING
async function probeOllama(): Promise<{ online: boolean; latency: number }> {
  const start = Date.now();
  try {
    const res = await fetchWithTimeout('http://localhost:11434/api/tags', { method: 'GET' }, 1500);
    if (res.ok) {
      return { online: true, latency: Date.now() - start };
    }
  } catch {}
  return { online: false, latency: 0 };
}

// Helper: Read JSON body from incoming request (handles pre-parsed req.body or raw stream)
async function parseJsonBody(req: any): Promise<any> {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk: any) => { data += chunk; });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

// Helper: Send JSON response cleanly in Express or Connect
function sendJson(res: any, status: number, data: any) {
  if (typeof res.setHeader === 'function') {
    res.setHeader('Link', '<https://dwu24.vercel.app/source>');
  }
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    return res.status(status).json(data);
  }
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}

// -------------------------------------------------------------
// SERVER-SIDE ADMIN AUTHENTICATION (HMAC-SHA256 + Rate Limit)
// -------------------------------------------------------------
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours max
const ADMIN_LOGIN_MAX_FAILS = 5;
const ADMIN_LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const adminLoginFailures = new Map<string, { count: number; resetAt: number }>();

export function isAdminAuthConfigured(): boolean {
  const pw = process.env.ADMIN_PASSWORD;
  const secret = process.env.ADMIN_SESSION_SECRET;
  return Boolean(typeof pw === 'string' && pw.length > 0 && typeof secret === 'string' && secret.length > 0);
}

export function setAdminNoStoreHeaders(res: any) {
  if (!res) return;
  if (typeof res.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }
  if (typeof res.removeHeader === 'function') {
    res.removeHeader('Access-Control-Allow-Origin');
  }
}

function timingSafeEqualString(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function signAdminSessionToken(): { token: string; expiresAt: number } {
  const secret = String(process.env.ADMIN_SESSION_SECRET || '');
  const iat = Date.now();
  const expiresAt = iat + ADMIN_SESSION_TTL_MS;
  const payloadB64 = Buffer.from(JSON.stringify({ role: 'admin', iat, exp: expiresAt }), 'utf8').toString('base64url');
  const sigB64 = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return { token: `${payloadB64}.${sigB64}`, expiresAt };
}

export function verifyAdminSessionToken(token: string): boolean {
  if (!isAdminAuthConfigured() || !token || typeof token !== 'string') return false;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return false;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64 || sigB64.includes('.')) return false;

  try {
    const secret = String(process.env.ADMIN_SESSION_SECRET || '');
    const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest();
    const providedSig = Buffer.from(sigB64, 'base64url');
    if (providedSig.length !== expectedSig.length) return false;
    if (!crypto.timingSafeEqual(providedSig, expectedSig)) return false;

    const payloadJson = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson);
    const now = Date.now();
    if (
      !payload ||
      payload.role !== 'admin' ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number' ||
      payload.exp < now ||
      payload.exp - payload.iat > ADMIN_SESSION_TTL_MS
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function extractBearerToken(req: any): string {
  const raw = req?.headers?.authorization || req?.headers?.Authorization;
  if (typeof raw !== 'string') return '';
  const match = raw.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

export function requireAdminAuth(req: any, res: any): boolean {
  setAdminNoStoreHeaders(res);
  if (!isAdminAuthConfigured()) {
    sendJson(res, 503, { success: false, error: 'Admin authentication is not configured.' });
    return false;
  }
  const token = extractBearerToken(req);
  if (!verifyAdminSessionToken(token)) {
    sendJson(res, 401, { success: false, error: 'Invalid or expired admin session.' });
    return false;
  }
  return true;
}

function withAdminAuth(handler: (req: any, res: any) => any) {
  return (req: any, res: any) => {
    if (!requireAdminAuth(req, res)) return;
    return handler(req, res);
  };
}

function getAdminClientIp(req: any): string {
  const xff = req?.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return String(req?.ip || req?.socket?.remoteAddress || 'unknown');
}

export async function handleAdminLogin(req: any, res: any) {
  setAdminNoStoreHeaders(res);
  if (!isAdminAuthConfigured()) {
    return sendJson(res, 503, { success: false, error: 'Admin authentication is not configured.' });
  }

  const now = Date.now();
  if (adminLoginFailures.size > 500) {
    for (const [k, v] of adminLoginFailures.entries()) {
      if (v.resetAt <= now) adminLoginFailures.delete(k);
    }
  }

  const ip = getAdminClientIp(req);
  const rec = adminLoginFailures.get(ip);
  if (rec && rec.resetAt > now && rec.count >= ADMIN_LOGIN_MAX_FAILS) {
    return sendJson(res, 429, {
      success: false,
      error: 'Too many failed login attempts. Please wait 15 minutes.',
    });
  }

  const body = await parseJsonBody(req);
  const submitted = typeof body?.password === 'string' ? body.password : '';
  const expected = String(process.env.ADMIN_PASSWORD || '');

  if (!submitted || !timingSafeEqualString(submitted, expected)) {
    const nextCount = rec && rec.resetAt > now ? rec.count + 1 : 1;
    const nextResetAt = rec && rec.resetAt > now ? rec.resetAt : now + ADMIN_LOGIN_WINDOW_MS;
    adminLoginFailures.set(ip, { count: nextCount, resetAt: nextResetAt });
    return sendJson(res, 401, { success: false, error: 'Invalid admin credentials.' });
  }

  adminLoginFailures.delete(ip);
  const { token, expiresAt } = signAdminSessionToken();
  return sendJson(res, 200, { success: true, token, expiresAt });
}

// Real AI Work Telemetry & Source Tracking (No Fake Metrics)
const aiWorkLogsServer: Array<{ time: string; provider: string; model: string; task: string; latency: number | null; status: string; error?: string }> = [];
const rssFetchAudit: Array<{ source: string; url: string; count: number; fetchedAt: string; status: string }> = [];

function recordServerAiWork(provider: string, model: string, task: string, latency: number | null, status: string, error?: string) {
  if (status === 'Success' || String(status || '').includes('Working')) {
    lastWorkingAiProvider = `${provider}${model ? ` (${model})` : ''}`;
  }
  aiWorkLogsServer.unshift({
    time: new Date().toLocaleTimeString(),
    provider,
    model: model || 'N/A',
    task,
    latency,
    status,
    error
  });
  if (aiWorkLogsServer.length > 60) aiWorkLogsServer.pop();
}

// 11. Grok (xAI) - Included in Single Chain when XAI_API_KEY / GROK_API_KEY is present
async function callGrok(key: string, prompt: string): Promise<{ text: string; model: string }> {
  const model = 'grok-2-latest';
  const res = await fetchWithTimeout('https://api.x.ai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${key}`
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }]
    })
  }, 10000);
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Grok: HTTP ${res.status} - ${errText.slice(0, 100)}`);
  }
  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content;
  if (!text) throw new Error('Grok returned empty content');
  return { text, model };
}

// 14. AWS Bedrock (via Bedrock Converse API bearer token when configured)
async function callBedrock(key: string, prompt: string): Promise<{ text: string; model: string }> {
  const region = process.env.BEDROCK_REGION || 'us-east-1';
  const model = process.env.BEDROCK_MODEL || 'us.anthropic.claude-3-5-haiku-20241022-v1:0';
  const res = await fetchWithTimeout(
    `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(model)}/converse`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${key}`
      },
      body: JSON.stringify({
        messages: [{ role: 'user', content: [{ text: prompt }] }]
      })
    },
    10000
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Bedrock: HTTP ${res.status} - ${errText.slice(0, 100)}`);
  }
  const json = await res.json();
  const text = json?.output?.message?.content?.[0]?.text;
  if (!text) throw new Error('Bedrock returned empty content');
  return { text, model };
}

// Shared Single-Chain AI Execution Helper:
// Groq -> Gemini -> Mistral -> Cloudflare -> OpenRouter -> Cohere -> GitHub -> CoArena -> Sarvam -> NVIDIA -> Bedrock -> Ollama -> Grok
async function runSingleChainAI(
  prompt: string,
  manualKeys: Record<string, string> = {},
  fastMode = false,
  taskName = 'AI Request'
): Promise<{ success: true; provider: string; model: string; text: string; latency: number } | { success: false; error: string }> {
  const providersInChain = [
    { name: 'Groq', call: (k: string) => callGroq(k, prompt) },
    { name: 'Gemini', call: (k: string) => callGemini(k, prompt, fastMode) },
    { name: 'Mistral', call: (k: string) => callMistral(k, prompt) },
    { name: 'Cloudflare', call: (k: string) => callCloudflare(k, prompt, manualKeys) },
    { name: 'OpenRouter', call: (k: string) => callOpenRouter(k, prompt) },
    { name: 'Cohere', call: (k: string) => callCohere(k, prompt) },
    { name: 'GitHub', call: (k: string) => callGitHub(k, prompt) },
    { name: 'CoArena', call: (k: string) => callCoArena(k, prompt, manualKeys) },
    { name: 'Sarvam', call: (k: string) => callSarvam(k, prompt) },
    { name: 'NVIDIA', call: (k: string) => callNvidia(k, prompt) },
    { name: 'Bedrock', call: (k: string) => callBedrock(k, prompt) }
  ];

  let attemptedCount = 0;
  let lastProviderErr = 'No configured AI provider succeeded';

  const tryOne = async (name: string, caller: () => Promise<{ text: string; model: string }>) => {
    attemptedCount++;
    const start = Date.now();
    try {
      const result = await caller();
      const latency = Date.now() - start;
      if (result?.text) {
        lastAiLatencyMs = latency;
        lastAiChainFailed = false;
        lastAiChainError = '';
        resolveBackendBug('ai_chain');
        if (latency > 6000) {
          recordBackendBug('ai_slow', `AI Slow - ${(latency / 1000).toFixed(1)}s (${name})`, 'AI Engine', 'yellow', 'Warning', 'Check AI Key / Try Fast Provider');
        } else {
          resolveBackendBug('ai_slow');
        }
        recordServerAiWork(name, result.model, taskName, latency, 'Success');
        aiLastWork = {
          timeTs: Date.now(),
          task: taskName,
          provider: name,
          model: result.model
        };
        return {
          success: true as const,
          provider: name,
          model: result.model,
          text: result.text,
          latency
        };
      }
    } catch (err: any) {
      const latency = Date.now() - start;
      lastProviderErr = `${name}: ${err.message}`;
      recordServerAiWork(name, '', taskName, latency, 'Fallback', err.message);
      console.warn(`Chain fallback from ${name}:`, err.message);
    }
    return null;
  };

  const chainDeadline = Date.now() + 25000;
  for (const p of providersInChain) {
    if (Date.now() >= chainDeadline) break;
    const key = resolveKey(p.name, manualKeys);
    if (!key) continue;
    if (p.name === 'Mistral' && Date.now() < mistralRateLimitUntil) {
      continue;
    }
    if (p.name === 'Cloudflare' && !resolveCloudflareAccountId(manualKeys)) {
      continue; // Auto-skip Cloudflare cleanly when Account ID not configured
    }
    if (p.name === 'CoArena' && coarenaDisabledKeyHash === simpleHash(`${key}|${resolveCoArenaEndpoint(manualKeys)}`)) {
      continue; // Auto-skip CoArena cleanly after 401/403 block until key or endpoint updated
    }
    const okRes = await tryOne(p.name, () => p.call(key));
    if (okRes) return okRes;
  }

  // Fallback: Check local Ollama ONLY when NOT running in cloud (auto-skipped in cloud)
  if (!isCloudEnvironment()) {
    const ollamaProbe = await probeOllama();
    if (ollamaProbe.online) {
      const okOllama = await tryOne('Ollama', async () => {
        const oRes = await fetchWithTimeout('http://localhost:11434/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'llama3.2',
            messages: [{ role: 'user', content: prompt }],
            stream: false
          })
        }, 10000);
        if (!oRes.ok) throw new Error(`HTTP ${oRes.status}`);
        const oJson = await oRes.json();
        const text = oJson?.message?.content;
        if (!text) throw new Error('Ollama returned empty');
        return { text, model: 'llama3.2' };
      });
      if (okOllama) return okOllama;
    }
  }

  // Final chain link: Grok
  const grokKey = resolveKey('Grok', manualKeys);
  if (grokKey) {
    const okGrok = await tryOne('Grok', () => callGrok(grokKey, prompt));
    if (okGrok) return okGrok;
  }

  if (attemptedCount > 0) {
    lastAiChainFailed = true;
    lastAiChainError = lastProviderErr;
    recordBackendBug('ai_chain', 'AI Chain All Failed', 'Backend AI Chain', 'red', lastProviderErr.slice(0, 80), 'Check AI Key');
  }

  return {
    success: false,
    error: attemptedCount > 0 ? lastProviderErr : 'No AI provider API keys configured.'
  };
}

// -------------------------------------------------------------
// ROUTE 1: POST /api/ai/chat - Single Chain Server-To-Server (+ Optional Wiki Proper-Noun Lookup)
// -------------------------------------------------------------
async function lookupWikiFactCached(entity: string): Promise<string> {
  const clean = String(entity || '').trim();
  if (!clean || clean.length < 2) return '';
  const hit = wikiCache[clean];
  if (hit && Date.now() - hit.fetchedAt < WIKI_CACHE_TTL && hit.data?.extract) {
    return `${hit.data.title || clean}: ${String(hit.data.extract).slice(0, 260)}`;
  }
  try {
    const resp = await fetchWithTimeout(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(clean.replace(/\s+/g, '_'))}`,
      { headers: { 'User-Agent': 'DWU24Bot/2.0' } },
      2500
    );
    if (resp.ok) {
      const data = await resp.json();
      if (data?.extract) {
        wikiCache[clean] = { fetchedAt: Date.now(), data };
        return `${data.title || clean}: ${String(data.extract).slice(0, 260)}`;
      }
    }
  } catch {}
  return '';
}

const AI_RATE_LIMIT_MAX = 20;
const AI_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const aiRateLimitMap = new Map<string, { count: number; resetAt: number }>();

function enforceAiRateLimit(req: any, res: any): boolean {
  const now = Date.now();
  if (aiRateLimitMap.size > 500) {
    for (const [k, v] of aiRateLimitMap.entries()) {
      if (v.resetAt <= now) aiRateLimitMap.delete(k);
    }
  }
  const ip = getAdminClientIp(req);
  const rec = aiRateLimitMap.get(ip);
  if (!rec || rec.resetAt <= now) {
    aiRateLimitMap.set(ip, { count: 1, resetAt: now + AI_RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (rec.count >= AI_RATE_LIMIT_MAX) {
    if (typeof res?.setHeader === 'function') {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((rec.resetAt - now) / 1000))));
    }
    sendJson(res, 429, { success: false, error: 'Too many AI requests. Please wait a few minutes and try again.' });
    return false;
  }
  rec.count += 1;
  return true;
}

const SERVER_AI_PROVIDERS = [
  'Gemini', 'Groq', 'Mistral', 'Sarvam', 'NVIDIA', 'Cloudflare',
  'OpenRouter', 'Cohere', 'Voyage', 'GitHub', 'CoArena', 'Grok', 'Bedrock'
];

function hasAnyConfiguredAiKey(): boolean {
  if (!isCloudEnvironment()) return true;
  return SERVER_AI_PROVIDERS.some(name => Boolean(resolveKey(name)));
}

export async function handleAiChat(req: any, res: any) {
  if (!enforceAiRateLimit(req, res)) return;
  try {
    const body = await parseJsonBody(req);
    if (!body || typeof body.prompt !== 'string') {
      return sendJson(res, 400, { success: false, error: 'Valid prompt text is required.' });
    }
    let prompt = body.prompt.trim();
    if (!prompt) {
      return sendJson(res, 400, { success: false, error: 'Prompt cannot be empty.' });
    }
    if (prompt.length > 4000) {
      return sendJson(res, 400, { success: false, error: 'Prompt exceeds maximum allowed length (4000 characters).' });
    }
    const taskName = typeof body?.taskName === 'string' ? body.taskName.slice(0, 60) : 'DWU24/7 AI Chat';
    const wikiEntity = typeof body?.wikiEntity === 'string' ? body.wikiEntity.trim().slice(0, 120) : '';

    if (!hasAnyConfiguredAiKey()) {
      return sendJson(res, 503, { success: false, error: 'AI service is not configured.' });
    }

    if (wikiEntity) {
      const wikiSnippet = await lookupWikiFactCached(wikiEntity);
      if (wikiSnippet) {
        prompt += `\n\n[VERIFIED WIKIPEDIA BACKGROUND FOR PROPER NOUN "${wikiEntity}" ONLY]:\n${wikiSnippet}`;
      }
    }

    const out = await runSingleChainAI(prompt, {}, false, taskName);
    if (out.success) {
      return sendJson(res, 200, { success: true, text: out.text, latency: out.latency });
    }
    return sendJson(res, 502, { success: false, error: 'AI service is temporarily unavailable.' });
  } catch {
    return sendJson(res, 500, { success: false, error: 'AI service is temporarily unavailable.' });
  }
}

// -------------------------------------------------------------
// ROUTE 2: POST /api/ai/test-all - Test all 13 providers with real latency
// -------------------------------------------------------------
export async function handleAiTestAll(req: any, res: any) {
  try {
    const body = await parseJsonBody(req);
    const manualKeys = body?.manualKeys || {};
    const testPrompt = 'Ping';

    const testTasks = [
      // 1. Gemini - Active SDK chain ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']
      (async () => {
        const key = resolveKey('Gemini', manualKeys);
        if (!key) return { name: 'Gemini', model: 'gemini-4-hydrogen', usedModel: 'gemini-4-hydrogen', success: false, latency: null, status: '❌ NO KEY', error: 'No Key Provided' };
        const start = Date.now();
        try {
          const res = await callGemini(key, testPrompt);
          return { name: 'Gemini', model: res.model, usedModel: res.model, success: true, latency: Date.now() - start, status: 'Working' };
        } catch (e: any) {
          return { name: 'Gemini', model: 'gemini-4-hydrogen', usedModel: 'gemini-4-hydrogen', success: false, latency: Date.now() - start, status: 'Error', error: e.message };
        }
      })(),

      // 2. Groq - Auto-Discover or ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant']
      (async () => {
        const key = resolveKey('Groq', manualKeys);
        if (!key) return { name: 'Groq', model: 'llama-3.1-8b-instant', usedModel: 'llama-3.1-8b-instant', success: false, latency: null, status: '❌ NO KEY', error: 'No Key Provided' };
        const start = Date.now();
        try {
          const res = await callGroq(key, testPrompt);
          return { name: 'Groq', model: res.model, usedModel: res.model, success: true, latency: Date.now() - start, status: 'Working' };
        } catch (e: any) {
          return { name: 'Groq', model: 'llama-3.1-8b-instant', usedModel: 'llama-3.1-8b-instant', success: false, latency: Date.now() - start, status: 'Error', error: e.message };
        }
      })(),

      // 3. Mistral - Auto-Discover or ['mistral-small-latest', 'mistral-medium-latest'] + 429 Protection (YELLOW, never red Error)
      (async () => {
        const key = resolveKey('Mistral', manualKeys);
        if (!key) return { name: 'Mistral', model: 'mistral-small-latest', usedModel: 'mistral-small-latest', success: false, latency: null, status: 'NOT CONFIGURED - No Key', error: '' };

        // If auto-retry succeeded and limit expired
        if (mistralLastWorkingResult && Date.now() >= mistralRateLimitUntil) {
          return {
            name: 'Mistral',
            model: mistralLastWorkingResult.model,
            usedModel: mistralLastWorkingResult.model,
            success: true,
            latency: mistralLastWorkingResult.latency,
            status: 'Working'
          };
        }

        // If currently in rate-limit cooldown
        if (Date.now() < mistralRateLimitUntil) {
          if (!mistralRetryExhausted) scheduleMistralAutoRetry(key);
          const statusLabel = mistralRetryExhausted ? 'Rate Limited - Will Retry' : 'Waiting - Retry in 60s';
          return {
            name: 'Mistral',
            model: 'mistral-small-latest',
            usedModel: 'mistral-small-latest',
            success: false,
            latency: null,
            status: statusLabel,
            error: statusLabel
          };
        }

        const start = Date.now();
        try {
          const res = await callMistral(key, testPrompt);
          mistralLastWorkingResult = { model: res.model, latency: Date.now() - start };
          mistralRetryExhausted = false;
          return { name: 'Mistral', model: res.model, usedModel: res.model, success: true, latency: Date.now() - start, status: 'Working' };
        } catch (e: any) {
          const isRateLimit = e.message && (e.message.includes('Rate Limit') || e.message.includes('429'));
          if (isRateLimit) {
            mistralRateLimitUntil = Date.now() + 60000;
            scheduleMistralAutoRetry(key);
            const statusLabel = mistralRetryExhausted ? 'Rate Limited - Will Retry' : 'Waiting - Retry in 60s';
            return {
              name: 'Mistral',
              model: 'mistral-small-latest',
              usedModel: 'mistral-small-latest',
              success: false,
              latency: null,
              status: statusLabel,
              error: statusLabel
            };
          }
          return { name: 'Mistral', model: 'mistral-small-latest', usedModel: 'mistral-small-latest', success: false, latency: Date.now() - start, status: 'Error', error: e.message };
        }
      })(),

      // 4. Sarvam - sarvam-105b via /v2/chat/completions (Bearer + api-subscription-key)
      (async () => {
        const key = resolveKey('Sarvam', manualKeys);
        if (!key) return { name: 'Sarvam', model: 'sarvam-105b', usedModel: 'sarvam-105b', success: false, latency: null, status: '❌ NO KEY', error: 'No Key Provided' };
        const start = Date.now();
        try {
          const res = await callSarvam(key, testPrompt);
          return { name: 'Sarvam', model: res.model, usedModel: res.model, success: true, latency: Date.now() - start, status: 'Working' };
        } catch (e: any) {
          return { name: 'Sarvam', model: 'sarvam-105b', usedModel: 'sarvam-105b', success: false, latency: Date.now() - start, status: 'Error', error: e.message };
        }
      })(),

      // 5. NVIDIA - Auto-Discover or ['meta/llama-3.1-405b-instruct', 'meta/llama-3.1-70b-instruct', 'nvidia/llama-3.1-nemotron-70b-instruct']
      (async () => {
        const key = resolveKey('NVIDIA', manualKeys);
        if (!key) return { name: 'NVIDIA', model: 'meta/llama-3.1-70b-instruct', usedModel: 'meta/llama-3.1-70b-instruct', success: false, latency: null, status: '❌ NO KEY', error: 'No Key Provided' };
        const start = Date.now();
        try {
          const res = await callNvidia(key, testPrompt);
          return { name: 'NVIDIA', model: res.model, usedModel: res.model, success: true, latency: Date.now() - start, status: 'Working' };
        } catch (e: any) {
          return { name: 'NVIDIA', model: 'meta/llama-3.1-70b-instruct', usedModel: 'meta/llama-3.1-70b-instruct', success: false, latency: Date.now() - start, status: 'Error', error: e.message };
        }
      })(),

      // 6. Cloudflare - GREY Not Configured when Account ID missing; tests once when configured
      (async () => {
        const key = resolveKey('Cloudflare', manualKeys);
        const accountId = resolveCloudflareAccountId(manualKeys);
        if (!key || !accountId) {
          return {
            name: 'Cloudflare',
            model: '@cf/meta/llama-3.1-8b-instruct',
            usedModel: '@cf/meta/llama-3.1-8b-instruct',
            success: false,
            latency: null,
            status: 'Cloudflare ID Missing - Add in Secrets',
            error: '',
            notConfigured: true
          };
        }
        const start = Date.now();
        try {
          const res = await callCloudflare(key, testPrompt, manualKeys);
          return { name: 'Cloudflare', model: res.model, usedModel: res.model, success: true, latency: Date.now() - start, status: 'Working' };
        } catch (e: any) {
          return {
            name: 'Cloudflare',
            model: '@cf/meta/llama-3.1-8b-instruct',
            usedModel: '@cf/meta/llama-3.1-8b-instruct',
            success: false,
            latency: Date.now() - start,
            status: 'Account ID Wrong - Check',
            error: 'Account ID Wrong - Check'
          };
        }
      })(),

      // 7. OpenRouter - Auto-Discover Free models (pricing.prompt == 0)
      (async () => {
        const key = resolveKey('OpenRouter', manualKeys);
        if (!key) return { name: 'OpenRouter', model: 'meta-llama/llama-3.1-8b-instruct:free', usedModel: 'meta-llama/llama-3.1-8b-instruct:free', success: false, latency: null, status: 'NOT CONFIGURED - No Key', error: '' };
        const start = Date.now();
        try {
          const res = await callOpenRouter(key, testPrompt);
          return { name: 'OpenRouter', model: res.model, usedModel: res.model, success: true, latency: Date.now() - start, status: 'Working' };
        } catch (e: any) {
          return { name: 'OpenRouter', model: 'meta-llama/llama-3.1-8b-instruct:free', usedModel: 'meta-llama/llama-3.1-8b-instruct:free', success: false, latency: Date.now() - start, status: 'Error', error: e.message };
        }
      })(),

      // 8. Cohere - Auto-Discover command models or ['command-r7b', 'command-r', 'command-light'] (NEVER command-r-plus)
      (async () => {
        const key = resolveKey('Cohere', manualKeys);
        if (!key) return { name: 'Cohere', model: 'command-r7b', usedModel: 'command-r7b', success: false, latency: null, status: 'NOT CONFIGURED - No Key', error: '' };
        const start = Date.now();
        try {
          const res = await callCohere(key, testPrompt);
          return { name: 'Cohere', model: res.model, usedModel: res.model, success: true, latency: Date.now() - start, status: 'Working' };
        } catch (e: any) {
          return { name: 'Cohere', model: 'command-r7b', usedModel: 'command-r7b', success: false, latency: Date.now() - start, status: 'Error', error: e.message };
        }
      })(),

      // 9. Voyage (Embeddings) - Auto-disable on 401 until key updated or manual Test All
      (async () => {
        const key = resolveKey('Voyage', manualKeys);
        if (!key) {
          return { name: 'Voyage', model: 'voyage-4-lite', usedModel: 'voyage-4-lite', success: false, latency: null, status: 'NOT CONFIGURED - No Key', error: '' };
        }
        const keyHash = simpleHash(key);
        const allowRetry = Boolean(body?.retryDisabled || body?.testProvider === 'Voyage' || voyageDisabledKeyHash !== keyHash);
        if (voyageDisabledKeyHash === keyHash && !allowRetry) {
          return {
            name: 'Voyage',
            model: 'voyage-4-lite',
            usedModel: 'voyage-4-lite',
            success: false,
            latency: null,
            status: 'Voyage Key Invalid - Check Secrets',
            error: voyageLastErrorMsg || 'Voyage Key Invalid - Check Secrets',
            disabled: true
          };
        }
        const start = Date.now();
        try {
          const res = await probeVoyage(key);
          voyageDisabledKeyHash = '';
          voyageLastErrorMsg = '';
          return { name: 'Voyage', model: res.model, usedModel: res.model, success: true, latency: res.latency, status: 'Working (RAG Embeddings)' };
        } catch (e: any) {
          const msg = String(e?.message || 'Error');
          const is401 = /401|invalid|unauthorized/i.test(msg);
          if (is401) {
            voyageDisabledKeyHash = keyHash;
            voyageLastErrorMsg = 'Voyage Key Invalid - Check Secrets';
            return {
              name: 'Voyage',
              model: 'voyage-4-lite',
              usedModel: 'voyage-4-lite',
              success: false,
              latency: Date.now() - start,
              status: 'Voyage Key Invalid - Check Secrets',
              error: voyageLastErrorMsg,
              disabled: true
            };
          }
          return { name: 'Voyage', model: 'voyage-4-lite', usedModel: 'voyage-4-lite', success: false, latency: Date.now() - start, status: 'Error', error: msg };
        }
      })(),

      // 10. GitHub Models - Auto-Discover + Handle text "OK" & JSON both
      (async () => {
        const key = resolveKey('GitHub', manualKeys);
        if (!key) return { name: 'GitHub', model: 'openai/gpt-4o-mini', usedModel: 'openai/gpt-4o-mini', success: false, latency: null, status: 'NOT CONFIGURED - No Key', error: '' };
        const start = Date.now();
        try {
          const res = await callGitHub(key, testPrompt);
          return { name: 'GitHub', model: res.model, usedModel: res.model, success: true, latency: Date.now() - start, status: 'Working' };
        } catch (e: any) {
          return { name: 'GitHub', model: 'openai/gpt-4o-mini', usedModel: 'openai/gpt-4o-mini', success: false, latency: Date.now() - start, status: 'Error', error: e.message };
        }
      })(),

      // 11. CoArena - Try .ai + fallback .com + custom endpoint
      (async () => {
        const key = resolveKey('CoArena', manualKeys);
        if (!key) return { name: 'CoArena', model: 'deepseek-chat', usedModel: 'deepseek-chat', success: false, latency: null, status: 'NOT CONFIGURED - No Key', error: '' };
        const epSig = simpleHash(`${key}|${resolveCoArenaEndpoint(manualKeys)}`);
        const allowRetry = Boolean(body?.retryDisabled || body?.testProvider === 'CoArena' || coarenaDisabledKeyHash !== epSig);
        if (coarenaDisabledKeyHash === epSig && !allowRetry) {
          return {
            name: 'CoArena',
            model: 'deepseek-chat',
            usedModel: 'deepseek-chat',
            success: false,
            latency: null,
            status: 'NOT CONFIGURED - Add Endpoint',
            error: ''
          };
        }
        const start = Date.now();
        try {
          const res = await callCoArena(key, testPrompt, manualKeys);
          coarenaDisabledKeyHash = '';
          return { name: 'CoArena', model: res.model, usedModel: res.model, success: true, latency: Date.now() - start, status: 'Working' };
        } catch {
          return {
            name: 'CoArena',
            model: 'deepseek-chat',
            usedModel: 'deepseek-chat',
            success: false,
            latency: null,
            status: 'NOT CONFIGURED - Add Endpoint',
            error: ''
          };
        }
      })(),

      // 13. Ollama - Auto-skip in cloud (Ollama Local Only); probe locally only
      (async () => {
        if (isCloudEnvironment()) {
          return {
            name: 'Ollama',
            model: 'llama3.2',
            usedModel: 'llama3.2',
            success: false,
            latency: null,
            status: 'Ollama Local Only',
            error: '',
            localOnly: true
          };
        }
        const probe = await probeOllama();
        if (probe.online) {
          return { name: 'Ollama', model: 'llama3.2', usedModel: 'llama3.2', success: true, latency: probe.latency, status: 'Working' };
        } else {
          return {
            name: 'Ollama',
            model: 'llama3.2',
            usedModel: 'llama3.2',
            success: false,
            latency: null,
            status: 'Ollama Local Only',
            error: '',
            localOnly: true
          };
        }
      })()
    ];

    const results = await Promise.all(testTasks);

    let workingCount = 0;
    let waitingCount = 0;
    let needConfigCount = 0;
    let localOnlyCount = 0;

    for (const r of results as any[]) {
      const st = String(r.status || '');
      const skipSpamLog =
        st.includes('Disabled - Waiting for new key') ||
        st.includes('NOT CONFIGURED') ||
        st.includes('Local Only');
      if (!skipSpamLog) {
        recordServerAiWork(r.name, r.usedModel || r.model || '', 'Health Check', r.latency ?? null, st, r.error);
      }
      if (st.includes('Working')) {
        workingCount++;
      } else if (st.includes('Waiting') || st.includes('Rate Limited') || st.includes('KEY INVALID')) {
        waitingCount++;
      } else if (st.includes('Local Only')) {
        localOnlyCount++;
      } else {
        needConfigCount++;
      }
    }

    const summary = `${workingCount} Working + ${waitingCount} Waiting + ${needConfigCount} Not Configured + ${localOnlyCount} Local Only (${results.length} Providers)`;

    return sendJson(res, 200, {
      success: true,
      testedAt: Date.now(),
      summary,
      results
    });
  } catch (err: any) {
    console.warn('[DWU24 AI Test] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Request failed' });
  }
}

// -------------------------------------------------------------
const OG_IMAGE_CACHE_TTL = 60 * 60 * 1000; // 1 hour
const ogImageCache: Record<string, { url: string; fetchedAt: number }> = {};

async function fetchOgImageFromUrl(articleUrl: string): Promise<string> {
  if (!articleUrl || articleUrl === '#' || !articleUrl.startsWith('http')) return '';
  if (articleUrl.includes('news.google.com/rss/')) return '';
  const now = Date.now();
  const cached = ogImageCache[articleUrl];
  if (cached && now - cached.fetchedAt < OG_IMAGE_CACHE_TTL) {
    return cached.url;
  }

  try {
    const resp = await fetchWithTimeout(articleUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml'
      }
    }, 2200);
    if (!resp.ok) {
      ogImageCache[articleUrl] = { url: '', fetchedAt: now };
      return '';
    }
    const html = (await resp.text()).slice(0, 65000);
    const ogMatch =
      html.match(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::secure_url)?["']/i) ||
      html.match(/<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image(?::src)?["']/i);
    let imgUrl = ogMatch?.[1]?.trim() || '';
    if (imgUrl && !imgUrl.startsWith('http')) imgUrl = '';
    if (imgUrl && /(googleusercontent\.com|gstatic\.com|google\.com\/images|favicon|logo-default)/i.test(imgUrl)) {
      imgUrl = '';
    }
    ogImageCache[articleUrl] = { url: imgUrl, fetchedAt: now };
    return imgUrl;
  } catch {
    ogImageCache[articleUrl] = { url: '', fetchedAt: now };
    return '';
  }
}

async function enrichMissingOgImages(items: any[], limit = 18): Promise<void> {
  const candidates = items.filter(it => (!it.image || !it.isRealImage) && it.link && it.link !== '#' && !String(it.link).includes('news.google.com/rss/')).slice(0, limit);
  if (candidates.length === 0) return;
  const BATCH = 6;
  for (let i = 0; i < candidates.length; i += BATCH) {
    const chunk = candidates.slice(i, i + BATCH);
    await Promise.allSettled(
      chunk.map(async (it) => {
        const ogImg = await fetchOgImageFromUrl(it.link);
        if (ogImg) {
          it.image = ogImg;
          it.isRealImage = true;
        }
      })
    );
  }
}

// ROUTE 3: GET /api/rss - Fetch All RSS, batch 8, 7s timeout + 30s retry, cache 2 min
// -------------------------------------------------------------
let rssSyncInFlight: Promise<RssCacheData> | null = null;
const RSS_MAX_CONCURRENT_PER_HOST = 2;
const RSS_DEFAULT_429_COOLDOWN_MS = 10 * 60 * 1000;
const RSS_LAST_GOOD_TTL_MS = 6 * 60 * 60 * 1000;
const RSS_MAX_LAST_GOOD_ENTRIES = 200;

const rssFeedCooldownUntil = new Map<string, number>();
const rssLastGoodFeedCache = new Map<string, { items: any[]; fetchedAt: number }>();
const rssHostInFlight = new Map<string, number>();
const rssHostWaiters = new Map<string, Array<() => void>>();

function getRssHostKey(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return 'unknown-host';
  }
}

function parseRssRetryAfterMs(headerVal: string | null | undefined): number {
  const raw = String(headerVal || '').trim();
  if (!raw) return RSS_DEFAULT_429_COOLDOWN_MS;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(60 * 60 * 1000, Math.max(60 * 1000, Math.round(sec * 1000)));
  }
  const dt = Date.parse(raw);
  if (Number.isFinite(dt)) {
    const diff = dt - Date.now();
    if (diff > 0) return Math.min(60 * 60 * 1000, Math.max(60 * 1000, diff));
  }
  return RSS_DEFAULT_429_COOLDOWN_MS;
}

function acquireRssHostSlot(host: string): Promise<void> {
  const active = rssHostInFlight.get(host) || 0;
  if (active < RSS_MAX_CONCURRENT_PER_HOST) {
    rssHostInFlight.set(host, active + 1);
    return Promise.resolve();
  }
  return new Promise(resolve => {
    const list = rssHostWaiters.get(host) || [];
    list.push(resolve);
    rssHostWaiters.set(host, list);
  });
}

function releaseRssHostSlot(host: string): void {
  const list = rssHostWaiters.get(host);
  if (list && list.length > 0) {
    const next = list.shift()!;
    if (list.length === 0) rssHostWaiters.delete(host);
    next();
    return;
  }
  const active = (rssHostInFlight.get(host) || 1) - 1;
  if (active <= 0) rssHostInFlight.delete(host);
  else rssHostInFlight.set(host, active);
}

function getRssLastGood(url: string, now = Date.now()): any[] {
  const entry = rssLastGoodFeedCache.get(url);
  if (!entry || !Array.isArray(entry.items) || entry.items.length === 0) return [];
  if (now - entry.fetchedAt > RSS_LAST_GOOD_TTL_MS) {
    rssLastGoodFeedCache.delete(url);
    return [];
  }
  return entry.items;
}

function setRssLastGood(url: string, items: any[], now = Date.now()): void {
  if (!Array.isArray(items) || items.length === 0) return;
  if (!rssLastGoodFeedCache.has(url) && rssLastGoodFeedCache.size >= RSS_MAX_LAST_GOOD_ENTRIES) {
    const oldestKey = rssLastGoodFeedCache.keys().next().value;
    if (oldestKey) rssLastGoodFeedCache.delete(oldestKey);
  }
  rssLastGoodFeedCache.set(url, { items, fetchedAt: now });
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && (b === 0 || b === 168)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedIpAddress(rawIp: string): boolean {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const kind = net.isIP(ip);
  if (kind === 4) return isBlockedIpv4(ip);
  if (kind === 6) {
    if (ip === '::' || ip === '::1') return true;
    const mappedDotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedDotted) return isBlockedIpv4(mappedDotted[1]);
    if (ip.startsWith('::ffff:')) {
      const hex = ip.slice('::ffff:'.length).split(':');
      if (hex.length === 2) {
        const hi = parseInt(hex[0], 16);
        const lo = parseInt(hex[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isBlockedIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
        }
      }
      return true;
    }
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)/.test(ip)) return true;
    return false;
  }
  return true;
}

async function validateSafePublicRssUrl(rawUrl: string): Promise<string | null> {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return null;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return null;
  }

  if (net.isIP(host)) {
    return isBlockedIpAddress(host) ? null : parsed.toString();
  }

  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!Array.isArray(records) || records.length === 0) return null;
    if (records.some(r => isBlockedIpAddress(r.address))) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

async function fetchRssWithSafeRedirects(startUrl: string, headers: Record<string, string>, signal: AbortSignal, maxRedirects = 3): Promise<Response | null> {
  let currentUrl = await validateSafePublicRssUrl(startUrl);
  if (!currentUrl) return null;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const resp = await fetch(currentUrl, { headers, signal, redirect: 'manual' });
    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers?.get?.('location');
      if (!location || hop === maxRedirects) return null;
      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        return null;
      }
      const safeNext = await validateSafePublicRssUrl(nextUrl);
      if (!safeNext) return null;
      currentUrl = safeNext;
      continue;
    }
    return resp;
  }
  return null;
}

const SH_SLOW_MS = 8000;
const SH_COOLDOWN_2_MS = 5 * 60 * 1000;
const SH_COOLDOWN_3_MS = 15 * 60 * 1000;
const SH_COOLDOWN_4_MS = 60 * 60 * 1000;

interface SourceHealthEntry {
  feedId: string;
  source: string;
  hostname: string;
  category: string;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  consecutiveFailures: number;
  lastHttpStatus: number | null;
  lastLatencyMs: number | null;
  lastItemCount: number;
  freshItemCount: number;
  staleItemCount: number;
  duplicateItemCount: number;
  missingImageCount: number;
  missingImagePct: number;
  healthStatus: 'healthy' | 'slow' | 'stale' | 'duplicate-heavy' | 'down' | 'cooldown';
  cooldownUntil: number | null;
}

const sourceHealthMap = new Map<string, SourceHealthEntry>();
const shItemFeedUrl = new WeakMap<object, string>();
let shLastCheckedAt: number | null = null;

function shHashId(str: string): string {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fh-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

function shDetectCategoryAndSource(url: string): { category: string; source: string; hostname: string } {
  const hostname = getRssHostKey(url) || 'unknown';
  const low = String(url || '').toLowerCase();
  let category = 'World';
  if (low.includes('tech') || low.includes('artificial') || low.includes('wired') || low.includes('verge') || low.includes('arstechnica')) category = 'Tech';
  else if (low.includes('sport') || low.includes('cricket') || low.includes('football') || low.includes('espn') || low.includes('olympic')) category = 'Sports';
  else if (low.includes('science') || low.includes('space') || low.includes('nasa') || low.includes('sciencedaily')) category = 'Science';
  else if (low.includes('econom') || low.includes('moneycontrol') || low.includes('business') || low.includes('livemint') || low.includes('cnbc') || low.includes('stock')) category = 'Economy';
  else if (low.includes('politic') || low.includes('election')) category = 'Politics';
  else if (low.includes('entertainment') || low.includes('bollywood') || low.includes('hollywood') || low.includes('variety') || low.includes('deadline')) category = 'Entertainment';
  else if (low.includes('maharashtra') || low.includes('lokmat') || low.includes('loksatta') || low.includes('esakal') || low.includes('pudhari') || low.includes('tv9marathi')) category = 'Maharashtra';
  else if (low.includes('india') || low.includes('ndtv') || low.includes('timesofindia') || low.includes('indianexpress') || low.includes('thehindu') || low.includes('hindustantimes')) category = 'India';
  const source = hostname.replace(/\.[^.]+$/, '') || hostname;
  return { category, source: hostname, hostname };
}

function shGetEntry(url: string): SourceHealthEntry {
  let entry = sourceHealthMap.get(url);
  if (!entry) {
    const info = shDetectCategoryAndSource(url);
    entry = {
      feedId: shHashId(url),
      source: info.source,
      hostname: info.hostname,
      category: info.category,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      consecutiveFailures: 0,
      lastHttpStatus: null,
      lastLatencyMs: null,
      lastItemCount: 0,
      freshItemCount: 0,
      staleItemCount: 0,
      duplicateItemCount: 0,
      missingImageCount: 0,
      missingImagePct: 0,
      healthStatus: 'healthy',
      cooldownUntil: null,
    };
    sourceHealthMap.set(url, entry);
  }
  return entry;
}

function shGetCooldownDurationMs(failures: number): number {
  if (failures <= 1) return 0;
  if (failures === 2) return SH_COOLDOWN_2_MS;
  if (failures === 3) return SH_COOLDOWN_3_MS;
  return SH_COOLDOWN_4_MS;
}

function shRecordFailure(url: string, status: number | null, latencyMs: number, explicitCooldownMs = 0, now = Date.now()): SourceHealthEntry {
  const entry = shGetEntry(url);
  entry.lastAttemptAt = now;
  entry.lastFailureAt = now;
  entry.consecutiveFailures += 1;
  entry.lastHttpStatus = status;
  entry.lastLatencyMs = latencyMs;
  const cdMs = Math.min(SH_COOLDOWN_4_MS, Math.max(explicitCooldownMs || 0, shGetCooldownDurationMs(entry.consecutiveFailures)));
  if (cdMs > 0) {
    entry.cooldownUntil = now + cdMs;
    entry.healthStatus = 'cooldown';
    rssFeedCooldownUntil.set(url, entry.cooldownUntil);
  } else {
    entry.cooldownUntil = null;
    entry.healthStatus = 'down';
  }
  shLastCheckedAt = now;
  return entry;
}

function shRecordSuccess(url: string, status: number, latencyMs: number, freshCount: number, staleCount: number, missingImageCount: number, now = Date.now()): SourceHealthEntry {
  const entry = shGetEntry(url);
  entry.lastAttemptAt = now;
  entry.lastSuccessAt = now;
  entry.consecutiveFailures = 0;
  entry.cooldownUntil = null;
  rssFeedCooldownUntil.delete(url);
  entry.lastHttpStatus = status;
  entry.lastLatencyMs = latencyMs;
  entry.freshItemCount = freshCount;
  entry.staleItemCount = staleCount;
  entry.lastItemCount = freshCount + staleCount;
  entry.duplicateItemCount = 0;
  entry.missingImageCount = missingImageCount;
  entry.missingImagePct = freshCount > 0 ? Math.round((missingImageCount / freshCount) * 100) : 0;

  if ((staleCount > 0 && freshCount === 0) || (staleCount > freshCount && entry.lastItemCount > 0)) {
    entry.healthStatus = 'stale';
  } else if (freshCount === 0) {
    entry.healthStatus = 'down';
  } else if (latencyMs > SH_SLOW_MS) {
    entry.healthStatus = 'slow';
  } else {
    entry.healthStatus = 'healthy';
  }
  shLastCheckedAt = now;
  return entry;
}

function shApplyDuplicateStats(dupByUrl: Map<string, number>, totalByUrl: Map<string, number>) {
  for (const [url, total] of totalByUrl.entries()) {
    const entry = sourceHealthMap.get(url);
    if (!entry) continue;
    const dupCount = dupByUrl.get(url) || 0;
    entry.duplicateItemCount = dupCount;
    if (total >= 2 && dupCount > total / 2 && (entry.healthStatus === 'healthy' || entry.healthStatus === 'slow')) {
      entry.healthStatus = 'duplicate-heavy';
    }
  }
}

function shBuildCategoryProbeSet(urls: string[], now = Date.now()): Set<string> {
  const byCategory = new Map<string, Array<{ url: string; entry: SourceHealthEntry }>>();
  for (const url of urls) {
    const entry = shGetEntry(url);
    const cat = entry.category || 'World';
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat)!.push({ url, entry });
  }
  const probeSet = new Set<string>();
  for (const list of byCategory.values()) {
    if (list.length === 0) continue;
    const hasEligible = list.some(({ url, entry }) => {
      const cd = Math.max(entry.cooldownUntil || 0, rssFeedCooldownUntil.get(url) || 0);
      return cd <= now;
    });
    if (!hasEligible) {
      let oldest = list[0];
      let minCd = Math.max(oldest.entry.cooldownUntil || 0, rssFeedCooldownUntil.get(oldest.url) || 0);
      for (let i = 1; i < list.length; i++) {
        const cd = Math.max(list[i].entry.cooldownUntil || 0, rssFeedCooldownUntil.get(list[i].url) || 0);
        if (cd < minCd) {
          minCd = cd;
          oldest = list[i];
        }
      }
      probeSet.add(oldest.url);
    }
  }
  return probeSet;
}

function shShouldSkipFeed(url: string, now = Date.now(), probeSet?: Set<string>): boolean {
  if (probeSet && probeSet.has(url)) return false;
  const entry = sourceHealthMap.get(url);
  const cd = Math.max(entry?.cooldownUntil || 0, rssFeedCooldownUntil.get(url) || 0);
  return cd > now;
}

export function getSourceHealthSummary(urls: string[] = [], includeSources = false, now = Date.now()) {
  let healthyFeeds = 0;
  let slowFeeds = 0;
  let staleFeeds = 0;
  let duplicateHeavyFeeds = 0;
  let downFeeds = 0;
  let cooldownFeeds = 0;
  const targetUrls = urls.length > 0 ? urls : Array.from(sourceHealthMap.keys());
  const sources: SourceHealthEntry[] = [];
  for (const url of targetUrls) {
    const entry = shGetEntry(url);
    const activeCd = Math.max(entry.cooldownUntil || 0, rssFeedCooldownUntil.get(url) || 0);
    const status = activeCd > now ? 'cooldown' : entry.healthStatus;
    if (status === 'cooldown') cooldownFeeds += 1;
    else if (status === 'down') downFeeds += 1;
    else if (status === 'stale') staleFeeds += 1;
    else if (status === 'duplicate-heavy') duplicateHeavyFeeds += 1;
    else if (status === 'slow') slowFeeds += 1;
    else healthyFeeds += 1;
    if (includeSources) {
      sources.push({ ...entry, healthStatus: status, cooldownUntil: activeCd > now ? activeCd : null });
    }
  }
  return {
    storageMode: 'in-memory',
    totalFeeds: targetUrls.length,
    healthyFeeds,
    slowFeeds,
    staleFeeds,
    duplicateHeavyFeeds,
    downFeeds,
    cooldownFeeds,
    lastCheckedAt: shLastCheckedAt,
    ...(includeSources ? { sources } : {}),
  };
}

async function fetchSingleRssFeed(rssUrl: string, probeSet?: Set<string>): Promise<any[]> {
  const now = Date.now();
  if (shShouldSkipFeed(rssUrl, now, probeSet)) {
    return getRssLastGood(rssUrl, now);
  }

  const host = getRssHostKey(rssUrl);
  await acquireRssHostSlot(host);
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'application/rss+xml, application/xml, text/xml, */*'
  };

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const reqStart = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        const resp = await fetchRssWithSafeRedirects(rssUrl, headers, controller.signal, 3);
        if (!resp) {
          clearTimeout(timer);
          shRecordFailure(rssUrl, null, Date.now() - reqStart, 0, Date.now());
          return getRssLastGood(rssUrl);
        }
        const latencyMs = Date.now() - reqStart;
        if (resp.status === 429) {
          clearTimeout(timer);
          const cooldownMs = parseRssRetryAfterMs(resp.headers?.get?.('retry-after'));
          shRecordFailure(rssUrl, 429, latencyMs, cooldownMs, Date.now());
          console.warn(`[DWU24 RSS] Publisher rate-limited (${host}); cooling down.`);
          return getRssLastGood(rssUrl);
        }
        if (!resp.ok) {
          clearTimeout(timer);
          if (resp.status >= 500 && attempt === 0) {
            await new Promise(r => setTimeout(r, 300));
            continue;
          }
          shRecordFailure(rssUrl, resp.status, latencyMs, 0, Date.now());
          return getRssLastGood(rssUrl);
        }
        const text = await resp.text();
        clearTimeout(timer);
        const healthStats = { freshCount: 0, staleCount: 0, missingImageCount: 0 };
        const parsed = parseXmlFeed(text, rssUrl, healthStats);
        if (parsed.length > 0 || healthStats.staleCount > 0) {
          shRecordSuccess(rssUrl, resp.status, Date.now() - reqStart, healthStats.freshCount, healthStats.staleCount, healthStats.missingImageCount, Date.now());
        } else {
          shRecordFailure(rssUrl, resp.status, Date.now() - reqStart, 0, Date.now());
        }
        if (parsed.length > 0) {
          for (const it of parsed) {
            if (it && typeof it === 'object') shItemFeedUrl.set(it, rssUrl);
          }
          setRssLastGood(rssUrl, parsed);
          return parsed;
        }
        return getRssLastGood(rssUrl);
      } catch {
        clearTimeout(timer);
        if (attempt === 0) {
          await new Promise(r => setTimeout(r, 300));
          continue;
        }
        shRecordFailure(rssUrl, null, Date.now() - reqStart, 0, Date.now());
        return getRssLastGood(rssUrl);
      }
    }
    return getRssLastGood(rssUrl);
  } finally {
    releaseRssHostSlot(host);
  }
}

async function refreshAllRssFeeds(extraFeeds: string[] = []): Promise<RssCacheData> {
  if (rssSyncInFlight) {
    return rssSyncInFlight;
  }

  rssSyncInFlight = (async () => {
    const now = Date.now();
    const baseFeedPool = consecutiveRssFailures >= 3 ? BACKUP_GOOGLE_RSS_FEEDS : ALL_67_RSS_FEEDS;
    if (consecutiveRssFailures >= 3) {
      usingBackupRss = true;
      addAlert('Primary RSS failed 3 times - Switched to Google News Backup RSS', 'warning');
    }
    const feeds = Array.from(new Set([...baseFeedPool, ...extraFeeds]));
    const allNews: any[] = [];
    let failedFeedCount = 0;
    let worldCount = 0;
    let indiaCount = 0;
    let maharashtraCount = 0;
    let usaCount = 0;
    let ukCount = 0;
    let europeCount = 0;
    let asiaCount = 0;
    let middleEastCount = 0;
    let sportsCount = 0;
    let techCount = 0;
    let businessCount = 0;
    let entertainmentCount = 0;

    const probeSet = shBuildCategoryProbeSet(feeds, now);
    // Process in parallel batches of 20 feeds (if one fails, others continue smoothly)
    const BATCH_SIZE = 20;
    for (let i = 0; i < feeds.length; i += BATCH_SIZE) {
      const batch = feeds.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.allSettled(batch.map(url => fetchSingleRssFeed(url, probeSet)));

      for (let j = 0; j < batchResults.length; j++) {
        const itemRes = batchResults[j];
        const feedUrl = batch[j];
        const fLower = feedUrl.toLowerCase();
        const itemCount = itemRes.status === 'fulfilled' && Array.isArray(itemRes.value) ? itemRes.value.length : 0;
        if (itemCount === 0) failedFeedCount++;
        let hostName = feedUrl;
        try { hostName = new URL(feedUrl).hostname.replace(/^www\./, ''); } catch {}
        rssFetchAudit.unshift({
          source: hostName,
          url: feedUrl,
          count: itemCount,
          fetchedAt: new Date().toLocaleTimeString(),
          status: itemCount > 0 ? 'OK' : 'Empty/Failed'
        });
        if (rssFetchAudit.length > 40) rssFetchAudit.pop();

        if (itemRes.status === 'fulfilled' && Array.isArray(itemRes.value)) {
          const items = itemRes.value;
          allNews.push(...items);

          if (fLower.includes('world') || fLower.includes('reuters') || fLower.includes('apnews') || fLower.includes('aljazeera')) {
            worldCount += items.length;
          } else if (fLower.includes('india') || fLower.includes('ndtv') || fLower.includes('timesofindia') || fLower.includes('indianexpress') || fLower.includes('hindustantimes')) {
            indiaCount += items.length;
          } else if (fLower.includes('lokmat') || fLower.includes('esakal') || fLower.includes('loksatta') || fLower.includes('abplive') || fLower.includes('tv9marathi') || fLower.includes('pudhari') || fLower.includes('maharashtra') || fLower.includes('kolhapur') || fLower.includes('pune') || fLower.includes('satara')) {
            maharashtraCount += items.length;
          } else if (fLower.includes('usatoday') || fLower.includes('washingtonpost') || fLower.includes('gl=us')) {
            usaCount += items.length;
          } else if (fLower.includes('bbci.co.uk/news/uk') || fLower.includes('gl=gb')) {
            ukCount += items.length;
          } else if (fLower.includes('dw.com') || fLower.includes('euronews') || fLower.includes('france24') || fLower.includes('gl=de') || fLower.includes('gl=fr')) {
            europeCount += items.length;
          } else if (fLower.includes('japantimes') || fLower.includes('koreaherald') || fLower.includes('dawn') || fLower.includes('gl=jp') || fLower.includes('gl=cn')) {
            asiaCount += items.length;
          } else if (fLower.includes('arabnews') || fLower.includes('gulfnews') || fLower.includes('gl=ae') || fLower.includes('gl=sa')) {
            middleEastCount += items.length;
          } else if (fLower.includes('sport') || fLower.includes('espn') || fLower.includes('cricinfo')) {
            sportsCount += items.length;
          } else if (fLower.includes('techcrunch') || fLower.includes('wired') || fLower.includes('verge') || fLower.includes('gadgets360')) {
            techCount += items.length;
          } else if (fLower.includes('bloomberg') || fLower.includes('economictimes') || fLower.includes('moneycontrol') || fLower.includes('forbes') || fLower.includes('cnbc')) {
            businessCount += items.length;
          } else if (fLower.includes('bollywood') || fLower.includes('hollywood') || fLower.includes('variety') || fLower.includes('deadline')) {
            entertainmentCount += items.length;
          } else {
            worldCount += items.length;
          }
        }
      }
    }

    // Previous keys for detecting genuinely new arrivals
    const prevKeySet = new Set<string>(
      (rssCache?.news || []).map(x => normalizeHeadlineKey(x?.title?.en || x?.id || ''))
    );

    // Smart Deduplication across sources: exact normalized key OR >80% token similarity -> Merge into 1 card
    const uniqueMap = new Map<string, any>();
    const tokenBuckets: Array<{ normKey: string; tokens: Set<string> }> = [];
    const seenIds = new Set<string>();
    const shDupByUrl = new Map<string, number>();
    const shTotalByUrl = new Map<string, number>();

    for (const item of allNews) {
      const srcFeedUrl = item && typeof item === 'object' ? shItemFeedUrl.get(item) : undefined;
      if (srcFeedUrl) shTotalByUrl.set(srcFeedUrl, (shTotalByUrl.get(srcFeedUrl) || 0) + 1);
      const rawTitle = item.title?.en || item.id || '';
      let normKey = normalizeHeadlineKey(rawTitle) || String(item.id || '');
      const itemId = String(item.id || '');
      const tokens = getTitleTokens(normKey);

      let existing = uniqueMap.get(normKey);
      if (!existing && tokens.size >= 3) {
        // Check >80% similarity against recent unique items
        for (let bIdx = tokenBuckets.length - 1; bIdx >= Math.max(0, tokenBuckets.length - 220); bIdx--) {
          const bucket = tokenBuckets[bIdx];
          if (computeTitleSimilarity(tokens, bucket.tokens) >= 0.8) {
            normKey = bucket.normKey;
            existing = uniqueMap.get(normKey);
            break;
          }
        }
      }
      if (existing && srcFeedUrl) {
        shDupByUrl.set(srcFeedUrl, (shDupByUrl.get(srcFeedUrl) || 0) + 1);
      }

      if (!firstSeenMap.has(normKey)) {
        firstSeenMap.set(normKey, now);
      }
      const firstSeenAt = firstSeenMap.get(normKey) || now;

      if (!existing) {
        if (itemId && seenIds.has(itemId)) continue;
        if (itemId) seenIds.add(itemId);
        const srcList = item.source ? [String(item.source)] : ['Verified Source'];
        const created = {
          ...item,
          firstSeenAt,
          sourcesList: srcList,
          sourcesCount: srcList.length
        };
        uniqueMap.set(normKey, created);
        if (tokens.size >= 3) {
          tokenBuckets.push({ normKey, tokens });
        }
      } else {
        const srcSet = new Set<string>(existing.sourcesList || [existing.source]);
        if (item.source) srcSet.add(String(item.source));
        const mergedSources = Array.from(srcSet).filter(Boolean);
        // Keep newest pubDate, real image, and most complete fullStory/summary
        const preferIncomingImg = (!existing.isRealImage && item.isRealImage);
        const preferIncomingStory = ((item.fullStory?.en || '').length > (existing.fullStory?.en || '').length);
        const newestPubDate = Math.max(Number(existing.pubDate || 0), Number(item.pubDate || 0)) || existing.pubDate;
        uniqueMap.set(normKey, {
          ...existing,
          pubDate: newestPubDate,
          image: preferIncomingImg ? item.image : existing.image,
          isRealImage: preferIncomingImg ? item.isRealImage : existing.isRealImage,
          fullStory: preferIncomingStory ? item.fullStory : existing.fullStory,
          summary: preferIncomingStory ? item.summary : existing.summary,
          firstSeenAt: Math.min(existing.firstSeenAt || firstSeenAt, firstSeenAt),
          sourcesList: mergedSources,
          sourcesCount: mergedSources.length,
          source: mergedSources.length > 1
            ? `${mergedSources.slice(0, 3).join(' + ')} (${mergedSources.length})`
            : (mergedSources[0] || 'Verified Source')
        });
      }
    }
    shApplyDuplicateStats(shDupByUrl, shTotalByUrl);

    // Keep firstSeenMap bounded
    if (firstSeenMap.size > 3000) {
      const keys = Array.from(firstSeenMap.keys());
      for (let k = 0; k < keys.length - 1500; k++) {
        firstSeenMap.delete(keys[k]);
      }
    }

    const deduplicatedNews = Array.from(uniqueMap.values())
      .filter(it => isWithinLiveFreshnessWindow(Number(it?.pubDate || 0), now))
      .map(it => {
      const auth = computeSourceScoreServer(it);
      const fc = extractRealFactCheckServer(it);
      return {
        ...it,
        rankScore: computeSmartRankScoreServer(it),
        sourceScore: auth.sourceScore,
        sourceScoreBreakdown: auth.sourceScoreBreakdown,
        sourceTrustStatus: auth.sourceTrustStatus,
        confirmedSources: auth.confirmedSources,
        factCheck: fc
      };
    });
    // Smart Ranking: Rank Score (Freshness 50% + Trust 30% + Location 20% + Breaking 1h boost) -> PubDate tie-break
    deduplicatedNews.sort((a, b) => {
      const aHasDate = Number(a.pubDate || 0) > 0 ? 1 : 0;
      const bHasDate = Number(b.pubDate || 0) > 0 ? 1 : 0;
      return (bHasDate - aHasDate) || (b.rankScore - a.rankScore) || ((b.pubDate || 0) - (a.pubDate || 0));
    });

    // Cross-source event clustering (deterministic, zero AI, honest "Reported by N Sources" metadata)
    applyCrossSourceClustering(deduplicatedNews);

    // Enrich top items missing RSS thumbnails via 1-hour cached og:image lookup
    await enrichMissingOgImages(deduplicatedNews, 18).catch(() => {});

    // Track consecutive failure / backup recovery / real bug state
    lastRssDurationMs = Date.now() - now;
    if (deduplicatedNews.length === 0) {
      consecutiveRssFailures++;
      recordBackendBug('rss_fetch', 'RSS Failed - Zero Stories', 'Backend RSS Engine', 'red', 'Retrying...', 'Restart RSS');
      if (consecutiveRssFailures >= 3 && !usingBackupRss) {
        usingBackupRss = true;
        refreshAllRssFeeds(extraFeeds).catch(() => {});
      }
    } else {
      consecutiveRssFailures = 0;
      resolveBackendBug('rss_fetch');
      if (baseFeedPool === ALL_67_RSS_FEEDS) usingBackupRss = false;
      if (lastRssDurationMs > 15000) {
        recordBackendBug('rss_slow', `RSS Slow - ${(lastRssDurationMs / 1000).toFixed(1)}s`, 'RSS Feeds', 'yellow', 'Warning', 'Check Slow RSS Feed');
      } else {
        resolveBackendBug('rss_slow');
      }
    }

    // Check if genuinely new news arrived -> update sitemap immediately & ping Google/Bing silently
    const hasNewArrival = deduplicatedNews.some(it => {
      const nk = normalizeHeadlineKey(it?.title?.en || it?.id || '');
      return nk && !prevKeySet.has(nk);
    });
    if (hasNewArrival && deduplicatedNews.length > 0) {
      sitemapCache = null; // Sitemap updates instantly (<30s)
      aiSitemapCache = null;
      pingSearchEnginesSitemap().catch(() => {});
    }

    // If RSS failed or majority aborted, retry silently in 30 seconds (never serving empty)
    if ((deduplicatedNews.length === 0 || failedFeedCount > Math.ceil(feeds.length * 0.6)) && !rssRetryTimer) {
      rssRetryTimer = setTimeout(() => {
        rssRetryTimer = null;
        refreshAllRssFeeds().catch(() => {});
      }, 30 * 1000);
    }

    // Preserve previous cache if every feed failed transiently
    if (deduplicatedNews.length === 0 && rssCache && rssCache.news.length > 0) {
      return rssCache;
    }

    const timeString = new Date().toLocaleTimeString();
    const result: RssCacheData = {
      news: deduplicatedNews,
      fetchedAt: now,
      total: deduplicatedNews.length,
      stats: {
        'World': { count: worldCount, lastTime: timeString },
        'India': { count: indiaCount, lastTime: timeString },
        'Maharashtra': { count: maharashtraCount, lastTime: timeString },
        'USA': { count: usaCount, lastTime: timeString },
        'UK': { count: ukCount, lastTime: timeString },
        'Europe': { count: europeCount, lastTime: timeString },
        'Asia': { count: asiaCount, lastTime: timeString },
        'Middle East': { count: middleEastCount, lastTime: timeString },
        'Sports': { count: sportsCount, lastTime: timeString },
        'Tech': { count: techCount, lastTime: timeString },
        'Business': { count: businessCount, lastTime: timeString },
        'Entertainment': { count: entertainmentCount, lastTime: timeString }
      }
    };

    rssCache = result;
    return result;
  })();

  try {
    return await rssSyncInFlight;
  } finally {
    rssSyncInFlight = null;
  }
}

function itemMatchesLocationTerm(item: any, term: string): boolean {
  const cleanTerm = String(term || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!cleanTerm || cleanTerm === 'all world' || cleanTerm === 'all') return true;
  const hay = [
    item?.title?.en,
    item?.summary?.en,
    item?.fullStory?.en,
    item?.country,
    item?.state,
    item?.district,
    item?.taluka,
    item?.village,
    item?.city,
    item?.location,
    item?.source,
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  if (cleanTerm === 'usa') return item?.country?.toLowerCase() === 'usa' || /\b(usa|u\.s\.|united states|america|washington|new york|california|texas)\b/i.test(hay);
  if (cleanTerm === 'uk') return item?.country?.toLowerCase() === 'uk' || /\b(uk|u\.k\.|united kingdom|britain|british|london|england|scotland)\b/i.test(hay);
  if (cleanTerm === 'uae') return item?.country?.toLowerCase() === 'uae' || /\b(uae|dubai|abu dhabi|sharjah|emirates)\b/i.test(hay);
  if (cleanTerm === 'india') return item?.country?.toLowerCase() === 'india' || /\b(india|indian|delhi|mumbai|maharashtra|kolhapur|pune|bengaluru|modi)\b/i.test(hay);
  if (cleanTerm === 'delhi') return /\b(delhi|new delhi)\b/i.test(hay);
  // Word/phrase boundary matching prevents substring false positives (e.g. Man, Wai, Jat, Manchar)
  const escaped = cleanTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?:^|[^a-z0-9\\u0900-\\u097F])${escaped}(?:$|[^a-z0-9\\u0900-\\u097F])`, 'i').test(hay);
}

async function fetchPlaceGoogleRssCached(place: string, lang = 'en'): Promise<any[]> {
  const cleanPlace = String(place || '').trim();
  if (!cleanPlace || cleanPlace.toLowerCase() === 'all world') return [];
  const cacheKey = `geo_${cleanPlace.toLowerCase()}_${lang}`;
  const cached = localNewsCache[cacheKey];
  const now = Date.now();
  if (cached && now - cached.fetchedAt < LOCAL_CACHE_TTL) {
    return cached.items;
  }

  const gl = 'IN';
  const ceid = `${gl}:${lang}`;
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(cleanPlace)}&hl=${lang}&gl=${gl}&ceid=${ceid}`;
  const cooldownAt = rssFeedCooldownUntil.get(rssUrl) || 0;
  if (cooldownAt > now) {
    return (cached && now - cached.fetchedAt <= RSS_LAST_GOOD_TTL_MS) ? cached.items : getRssLastGood(rssUrl, now);
  }

  const host = getRssHostKey(rssUrl);
  await acquireRssHostSlot(host);
  try {
    await throttleGoogleFetch();
    const resp = await fetchWithTimeout(rssUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 DWU24GeoBot/2.0' }
    }, 6000);
    if (resp.status === 429) {
      const cooldownMs = parseRssRetryAfterMs(resp.headers?.get?.('retry-after'));
      rssFeedCooldownUntil.set(rssUrl, Date.now() + cooldownMs);
      console.warn(`[DWU24 Geo RSS] Publisher rate-limited (${host}); cooling down.`);
      return (cached && now - cached.fetchedAt <= RSS_LAST_GOOD_TTL_MS) ? cached.items : getRssLastGood(rssUrl);
    }
    if (resp.ok) {
      const text = await resp.text();
      const parsed = parseXmlFeed(text, rssUrl).map((item: any) => ({ ...item, isLocal: true }));
      if (parsed.length > 0) {
        localNewsCache[cacheKey] = { items: parsed, fetchedAt: now };
        setRssLastGood(rssUrl, parsed, now);
        return parsed;
      }
    }
  } catch {} finally {
    releaseRssHostSlot(host);
  }
  return (cached && now - cached.fetchedAt <= RSS_LAST_GOOD_TTL_MS) ? cached.items : getRssLastGood(rssUrl);
}

export async function handleRssFeeds(req: any, res: any) {
  try {
    const now = Date.now();
    const rawUrl = String(req.url || '');
    const qs = new URLSearchParams(rawUrl.split('?')[1] || '');
    const force = qs.get('force') === 'true';
    const sinceParam = Number(qs.get('since') || '0');
    const country = (qs.get('country') || '').trim();
    const state = (qs.get('state') || '').trim();
    const district = (qs.get('district') || '').trim();
    const taluka = (qs.get('taluka') || '').trim();
    const village = (qs.get('village') || '').trim();

    let data: RssCacheData;
    if (!force && rssCache && (now - rssCache.fetchedAt < RSS_CACHE_TTL)) {
      data = rssCache;
    } else {
      data = await refreshAllRssFeeds();
    }

    const hasGeoFilter = Boolean(
      (country && country.toLowerCase() !== 'all world' && country.toLowerCase() !== 'all') ||
      state || district || taluka || village
    );

    if (!hasGeoFilter) {
      const newsList = data.news || [];
      const poolStats = computeLivePoolStats(newsList, now);
      const servedFromCache = !force && rssCache === data && (now - rssCache.fetchedAt < RSS_CACHE_TTL);
      const newItems = sinceParam > 0
        ? newsList.filter((it: any) => Number(it?.firstSeenAt || it?.pubDate || 0) > sinceParam)
        : [];
      const latestPub = newsList[0]?.pubDate;
      if (latestPub && !isNaN(latestPub)) {
        res.setHeader('Last-Modified', new Date(latestPub).toUTCString());
      }
      res.setHeader('Cache-Control', 'public, max-age=60');
      return sendJson(res, 200, {
        ...data,
        total: poolStats.livePoolCount,
        livePoolCount: poolStats.livePoolCount,
        breakingCount: poolStats.breakingCount,
        sourceCount: poolStats.sourceCount,
        countryCount: poolStats.countryCount,
        checkedAt: data.fetchedAt,
        cached: servedFromCache,
        newCount: newItems.length,
        newItems: newItems.slice(0, 20),
        nextFetchAt: engineStatus.nextRun,
        showingCached: usingBackupRss || consecutiveRssFailures > 0,
        usingBackupRss
      });
    }

    // Build fallback hierarchy from deepest selected place up to country
    const levels: Array<{ level: 'village' | 'taluka' | 'district' | 'state' | 'country'; place: string }> = [];
    if (village) levels.push({ level: 'village', place: village });
    if (taluka) levels.push({ level: 'taluka', place: taluka });
    if (district) levels.push({ level: 'district', place: district });
    if (state) levels.push({ level: 'state', place: state });
    if (country && country.toLowerCase() !== 'all world' && country.toLowerCase() !== 'all') {
      levels.push({ level: 'country', place: country });
    }

    const requested = levels[0];
    let pool = [...(data.news || [])];

    // If sub-country place requested, augment with cached/real Google News local RSS for deepest place if sparse
    if (requested && requested.level !== 'country') {
      const initialExact = pool.filter(it => itemMatchesLocationTerm(it, requested.place));
      if (initialExact.length < 2) {
        const extraPlaceItems = await fetchPlaceGoogleRssCached(requested.place, 'en');
        if (extraPlaceItems.length > 0) {
          const seen = new Set(pool.map(p => String(p.link || p.title?.en || p.id)));
          const additions = extraPlaceItems.filter(it => !seen.has(String(it.link || it.title?.en || it.id)));
          pool = [...additions, ...pool];
        }
      }
    }

    let matchedNews: any[] = [];
    let matchedPlace = requested?.place || 'All World';
    let matchedLevel: string = requested?.level || 'world';
    const isSpecificPlace = Boolean(requested && requested.level !== 'country');

    // Exact requested place first; for sub-country place searches only allow district/state fallback (never generic India/World padding)
    const allowedLevels = isSpecificPlace
      ? levels.filter(l => l.level !== 'country')
      : levels;

    for (const lvl of allowedLevels) {
      const hits = pool.filter(it => itemMatchesLocationTerm(it, lvl.place));
      if (hits.length > 0) {
        matchedNews = hits;
        matchedPlace = lvl.place;
        matchedLevel = lvl.level;
        break;
      }
    }

    const fallbackNote = matchedNews.length === 0
      ? (isSpecificPlace ? 'No news for this place right now. Not in Source.' : `No news for ${requested?.place || 'this selection'} right now. Not in Source.`)
      : (requested && matchedPlace.toLowerCase() !== requested.place.toLowerCase())
        ? `No news for ${requested.place} right now. Showing ${matchedLevel} (${matchedPlace}) news.`
        : '';

    const latestPub = matchedNews?.[0]?.pubDate || data.news?.[0]?.pubDate;
    if (latestPub && !isNaN(latestPub)) {
      res.setHeader('Last-Modified', new Date(latestPub).toUTCString());
    }
    res.setHeader('Cache-Control', 'public, max-age=60');
    return sendJson(res, 200, {
      ...data,
      news: matchedNews,
      total: matchedNews.length,
      nextFetchAt: engineStatus.nextRun,
      showingCached: usingBackupRss || consecutiveRssFailures > 0,
      filterApplied: {
        country: country || 'All World',
        state,
        district,
        taluka,
        village,
        requestedPlace: requested?.place || 'All World',
        matchedPlace,
        matchedLevel,
        exactCount: matchedNews.length,
        fallbackNote
      }
    });
  } catch (err: any) {
    if (rssCache) {
      return sendJson(res, 200, { ...rssCache, showingCached: true, nextFetchAt: engineStatus.nextRun });
    }
    console.warn('[DWU24 RSS] Request failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Feed unavailable' });
  }
}

// -------------------------------------------------------------
// BACKGROUND ENGINE: 24/7 Always-Live RSS & YouTube Sync + Auto-Restart Watchdog
// -------------------------------------------------------------

let engineStatus = {
  running: true,
  restarting: false,
  lastRun: Date.now(),
  nextRun: Date.now() + 2 * 60 * 1000,
  feedsProcessed: ALL_67_RSS_FEEDS.length + YOUTUBE_RSS_FEEDS.length,
  itemsProcessed: 0,
  activeAiWorkers: 12
};

let bgSyncTimer: any = null;
let bgTop20Timer: any = null;
let bgWatchdogTimer: any = null;
let bgWatchmanAuditTimer: any = null;
let top20SyncInFlight = false;

// Quota-saving 24/7 AI Auto-Enhancer: runs at most once per 5 min on 1 fresh headline
async function autoEnhanceFreshHeadline(deduplicated: any[]) {
  if (!Array.isArray(deduplicated) || deduplicated.length === 0) return;
  if (Date.now() - lastAiAutoEnhanceAt < 5 * 60 * 1000) return;

  const hasAnyKey = ['Groq', 'Gemini', 'Mistral', 'OpenRouter', 'Cohere', 'GitHub', 'Sarvam', 'NVIDIA', 'Grok']
    .some(p => Boolean(resolveKey(p)));
  if (!hasAnyKey) return;

  const candidate = deduplicated.find(it => {
    const k = normalizeHeadlineKey(it?.title?.en || it?.id || '');
    return k && !aiAutoEnhancedKeys.has(k) && it?.title?.en;
  });
  if (!candidate) return;

  const candKey = normalizeHeadlineKey(candidate.title.en);
  aiAutoEnhancedKeys.add(candKey);
  if (aiAutoEnhancedKeys.size > 400) aiAutoEnhancedKeys.clear();
  lastAiAutoEnhanceAt = Date.now();

  const titleEn = String(candidate.title.en);
  const summaryEn = String(candidate.summary?.en || titleEn).slice(0, 280);
  const prompt = `Summarize this real verified news into JSON with keys: "highlights" (2 short bullet strings), "topic" (1-2 word proper noun tag), "mr" (Marathi title keeping English proper nouns), "hi" (Hindi title). Return ONLY valid JSON.\nHeadline: ${titleEn}\nSummary: ${summaryEn}`;
  try {
    const out = await runSingleChainAI(prompt, {}, true, `Summarized "${titleEn.slice(0, 42)}"`);
    if (out.success && out.text) {
      const parsed = extractJsonPayload(out.text);
      if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.highlights) && parsed.highlights.length > 0) {
          candidate.aiHighlights = parsed.highlights.map((h: any) => String(h || '').trim()).filter(Boolean).slice(0, 3);
        }
        if (typeof parsed.topic === 'string' && parsed.topic.trim()) {
          candidate.autoTopic = parsed.topic.trim();
        }
        if (typeof parsed.mr === 'string' && parsed.mr.trim()) {
          candidate.title.mr = parsed.mr.trim();
        }
        if (typeof parsed.hi === 'string' && parsed.hi.trim()) {
          candidate.title.hi = parsed.hi.trim();
        }
      }
    }
  } catch {}
}

// Real 5-Min AI System Manager Audit (RSS, Translation, Sitemap, AI Chain) — NEVER fakes bugs
function runSystemWatchmanAudit() {
  const newsLen = rssCache?.news?.length || 0;
  if (consecutiveRssFailures > 0 || newsLen === 0) {
    recordBackendBug('rss_fetch', `RSS Failed (${consecutiveRssFailures}x)`, 'Backend RSS Engine', 'red', 'Retrying...', 'Restart RSS');
  } else {
    resolveBackendBug('rss_fetch');
  }

  if (lastTranslateFailed) {
    recordBackendBug('translate_err', 'Translation AI Unavailable', 'Translation Engine', 'yellow', 'Warning', 'Check AI Key');
  } else {
    resolveBackendBug('translate_err');
  }

  if (lastAiChainFailed) {
    recordBackendBug('ai_chain', 'AI Chain Failed', 'Backend AI Chain', 'red', lastAiChainError.slice(0, 80) || 'Failed', 'Check AI Key');
  } else {
    resolveBackendBug('ai_chain');
  }

  if (lastSitemapError) {
    recordBackendBug('sitemap_err', `Sitemap Error: ${lastSitemapError.slice(0, 60)}`, 'Sitemap XML', 'yellow', 'Warning', 'Clear Cache');
  } else {
    resolveBackendBug('sitemap_err');
  }
}

function loadDiskRssCacheSync() {
  try {
    const filePath = path.resolve(process.cwd(), 'news.json');
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && Array.isArray(parsed.news) && parsed.news.length > 0 && !rssCache) {
        const nowLoad = Date.now();
        const freshNews = parsed.news.filter((it: any) => isWithinLiveFreshnessWindow(Number(it?.pubDate || 0), nowLoad));
        if (freshNews.length > 0) {
          applyCrossSourceClustering(freshNews);
          rssCache = {
            news: freshNews,
            fetchedAt: Number(parsed.fetchedAt || nowLoad),
            total: freshNews.length,
            stats: parsed.stats || {}
          };
          engineStatus.itemsProcessed = freshNews.length;
        }
      }
    }
  } catch (err: any) {
    console.warn('[DWU24 Background Engine] Startup disk cache load skipped:', err.message);
  }
}

export async function runBackgroundSync() {
  try {
    engineStatus.running = true;
    engineStatus.restarting = false;
    const data = await refreshAllRssFeeds(YOUTUBE_RSS_FEEDS);
    const deduplicated = data.news || [];

    engineStatus.lastRun = Date.now();
    engineStatus.nextRun = Date.now() + 2 * 60 * 1000;
    engineStatus.itemsProcessed = deduplicated.length;
    engineStatus.feedsProcessed = ALL_67_RSS_FEEDS.length + YOUTUBE_RSS_FEEDS.length;

    autoEnhanceFreshHeadline(deduplicated).catch(() => {});

    try {
      const payload = {
        fetchedAt: engineStatus.lastRun,
        total: deduplicated.length,
        news: deduplicated,
        stats: data.stats || {}
      };
      fs.writeFileSync(path.resolve(process.cwd(), 'news.json'), JSON.stringify(payload, null, 2), 'utf8');
    } catch (diskErr: any) {
      console.warn('[DWU24 Background Engine] Failed to write news.json to disk:', diskErr.message);
    }
  } catch (err: any) {
    console.warn('[DWU24 Background Engine] Sync error (continuing worker):', err.message);
    engineStatus.nextRun = Date.now() + 30 * 1000;
  }
}

// MAGNET 1: 60-Second Top 20 Fast RSS Poller (Google News + BBC + NDTV + Global Wires)
async function refreshTop20RssFeeds() {
  if (top20SyncInFlight || rssSyncInFlight) return;
  if (!rssCache || !Array.isArray(rssCache.news) || rssCache.news.length === 0) return;
  top20SyncInFlight = true;
  try {
    const now = Date.now();
    const top20Feeds = ALL_67_RSS_FEEDS.slice(0, 20);
    const settled = await Promise.allSettled(top20Feeds.map(url => fetchSingleRssFeed(url)));
    const incoming: any[] = [];
    for (const r of settled) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) {
        incoming.push(...r.value);
      }
    }
    if (incoming.length === 0) return;

    const currentNews = [...rssCache.news];
    const existingByKey = new Map<string, number>();
    currentNews.forEach((it, idx) => {
      const k = normalizeHeadlineKey(it?.title?.en || it?.id || '');
      if (k) existingByKey.set(k, idx);
    });

    let addedCount = 0;
    for (const item of incoming) {
      const rawTitle = item?.title?.en || item?.id || '';
      const normKey = normalizeHeadlineKey(rawTitle);
      if (!normKey) continue;
      if (!firstSeenMap.has(normKey)) {
        firstSeenMap.set(normKey, now);
      }
      const firstSeenAt = firstSeenMap.get(normKey) || now;

      const idx = existingByKey.get(normKey);
      if (idx === undefined) {
        const srcList = item.source ? [String(item.source)] : ['Verified Source'];
        const baseItem = {
          ...item,
          firstSeenAt,
          sourcesList: srcList,
          sourcesCount: srcList.length
        };
        const auth = computeSourceScoreServer(baseItem);
        const fc = extractRealFactCheckServer(baseItem);
        const enriched = {
          ...baseItem,
          rankScore: computeSmartRankScoreServer(baseItem),
          sourceScore: auth.sourceScore,
          sourceScoreBreakdown: auth.sourceScoreBreakdown,
          sourceTrustStatus: auth.sourceTrustStatus,
          confirmedSources: auth.confirmedSources,
          factCheck: fc
        };
        existingByKey.set(normKey, currentNews.length);
        currentNews.unshift(enriched);
        addedCount++;
      } else {
        const ex = currentNews[idx];
        const srcSet = new Set<string>(ex.sourcesList || [ex.source]);
        if (item.source && !srcSet.has(String(item.source))) {
          srcSet.add(String(item.source));
          const mergedSources = Array.from(srcSet).filter(Boolean);
          const updated = {
            ...ex,
            sourcesList: mergedSources,
            sourcesCount: mergedSources.length,
            source: mergedSources.length > 1
              ? `${mergedSources.slice(0, 3).join(' + ')} (${mergedSources.length})`
              : (mergedSources[0] || ex.source)
          };
          const auth = computeSourceScoreServer(updated);
          currentNews[idx] = {
            ...updated,
            rankScore: computeSmartRankScoreServer(updated),
            sourceScore: auth.sourceScore,
            sourceScoreBreakdown: auth.sourceScoreBreakdown,
            sourceTrustStatus: auth.sourceTrustStatus,
            confirmedSources: auth.confirmedSources
          };
        }
      }
    }

    if (addedCount > 0) {
      const freshCurrent = currentNews.filter(it => isWithinLiveFreshnessWindow(Number(it?.pubDate || 0), now));
      freshCurrent.sort((a, b) => {
        const aHasDate = Number(a.pubDate || 0) > 0 ? 1 : 0;
        const bHasDate = Number(b.pubDate || 0) > 0 ? 1 : 0;
        return (bHasDate - aHasDate) || (b.rankScore - a.rankScore) || ((b.pubDate || 0) - (a.pubDate || 0));
      });
      rssCache = {
        ...rssCache,
        fetchedAt: now,
        total: freshCurrent.length,
        news: freshCurrent
      };
      engineStatus.lastRun = now;
      engineStatus.itemsProcessed = freshCurrent.length;
      sitemapCache = null; // 30s sitemap fresh invalidation
      aiSitemapCache = null;
      pingSearchEnginesSitemap().catch(() => {});
    }
  } catch {}
  finally {
    top20SyncInFlight = false;
  }
}

export function startBackgroundEngine() {
  loadDiskRssCacheSync();
  runBackgroundSync();
  if (bgSyncTimer) clearInterval(bgSyncTimer);
  bgSyncTimer = setInterval(() => {
    runBackgroundSync();
  }, 2 * 60 * 1000);

  // MAGNET 1: Top 20 RSS sources (Google News, BBC, NDTV) every 60 seconds
  if (bgTop20Timer) clearInterval(bgTop20Timer);
  bgTop20Timer = setInterval(() => {
    refreshTop20RssFeeds();
  }, 60 * 1000);

  // Watchdog: check every 30s — if worker stalled/stopped, auto-restart within 30s
  if (bgWatchdogTimer) clearInterval(bgWatchdogTimer);
  bgWatchdogTimer = setInterval(() => {
    const stale = Date.now() - engineStatus.lastRun > 4.5 * 60 * 1000;
    if (!engineStatus.running || stale) {
      engineStatus.restarting = true;
      addAlert('Worker Stopped - Restarting...', 'warning');
      setTimeout(() => {
        runBackgroundSync();
      }, 1000);
    }
  }, 30 * 1000);

  // 5-min AI System Watchman Manager (checks real RSS, translation, sitemap, AI chain)
  if (bgWatchmanAuditTimer) clearInterval(bgWatchmanAuditTimer);
  bgWatchmanAuditTimer = setInterval(() => {
    runSystemWatchmanAudit();
  }, 5 * 60 * 1000);
}

// -------------------------------------------------------------
// LIVE SCORE ENGINE: 100% Real Free Sources (Cricket, Football, Tennis, Volleyball, Basketball, Hockey)
// 30-second memory cache + background worker - NEVER fakes scores
// -------------------------------------------------------------
export interface LiveScoreItem {
  id: string;
  sport: 'cricket' | 'football' | 'tennis' | 'volleyball' | 'basketball' | 'kabaddi' | 'hockey';
  sportIcon: string;
  league: string;
  title: string;
  teamA: string;
  teamB: string;
  scoreA: string;
  scoreB: string;
  scoreLine: string;
  statusDetail: string;
  timeText: string;
  isLive: boolean;
  source: string;
  url: string;
  updatedAt: number;
  timeline: Array<{ time: string; text: string }>;
  moments: Array<{ type: string; text: string }>;
}

interface LiveScoreCacheState {
  liveMatches: LiveScoreItem[];
  nextMatch: LiveScoreItem | null;
  lastResult?: LiveScoreItem | null;
  availableSports: string[];
  updatedAt: number;
  signature: string;
  updating: boolean;
  statusMessage: string;
}

const LIVE_SCORE_CACHE_TTL = 30 * 1000;
let liveScoreCache: LiveScoreCacheState | null = null;
let liveScoreInFlight: Promise<LiveScoreCacheState> | null = null;
let liveScoreTimer: any = null;
const liveScoreTimelineMap = new Map<string, { lastScore: string; timeline: Array<{ time: string; text: string }>; moments: Array<{ type: string; text: string }> }>();

const SPORT_ICONS: Record<string, string> = {
  cricket: '🏏',
  football: '⚽',
  tennis: '🎾',
  volleyball: '🏐',
  basketball: '🏀',
  kabaddi: '🤼',
  hockey: '🏒'
};

function decodeBasicXml(s: string): string {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function recordLiveMoment(matchId: string, scoreLine: string, sport: string, statusDetail: string) {
  const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  let entry = liveScoreTimelineMap.get(matchId);
  if (!entry) {
    entry = {
      lastScore: scoreLine,
      timeline: [{ time: nowTime, text: `${scoreLine}${statusDetail ? ` (${statusDetail})` : ''}` }],
      moments: []
    };
    liveScoreTimelineMap.set(matchId, entry);
    return entry;
  }
  if (entry.lastScore !== scoreLine) {
    // Detect real moment changes from actual score delta
    let momentType = sport === 'cricket' ? '🏏 Run Update' : sport === 'football' ? '⚽ Goal / Score' : '🏅 Point Update';
    if (sport === 'cricket') {
      const oldWkts = (entry.lastScore.match(/\/(\d+)/g) || []).join(',');
      const newWkts = (scoreLine.match(/\/(\d+)/g) || []).join(',');
      if (oldWkts !== newWkts) {
        momentType = '🎯 Wicket!';
      }
    }
    entry.moments.unshift({ type: momentType, text: `${nowTime} — ${scoreLine}` });
    if (entry.moments.length > 15) entry.moments.pop();
    entry.timeline.unshift({ time: nowTime, text: `${scoreLine}${statusDetail ? ` (${statusDetail})` : ''}` });
    if (entry.timeline.length > 20) entry.timeline.pop();
    entry.lastScore = scoreLine;
  }
  if (liveScoreTimelineMap.size > 400) {
    const firstKey = liveScoreTimelineMap.keys().next().value;
    if (firstKey) liveScoreTimelineMap.delete(firstKey);
  }
  return entry;
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 3500): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'DWU24-LiveScore/1.0', Accept: 'application/json,text/xml,application/xml,*/*' },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    clearTimeout(timer);
    return null;
  }
}

async function fetchTextWithTimeout(url: string, timeoutMs = 3500): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'DWU24-LiveScore/1.0', Accept: 'application/rss+xml,application/xml,text/xml,*/*' },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return '';
    return await resp.text();
  } catch {
    clearTimeout(timer);
    return '';
  }
}

function parseCricinfoLiveRss(xmlText: string, nowTs: number): LiveScoreItem[] {
  if (!xmlText || !xmlText.includes('<item>')) return [];
  const items: LiveScoreItem[] = [];
  const blocks = xmlText.match(/<item>[\s\S]*?<\/item>/g) || [];
  for (const blk of blocks) {
    const rawTitle = decodeBasicXml((blk.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
    const rawLink = decodeBasicXml((blk.match(/<link>([\s\S]*?)<\/link>/i) || [])[1] || '');
    if (!rawTitle) continue;

    const parts = rawTitle.split(/\s+v(?:s)?\s+/i);
    const sideA = (parts[0] || rawTitle).trim();
    const sideB = (parts[1] || '').trim();
    const splitSide = (s: string) => {
      if (!s) return { team: '', score: '' };
      const m = s.match(/^(.*?)\s+(\d+\/\d[\d/&*\s().ov-]*|\d+\s*(?:\*|ov).*|\d{2,3}\s*&.*)$/i)
        || s.match(/^(.*?)\s+(\d+[\d/&*\s().]*)$/);
      if (m && m[1].trim()) {
        return { team: m[1].trim(), score: m[2].trim() };
      }
      return { team: s, score: '' };
    };
    const parsedA = splitSide(sideA);
    const parsedB = splitSide(sideB);
    const teamA = parsedA.team || sideA;
    const teamB = parsedB.team || sideB;
    const scoreA = parsedA.score;
    const scoreB = parsedB.score;

    const hasLiveAsterisk = rawTitle.includes('*');
    const hasScoreDigits = /\d+\/\d+|\d+\s*\(\d/.test(rawTitle);
    const isLive = hasLiveAsterisk || hasScoreDigits;
    if (!isLive) continue;

    const idMatch = rawLink.match(/\/(\d+)\.html/);
    const matchId = `cricinfo-${idMatch ? idMatch[1] : simpleHash(teamA + teamB)}`;
    const statusDetail = hasLiveAsterisk ? 'Live In Play' : 'In Progress';
    const hist = recordLiveMoment(matchId, rawTitle, 'cricket', statusDetail);

    items.push({
      id: matchId,
      sport: 'cricket',
      sportIcon: SPORT_ICONS.cricket,
      league: 'Cricket Live',
      title: teamB ? `${teamA} vs ${teamB}` : rawTitle,
      teamA,
      teamB: teamB || 'Opponent',
      scoreA: scoreA || '-',
      scoreB: scoreB || '-',
      scoreLine: rawTitle,
      statusDetail,
      timeText: hasLiveAsterisk ? '🔴 In Play' : 'Live',
      isLive: true,
      source: 'ESPNcricinfo',
      url: rawLink || 'https://www.espncricinfo.com/live-cricket-score',
      updatedAt: nowTs,
      timeline: hist.timeline,
      moments: hist.moments
    });
  }
  return items;
}

function parseSportsDbLive(json: any, sportFilter: LiveScoreItem['sport'], nowTs: number): LiveScoreItem[] {
  const list = Array.isArray(json?.livescore) ? json.livescore : [];
  const items: LiveScoreItem[] = [];
  const liveStatusSet = new Set(['1H', '2H', 'HT', 'ET', 'P', 'BT', 'LIVE', 'IN', 'Q1', 'Q2', 'Q3', 'Q4', 'OT', 'S1', 'S2', 'S3', 'S4', 'S5', '1ST', '2ND', '3RD', '4TH']);

  for (const ev of list) {
    const statusRaw = String(ev?.strStatus || '').trim().toUpperCase();
    const prog = String(ev?.strProgress || '').trim();
    const isExplicitNotLive = ['NS', 'FT', 'AET', 'PEN', 'CANC', 'PST', 'ABD', 'TBD', ''].includes(statusRaw);
    const isActuallyLive = !isExplicitNotLive && (liveStatusSet.has(statusRaw) || /^\d+/.test(prog));
    if (!isActuallyLive) continue;

    const teamA = String(ev?.strHomeTeam || '').trim();
    const teamB = String(ev?.strAwayTeam || '').trim();
    if (!teamA || !teamB) continue;

    const scoreA = ev?.intHomeScore !== null && ev?.intHomeScore !== undefined ? String(ev.intHomeScore) : '0';
    const scoreB = ev?.intAwayScore !== null && ev?.intAwayScore !== undefined ? String(ev.intAwayScore) : '0';
    const matchId = `sdb-${ev.idEvent || ev.idLiveScore || simpleHash(teamA + teamB)}`;
    const statusDetail = prog ? `${statusRaw} ${prog}'` : statusRaw;
    const scoreLine = `${teamA} ${scoreA} - ${scoreB} ${teamB}`;
    const hist = recordLiveMoment(matchId, scoreLine, sportFilter, statusDetail);

    items.push({
      id: matchId,
      sport: sportFilter,
      sportIcon: SPORT_ICONS[sportFilter] || '🏅',
      league: String(ev?.strLeague || sportFilter.toUpperCase()),
      title: `${teamA} vs ${teamB}`,
      teamA,
      teamB,
      scoreA,
      scoreB,
      scoreLine,
      statusDetail,
      timeText: statusDetail,
      isLive: true,
      source: 'TheSportsDB',
      url: `https://www.thesportsdb.com/event/${ev.idEvent || ''}`,
      updatedAt: nowTs,
      timeline: hist.timeline,
      moments: hist.moments
    });
  }
  return items;
}

function parseEspnScoreboard(
  json: any,
  sport: LiveScoreItem['sport'],
  defaultLeague: string,
  nowTs: number
): { live: LiveScoreItem[]; upcoming: Array<{ item: LiveScoreItem; ts: number }>; completed: Array<{ item: LiveScoreItem; ts: number }> } {
  const live: LiveScoreItem[] = [];
  const upcoming: Array<{ item: LiveScoreItem; ts: number }> = [];
  const completed: Array<{ item: LiveScoreItem; ts: number }> = [];
  const events = Array.isArray(json?.events) ? json.events : [];
  const leagueName = json?.leagues?.[0]?.abbreviation || json?.leagues?.[0]?.name || defaultLeague;

  for (const ev of events) {
    const comp = ev?.competitions?.[0];
    const competitors = Array.isArray(comp?.competitors) ? comp.competitors : [];
    const state = String(ev?.status?.type?.state || comp?.status?.type?.state || '').toLowerCase();
    const shortDetail = String(ev?.status?.type?.shortDetail || ev?.status?.type?.description || '').trim();
    const teamAObj = competitors[0];
    const teamBObj = competitors[1];
    if (!teamAObj || !teamBObj) continue;

    const teamA = String(teamAObj?.team?.shortDisplayName || teamAObj?.team?.displayName || teamAObj?.athlete?.shortName || 'Team A').trim();
    const teamB = String(teamBObj?.team?.shortDisplayName || teamBObj?.team?.displayName || teamBObj?.athlete?.shortName || 'Team B').trim();
    const scoreA = String(teamAObj?.score ?? '').trim();
    const scoreB = String(teamBObj?.score ?? '').trim();
    const matchId = `espn-${sport}-${ev.id || simpleHash(teamA + teamB)}`;

    if (state === 'in') {
      const scoreLine = `${teamA} ${scoreA || '0'} - ${scoreB || '0'} ${teamB}`;
      const hist = recordLiveMoment(matchId, scoreLine, sport, shortDetail || 'LIVE');
      live.push({
        id: matchId,
        sport,
        sportIcon: SPORT_ICONS[sport] || '🏅',
        league: leagueName,
        title: `${teamA} vs ${teamB}`,
        teamA,
        teamB,
        scoreA: scoreA || '0',
        scoreB: scoreB || '0',
        scoreLine,
        statusDetail: shortDetail || 'LIVE',
        timeText: shortDetail || 'LIVE',
        isLive: true,
        source: 'ESPN Scoreboard',
        url: ev?.links?.[0]?.href || 'https://www.espn.com',
        updatedAt: nowTs,
        timeline: hist.timeline,
        moments: hist.moments
      });
    } else if (state === 'pre' && ev?.date) {
      const evTs = new Date(ev.date).getTime();
      if (!isNaN(evTs) && evTs > nowTs - 15 * 60 * 1000) {
        const whenStr = new Date(evTs).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        upcoming.push({
          ts: evTs,
          item: {
            id: matchId,
            sport,
            sportIcon: SPORT_ICONS[sport] || '🏅',
            league: leagueName,
            title: `${teamA} vs ${teamB}`,
            teamA,
            teamB,
            scoreA: '-',
            scoreB: '-',
            scoreLine: `${teamA} vs ${teamB}`,
            statusDetail: `Next: ${whenStr}`,
            timeText: whenStr,
            isLive: false,
            source: 'ESPN Schedule',
            url: ev?.links?.[0]?.href || 'https://www.espn.com',
            updatedAt: nowTs,
            timeline: [{ time: whenStr, text: `Scheduled: ${teamA} vs ${teamB} (${leagueName})` }],
            moments: []
          }
        });
      }
    } else if (state === 'post' && (scoreA !== '' || scoreB !== '')) {
      const evTs = ev?.date ? new Date(ev.date).getTime() : nowTs - 3600000;
      const scoreLine = `${teamA} ${scoreA || '0'} - ${scoreB || '0'} ${teamB}`;
      completed.push({
        ts: isNaN(evTs) ? 0 : evTs,
        item: {
          id: matchId,
          sport,
          sportIcon: SPORT_ICONS[sport] || '🏅',
          league: leagueName,
          title: `${teamA} vs ${teamB}`,
          teamA,
          teamB,
          scoreA: scoreA || '0',
          scoreB: scoreB || '0',
          scoreLine,
          statusDetail: shortDetail || 'Final',
          timeText: shortDetail || 'Final',
          isLive: false,
          source: 'ESPN Result',
          url: ev?.links?.[0]?.href || 'https://www.espn.com',
          updatedAt: nowTs,
          timeline: [{ time: shortDetail || 'Final', text: scoreLine }],
          moments: []
        }
      });
    }
  }
  return { live, upcoming, completed };
}

export async function refreshAllLiveScores(force = false): Promise<LiveScoreCacheState> {
  const nowTs = Date.now();
  if (!force && liveScoreCache && nowTs - liveScoreCache.updatedAt < LIVE_SCORE_CACHE_TTL) {
    return liveScoreCache;
  }
  if (liveScoreInFlight) {
    return liveScoreInFlight;
  }

  liveScoreInFlight = (async () => {
    try {
      const [
        cricinfoXml,
        espnIpl,
        sdbSoccer,
        sdbBasket,
        sdbTennis,
        sdbVolley,
        sdbHockey,
        espnPl,
        espnLaLiga,
        espnUcl,
        espnIsl,
        espnNba,
        espnAtp,
        espnWta,
        espnNhl
      ] = await Promise.all([
        fetchTextWithTimeout('https://static.cricinfo.com/rss/livescores.xml', 3500),
        fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/cricket/8048/scoreboard', 3000),
        fetchJsonWithTimeout('https://www.thesportsdb.com/api/v1/json/123/livescore.php?s=Soccer', 3500),
        fetchJsonWithTimeout('https://www.thesportsdb.com/api/v1/json/123/livescore.php?s=Basketball', 3000),
        fetchJsonWithTimeout('https://www.thesportsdb.com/api/v1/json/123/livescore.php?s=Tennis', 3000),
        fetchJsonWithTimeout('https://www.thesportsdb.com/api/v1/json/123/livescore.php?s=Volleyball', 3000),
        fetchJsonWithTimeout('https://www.thesportsdb.com/api/v1/json/123/livescore.php?s=Ice Hockey', 3000),
        fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard', 3000),
        fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/soccer/esp.1/scoreboard', 3000),
        fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/soccer/uefa.champions/scoreboard', 3000),
        fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/soccer/ind.1/scoreboard', 3000),
        fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard', 3000),
        fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/tennis/atp/scoreboard', 3000),
        fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/tennis/wta/scoreboard', 3000),
        fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard', 3000)
      ]);

      const anySuccess = Boolean(
        cricinfoXml || espnIpl || sdbSoccer || sdbBasket || sdbTennis || sdbVolley || sdbHockey ||
        espnPl || espnLaLiga || espnUcl || espnIsl || espnNba || espnAtp || espnWta || espnNhl
      );

      if (!anySuccess && liveScoreCache) {
        liveScoreCache = {
          ...liveScoreCache,
          updating: true,
          statusMessage: 'Score Updating...'
        };
        return liveScoreCache;
      }

      const rawLive: LiveScoreItem[] = [];
      const upcomingPool: Array<{ item: LiveScoreItem; ts: number }> = [];
      const completedPool: Array<{ item: LiveScoreItem; ts: number }> = [];

      // 1. Cricket
      rawLive.push(...parseCricinfoLiveRss(cricinfoXml, nowTs));
      const iplParsed = parseEspnScoreboard(espnIpl, 'cricket', 'IPL', nowTs);
      rawLive.push(...iplParsed.live);
      upcomingPool.push(...iplParsed.upcoming);
      completedPool.push(...iplParsed.completed);

      // 2. Football (ESPN top leagues first, then TheSportsDB)
      for (const [espnObj, label] of [
        [espnPl, 'Premier League'],
        [espnLaLiga, 'La Liga'],
        [espnUcl, 'Champions League'],
        [espnIsl, 'ISL']
      ] as const) {
        const p = parseEspnScoreboard(espnObj, 'football', label, nowTs);
        rawLive.push(...p.live);
        upcomingPool.push(...p.upcoming);
        completedPool.push(...p.completed);
      }
      rawLive.push(...parseSportsDbLive(sdbSoccer, 'football', nowTs));

      // 3. Tennis
      for (const [espnObj, label] of [[espnAtp, 'ATP Tour'], [espnWta, 'WTA Tour']] as const) {
        const p = parseEspnScoreboard(espnObj, 'tennis', label, nowTs);
        rawLive.push(...p.live);
        upcomingPool.push(...p.upcoming);
        completedPool.push(...p.completed);
      }
      rawLive.push(...parseSportsDbLive(sdbTennis, 'tennis', nowTs));

      // 4. Basketball
      const nbaParsed = parseEspnScoreboard(espnNba, 'basketball', 'NBA', nowTs);
      rawLive.push(...nbaParsed.live);
      upcomingPool.push(...nbaParsed.upcoming);
      completedPool.push(...nbaParsed.completed);
      rawLive.push(...parseSportsDbLive(sdbBasket, 'basketball', nowTs));

      // 5. Volleyball
      rawLive.push(...parseSportsDbLive(sdbVolley, 'volleyball', nowTs));

      // 6. Hockey
      const nhlParsed = parseEspnScoreboard(espnNhl, 'hockey', 'NHL', nowTs);
      rawLive.push(...nhlParsed.live);
      upcomingPool.push(...nhlParsed.upcoming);
      completedPool.push(...nhlParsed.completed);
      rawLive.push(...parseSportsDbLive(sdbHockey, 'hockey', nowTs));

      // Dedupe live matches by normalized teams
      const seenKeys = new Set<string>();
      const dedupedLive: LiveScoreItem[] = [];
      for (const item of rawLive) {
        const key = `${item.sport}:${item.teamA.toLowerCase().replace(/[^a-z0-9]/g, '')}:${item.teamB.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          dedupedLive.push(item);
        }
      }

      upcomingPool.sort((a, b) => a.ts - b.ts);
      completedPool.sort((a, b) => b.ts - a.ts);
      const nextMatch = upcomingPool.length > 0 ? upcomingPool[0].item : null;
      const lastResult = completedPool.length > 0 ? completedPool[0].item : null;
      const availableSports = Array.from(new Set(dedupedLive.map(m => m.sport)));
      const signature = simpleHash(
        dedupedLive.map(m => `${m.id}:${m.scoreLine}:${m.statusDetail}`).join('|') +
          `|next:${nextMatch?.id || 'none'}|last:${lastResult?.id || 'none'}`
      );

      liveScoreCache = {
        liveMatches: dedupedLive,
        nextMatch,
        lastResult,
        availableSports,
        updatedAt: nowTs,
        signature,
        updating: false,
        statusMessage: dedupedLive.length > 0 ? 'LIVE' : 'No Live Match Now'
      };
      return liveScoreCache;
    } finally {
      liveScoreInFlight = null;
    }
  })();

  return liveScoreInFlight;
}

export function startLiveScoreEngine() {
  refreshAllLiveScores(true).catch(() => {});
  if (liveScoreTimer) clearInterval(liveScoreTimer);
  liveScoreTimer = setInterval(() => {
    refreshAllLiveScores(true).catch(() => {});
  }, 30 * 1000);
}

export async function handleLiveScore(req: any, res: any) {
  try {
    const qUrl = new URL(req.url || '/api/live-score', 'http://localhost');
    const sport = String(qUrl.searchParams.get('sport') || 'all').toLowerCase();
    const state = await refreshAllLiveScores(false);

    const filtered =
      sport === 'all' || !sport
        ? state.liveMatches
        : state.liveMatches.filter(m => m.sport === sport);

    return sendJson(res, 200, {
      success: true,
      sport,
      liveMatches: filtered,
      totalLiveCount: state.liveMatches.length,
      nextMatch: state.nextMatch,
      lastResult: state.lastResult || null,
      availableSports: state.availableSports,
      updatedAt: state.updatedAt,
      signature: state.signature,
      updating: state.updating,
      statusMessage: state.statusMessage
    });
  } catch (err: any) {
    if (liveScoreCache) {
      return sendJson(res, 200, {
        success: true,
        sport: 'all',
        liveMatches: liveScoreCache.liveMatches,
        totalLiveCount: liveScoreCache.liveMatches.length,
        nextMatch: liveScoreCache.nextMatch,
        availableSports: liveScoreCache.availableSports,
        updatedAt: liveScoreCache.updatedAt,
        signature: liveScoreCache.signature,
        updating: true,
        statusMessage: 'Score Updating...'
      });
    }
    console.warn('[DWU24 Live Score] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Request failed' });
  }
}

export function handleHealth(req: any, res: any) {
  const now = Date.now();
  const stale = now - engineStatus.lastRun > 4.5 * 60 * 1000;
  const workerAlive = engineStatus.running && !engineStatus.restarting && !stale;
  if (!workerAlive && !engineStatus.restarting) {
    engineStatus.restarting = true;
    setTimeout(() => { runBackgroundSync(); }, 30 * 1000);
  }
  const statusLabel = workerAlive ? 'LIVE' : 'Worker Stopped - Restarting...';
  const nextFetchIn = Math.max(0, Math.round((engineStatus.nextRun - now) / 1000));
  const activeBugs = backendBugReports.filter(b => !b.resolved);
  const poolStats = computeLivePoolStats(rssCache?.news || [], now);
  const poolFetchedAt = rssCache?.fetchedAt || null;
  return sendJson(res, 200, {
    success: true,
    status: statusLabel,
    lastFetch: new Date(engineStatus.lastRun).toLocaleTimeString(),
    lastFetchIso: new Date(engineStatus.lastRun).toISOString(),
    lastFetchTs: engineStatus.lastRun,
    newsCount: poolStats.livePoolCount,
    livePoolCount: poolStats.livePoolCount,
    breakingCount: poolStats.breakingCount,
    sourceCount: poolStats.sourceCount,
    countryCount: poolStats.countryCount,
    engineProcessedCount: engineStatus.itemsProcessed,
    fetchedAt: poolFetchedAt,
    checkedAt: poolFetchedAt,
    cached: Boolean(rssCache && rssCache.news.length > 0),
    aiWorking: lastWorkingAiProvider ? 'DWU24 AI Engine (Active)' : 'DWU24 AI Engine (Standby)',
    aiLastWork: aiLastWork ? { timeTs: aiLastWork.timeTs, task: aiLastWork.task } : null,
    lastAiLatencyMs,
    lastRssDurationMs,
    translateFailed: lastTranslateFailed,
    aiChainFailed: lastAiChainFailed,
    activeBugsCount: activeBugs.length,
    bugs: activeBugs.slice(0, 10),
    nextFetchIn,
    nextFetchAt: engineStatus.nextRun,
    feedsProcessed: engineStatus.feedsProcessed,
    consecutiveFailures: consecutiveRssFailures,
    usingBackupRss,
    sourceHealth: getSourceHealthSummary(ALL_67_RSS_FEEDS, false, now),
    uptimeSec: Math.round((now - workerStartedAt) / 1000)
  });
}

export function handleEngineStatus(req: any, res: any) {
  const now = Date.now();
  const poolStats = computeLivePoolStats(rssCache?.news || [], now);
  const poolFetchedAt = rssCache?.fetchedAt || null;
  return sendJson(res, 200, {
    success: true,
    engine: engineStatus,
    livePoolCount: poolStats.livePoolCount,
    breakingCount: poolStats.breakingCount,
    sourceCount: poolStats.sourceCount,
    countryCount: poolStats.countryCount,
    processedCount: engineStatus.itemsProcessed,
    engineProcessedCount: engineStatus.itemsProcessed,
    fetchedAt: poolFetchedAt,
    checkedAt: poolFetchedAt,
    cached: Boolean(rssCache && rssCache.news.length > 0),
    sourceHealth: getSourceHealthSummary(ALL_67_RSS_FEEDS, false, now),
    summary: `Background Engine: ${engineStatus.restarting ? '🟡 Restarting...' : '🟢 RUNNING'} (2-Min Refresh, Last run: ${Math.max(0, Math.round((now - engineStatus.lastRun)/60000))}m ago, Next in ${Math.max(0, Math.round((engineStatus.nextRun - now)/1000))}s, ${ALL_67_RSS_FEEDS.length} RSS feeds, Live pool: ${poolStats.livePoolCount}, Processed: ${engineStatus.itemsProcessed}, DWU24 AI Engine)`
  });
}

let globalSearchStats: Record<string, number> = {};
let lastLocalFetchTime = Date.now();

interface LocalCacheEntry {
  items: any[];
  fetchedAt: number;
}
const localNewsCache: Record<string, LocalCacheEntry> = {};
const LOCAL_CACHE_TTL = 30 * 60 * 1000; // 30 min

let lastGoogleFetchTime = 0;
const GOOGLE_THROTTLE_MS = 5000; // 1 request per 5 sec

async function throttleGoogleFetch(): Promise<void> {
  const now = Date.now();
  const elapsed = now - lastGoogleFetchTime;
  if (elapsed < GOOGLE_THROTTLE_MS) {
    const waitTime = GOOGLE_THROTTLE_MS - elapsed;
    await new Promise(r => setTimeout(r, waitTime));
  }
  lastGoogleFetchTime = Date.now();
}

export async function handleLocalRssFeeds(req: any, res: any) {
  try {
    const rawUrl = req.url || '';
    const queryParams = new URLSearchParams(rawUrl.split('?')[1] || '');
    const place = queryParams.get('place') || 'Khanapur';
    const lang = queryParams.get('lang') || 'en';

    const cacheKey = `${place}_${lang}`;
    const cached = localNewsCache[cacheKey];
    const now = Date.now();
    if (cached && (now - cached.fetchedAt < LOCAL_CACHE_TTL) && cached.items.length > 0) {
      return sendJson(res, 200, {
        success: true,
        place,
        lang,
        total: cached.items.length,
        fetchedAt: cached.fetchedAt,
        cached: true,
        news: cached.items
      });
    }

    const placesToTry = [place];

    let items: any[] = [];
    let isRateLimited = false;
    const matchedPlace = place;

    for (const p of placesToTry) {
      const gl = /^(usa|u\.s\.|united states|uk|britain|europe|world)$/i.test(p) ? 'US' : 'IN';
      const ceid = `${gl}:${lang}`;
      const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(p)}&hl=${lang}&gl=${gl}&ceid=${ceid}`;
      const cooldownAt = rssFeedCooldownUntil.get(rssUrl) || 0;
      if (cooldownAt > Date.now()) {
        isRateLimited = true;
        const lastGood = getRssLastGood(rssUrl);
        if (lastGood.length > 0) items.push(...lastGood);
        break;
      }

      const host = getRssHostKey(rssUrl);
      await acquireRssHostSlot(host);
      try {
        await throttleGoogleFetch();
        const resp = await fetchWithTimeout(rssUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 DWU24LocalBot/2.0' }
        }, 6000);

        if (resp.status === 429) {
          isRateLimited = true;
          const cooldownMs = parseRssRetryAfterMs(resp.headers?.get?.('retry-after'));
          rssFeedCooldownUntil.set(rssUrl, Date.now() + cooldownMs);
          console.warn(`[DWU24 Local RSS] Publisher rate-limited (${host}); cooling down.`);
          addAlert(`Feed rate-limited; cooling down for place: ${place}`, 'warning');
          break;
        }

        if (resp.ok) {
          const text = await resp.text();
          const parsed = parseXmlFeed(text, rssUrl);
          if (parsed && parsed.length > 0) {
            setRssLastGood(rssUrl, parsed);
            items.push(...parsed);
          }
        }
      } catch {
      } finally {
        releaseRssHostSlot(host);
      }

      if (items.length >= 3) break;
    }

    // If rate limited or failed, fallback to last-good cache if available (<= 6h)
    if (items.length === 0 && cached && cached.items.length > 0 && (now - cached.fetchedAt <= RSS_LAST_GOOD_TTL_MS)) {
      items = cached.items;
      addAlert(`Serving recent cached news for ${place}`, 'info');
    }

    const uniqueMap = new Map();
    const seenLocalIds = new Set<string>();
    for (const item of items) {
      if (!isValidNewsHeadline(item?.title?.en) || isCommercialSpamItem(item?.title?.en, item?.summary?.en, item?.link, item?.source)) {
        continue;
      }
      if (!itemMatchesLocationTerm(item, place)) {
        continue;
      }
      const key = item.title?.en || item.id;
      const itemId = String(item.id || '');
      if (!uniqueMap.has(key) && (!itemId || !seenLocalIds.has(itemId))) {
        uniqueMap.set(key, item);
        if (itemId) seenLocalIds.add(itemId);
      }
    }
    const deduplicated = Array.from(uniqueMap.values());
    deduplicated.sort((a, b) => {
      const aTs = Number(a.pubDate || 0) > 0 ? Number(a.pubDate) : 0;
      const bTs = Number(b.pubDate || 0) > 0 ? Number(b.pubDate) : 0;
      return bTs - aTs;
    });

    if (deduplicated.length > 0) {
      localNewsCache[cacheKey] = { items: deduplicated, fetchedAt: now };
    }

    if (!globalSearchStats[place]) {
      globalSearchStats[place] = 0;
    }
    globalSearchStats[place]++;
    lastLocalFetchTime = Date.now();

    const noMatchMsg = deduplicated.length === 0 ? 'No news for this place right now. Not in Source.' : '';

    return sendJson(res, 200, {
      success: true,
      place,
      matchedPlace,
      fallbackToState: false,
      localNote: noMatchMsg,
      fallbackNote: noMatchMsg,
      lang,
      total: deduplicated.length,
      fetchedAt: lastLocalFetchTime,
      rateLimited: isRateLimited,
      news: deduplicated
    });
  } catch (err: any) {
    console.warn('[DWU24 Local RSS] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Feed unavailable' });
  }
}

export function handleLocalStats(req: any, res: any) {
  const sortedPlaces = Object.entries(globalSearchStats).sort((a, b) => b[1] - a[1]);
  const totalSearched = Object.values(globalSearchStats).reduce((a, b) => a + b, 0);
  return sendJson(res, 200, {
    success: true,
    totalSearchedToday: totalSearched,
    topPlaces: sortedPlaces.slice(0, 5),
    lastLocalFetch: new Date(lastLocalFetchTime).toLocaleTimeString(),
    allStats: globalSearchStats
  });
}

let visitsToday = 0;
let topNewsClicks: Record<string, { title: string; clicks: number }> = {};
let alertsList: Array<{ time: string; text: string; type: string }> = [];

export function addAlert(text: string, type = 'info') {
  alertsList.unshift({ time: new Date().toLocaleTimeString(), text, type });
  if (alertsList.length > 50) alertsList.pop();
}

let aiConfig: Record<string, { enabled: boolean; priority: number }> = {
  'Gemini': { enabled: true, priority: 1 },
  'Groq': { enabled: true, priority: 2 },
  'Mistral': { enabled: true, priority: 3 },
  'Sarvam': { enabled: true, priority: 4 },
  'NVIDIA': { enabled: true, priority: 5 },
  'Cloudflare': { enabled: true, priority: 6 },
  'OpenRouter': { enabled: true, priority: 7 },
  'Cohere': { enabled: true, priority: 8 },
  'Voyage': { enabled: true, priority: 9 },
  'GitHub': { enabled: true, priority: 10 },
  'CoArena': { enabled: true, priority: 11 },
  'Ollama': { enabled: true, priority: 12 }
};

let customRssFeeds: Array<{ name: string; url: string; enabled: boolean }> = [];
let topCountriesVisits: Record<string, number> = {};

export async function handleTrackClick(req: any, res: any) {
  const body = await parseJsonBody(req);
  const { id, title, country } = body || {};
  if (id) {
    if (!topNewsClicks[id]) {
      topNewsClicks[id] = { title: title || id, clicks: 0 };
    }
    topNewsClicks[id].clicks++;
  }
  if (country && topCountriesVisits[country] !== undefined) {
    topCountriesVisits[country]++;
  }
  visitsToday++;
  return sendJson(res, 200, { success: true });
}

export async function handleTrackMagnet(req: any, res: any) {
  try {
    const body = await parseJsonBody(req);
    const kind = String(body?.type || '').toLowerCase();
    ensureMagnetDay();
    if (kind === 'creator') {
      creatorKitsUsedToday++;
    } else if (kind === 'share') {
      sharesToday++;
    }
    return sendJson(res, 200, { success: true, magnetMetrics: getMagnetMetricsSnapshot() });
  } catch (err: any) {
    return sendJson(res, 400, { success: false, error: 'Request failed' });
  }
}

type DailyPollOptionDef = {
  id: string;
  label: { en: string; mr: string; hi: string; es: string; fr: string };
};

type DailyPollDef = {
  key: string;
  question: { en: string; mr: string; hi: string; es: string; fr: string };
  options: DailyPollOptionDef[];
};

const DAILY_POLL_BANK: DailyPollDef[] = [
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

type PollStoreEntry = {
  counts: Record<string, number>;
  voterHashes: Set<string>;
  totalVotes: number;
  createdAt: number;
};

const pollStoreMap = new Map<string, PollStoreEntry>();
const POLL_IP_SALT = process.env.POLL_IP_SALT || process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(16).toString('hex');
const POLL_RATE_LIMIT_MAX = 20;
const POLL_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const pollRateLimitMap = new Map<string, { count: number; resetAt: number }>();

function hashPollVoterIp(req: any): string {
  const rawIp = getAdminClientIp(req);
  return crypto.createHash('sha256').update(`${POLL_IP_SALT}|${rawIp}`, 'utf8').digest('hex').slice(0, 24);
}

function enforcePollRateLimit(req: any, res: any): boolean {
  const now = Date.now();
  if (pollRateLimitMap.size > 500) {
    for (const [k, v] of pollRateLimitMap.entries()) {
      if (v.resetAt <= now) pollRateLimitMap.delete(k);
    }
  }
  const voterKey = hashPollVoterIp(req);
  const rec = pollRateLimitMap.get(voterKey);
  if (!rec || rec.resetAt <= now) {
    pollRateLimitMap.set(voterKey, { count: 1, resetAt: now + POLL_RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (rec.count >= POLL_RATE_LIMIT_MAX) {
    if (typeof res?.setHeader === 'function') {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((rec.resetAt - now) / 1000))));
    }
    sendJson(res, 429, { success: false, error: 'Too many poll requests. Please wait a few minutes.' });
    return false;
  }
  rec.count += 1;
  return true;
}

function getTodayPollContext() {
  const utcDay = new Date().toISOString().slice(0, 10);
  const dayIndex = Math.floor(Date.now() / 86400000) % DAILY_POLL_BANK.length;
  const def = DAILY_POLL_BANK[dayIndex] || DAILY_POLL_BANK[0];
  const pollId = `poll-${utcDay}-${def.key}`;
  if (pollStoreMap.size > 14) {
    const entries = Array.from(pollStoreMap.entries()).sort((a, b) => a[1].createdAt - b[1].createdAt);
    while (entries.length > 14) {
      const oldest = entries.shift();
      if (oldest && oldest[0] !== pollId) pollStoreMap.delete(oldest[0]);
    }
  }
  let state = pollStoreMap.get(pollId);
  if (!state) {
    const counts: Record<string, number> = {};
    for (const opt of def.options) counts[opt.id] = 0;
    state = { counts, voterHashes: new Set<string>(), totalVotes: 0, createdAt: Date.now() };
    pollStoreMap.set(pollId, state);
  }
  return { utcDay, pollId, def, state };
}

function buildPollResponsePayload(ctx: ReturnType<typeof getTodayPollContext>, voterHash: string) {
  const { utcDay, pollId, def, state } = ctx;
  const totalVotes = state.totalVotes;
  return {
    success: true,
    pollId,
    date: utcDay,
    question: def.question,
    options: def.options.map(opt => {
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
    storageMode: 'in-memory',
  };
}

export async function handlePollToday(req: any, res: any) {
  setAdminNoStoreHeaders(res);
  const ctx = getTodayPollContext();
  const voterHash = hashPollVoterIp(req);
  return sendJson(res, 200, buildPollResponsePayload(ctx, voterHash));
}

export async function handlePollVote(req: any, res: any) {
  setAdminNoStoreHeaders(res);
  if (!enforcePollRateLimit(req, res)) return;
  try {
    const body = await parseJsonBody(req);
    const requestedPollId = String(body?.pollId || '').trim();
    const optionId = String(body?.optionId || '').trim();
    const ctx = getTodayPollContext();
    if (!requestedPollId || requestedPollId !== ctx.pollId) {
      return sendJson(res, 400, { success: false, error: 'Invalid or expired pollId.' });
    }
    const validOption = ctx.def.options.some(opt => opt.id === optionId);
    if (!validOption) {
      return sendJson(res, 400, { success: false, error: 'Invalid poll option.' });
    }
    const voterHash = hashPollVoterIp(req);
    if (ctx.state.voterHashes.has(voterHash)) {
      return sendJson(res, 200, {
        ...buildPollResponsePayload(ctx, voterHash),
        alreadyVoted: true,
      });
    }
    ctx.state.voterHashes.add(voterHash);
    ctx.state.counts[optionId] = (ctx.state.counts[optionId] || 0) + 1;
    ctx.state.totalVotes += 1;
    return sendJson(res, 200, {
      ...buildPollResponsePayload(ctx, voterHash),
      alreadyVoted: false,
      votedOptionId: optionId,
    });
  } catch (err: any) {
    return sendJson(res, 400, { success: false, error: 'Invalid poll vote request.' });
  }
}

export async function handleAdminMetrics(req: any, res: any) {
  const sortedClicks = Object.values(topNewsClicks).sort((a, b) => b.clicks - a.clicks);
  const sortedCountries = Object.entries(topCountriesVisits).sort((a, b) => b[1] - a[1]);
  const poolStats = computeLivePoolStats(rssCache?.news || [], Date.now());
  const poolFetchedAt = rssCache?.fetchedAt || null;
  return sendJson(res, 200, {
    success: true,
    livePoolCount: poolStats.livePoolCount,
    newsCount: poolStats.livePoolCount,
    breakingCount: poolStats.breakingCount,
    sourceCount: poolStats.sourceCount,
    countryCount: poolStats.countryCount,
    engineProcessedCount: engineStatus.itemsProcessed,
    fetchedAt: poolFetchedAt,
    checkedAt: poolFetchedAt,
    cached: Boolean(rssCache && rssCache.news.length > 0),
    visitsToday,
    topNewsRead: sortedClicks.slice(0, 5),
    topCountries: sortedCountries,
    alerts: alertsList.slice(0, 20),
    aiConfig,
    aiWorkLogs: aiWorkLogsServer.slice(0, 30),
    aiLastWork,
    lastWorkingAiProvider: lastWorkingAiProvider || 'Standby (Ready on Demand)',
    bugs: backendBugReports.slice(0, 20),
    rssFetchAudit: rssFetchAudit.slice(0, 25),
    activeRssCount: ALL_67_RSS_FEEDS.length + customRssFeeds.length,
    customRssFeeds,
    sourceHealth: getSourceHealthSummary(
      [
        ...ALL_67_RSS_FEEDS,
        ...customRssFeeds
          .filter((f: any) => f && f.enabled !== false && typeof f.url === 'string' && f.url.trim())
          .map((f: any) => String(f.url).trim())
      ],
      true,
      Date.now()
    ),
    engine: engineStatus,
    providerStatus: [
      ...SERVER_AI_PROVIDERS.map(name => ({
        name,
        configured: Boolean(resolveKey(name))
      })),
      { name: 'Ollama', configured: !isCloudEnvironment() }
    ],
    magnetMetrics: getMagnetMetricsSnapshot()
  });
}

export async function handleGetBugs(req: any, res: any) {
  runSystemWatchmanAudit();
  return sendJson(res, 200, {
    success: true,
    activeCount: backendBugReports.filter(b => !b.resolved).length,
    bugs: backendBugReports.slice(0, 20)
  });
}

export async function handleFixBugs(req: any, res: any) {
  const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  for (const b of backendBugReports) {
    if (!b.resolved) {
      b.resolved = true;
      b.status = `Fixed by Admin at ${nowStr}`;
    }
  }
  lastTranslateFailed = false;
  lastAiChainFailed = false;
  lastSitemapError = '';
  addAlert(`Fixed by Admin at ${nowStr}`, 'success');
  return sendJson(res, 200, { success: true, fixedAt: nowStr, bugs: backendBugReports.slice(0, 20) });
}

export async function handleAutoFixAll(req: any, res: any) {
  try {
    const body = await parseJsonBody(req);
    const manualKeys = body?.manualKeys || {};
    const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const fixedItems: string[] = [];
    const unfixedItems: Array<{ bug: string; reason: string; action: string }> = [];
    const needsKeyItems: Array<{ provider: string; bug: string; reason: string; action: string }> = [];
    const providerUpdates: Array<{ name: string; status: string; latency: number | null; error?: string; success: boolean }> = [];

    // 1. Remove any browser-noise bugs if any ever entered backendBugReports
    const beforeLen = backendBugReports.length;
    for (let i = backendBugReports.length - 1; i >= 0; i--) {
      const msg = `${backendBugReports[i].bug} ${backendBugReports[i].where} ${backendBugReports[i].status}`.toLowerCase();
      if (msg.includes('websocket') || msg.includes('closed without opened') || msg.includes('resizeobserver') || msg.includes('script error')) {
        backendBugReports.splice(i, 1);
      }
    }
    if (backendBugReports.length < beforeLen) {
      fixedItems.push('Browser noise bug filtered');
    }

    // 2. RSS Check & Backup Google News Recovery
    const hadRssProblem = consecutiveRssFailures > 0 || !rssCache?.news?.length;
    if (hadRssProblem) {
      try {
        // Force backup pool if primary failed
        const prevFail = consecutiveRssFailures;
        if (consecutiveRssFailures < 3) consecutiveRssFailures = 3;
        const refreshed = await refreshAllRssFeeds(BACKUP_GOOGLE_RSS_FEEDS);
        if (refreshed?.news?.length > 0) {
          consecutiveRssFailures = 0;
          resolveBackendBug('rss_fetch');
          resolveBackendBug('rss_slow');
          fixedItems.push(prevFail > 0 ? 'RSS retried with backup Google News - Fixed' : 'RSS refreshed - Fixed');
        } else {
          unfixedItems.push({
            bug: 'RSS Fetch Failed',
            reason: 'Primary and backup RSS feeds returned 0 stories',
            action: 'Check internet connectivity or retry RSS refresh'
          });
        }
      } catch (e: any) {
        unfixedItems.push({
          bug: 'RSS Fetch Failed',
          reason: e?.message || 'RSS refresh failed',
          action: 'Check internet connectivity or retry RSS refresh'
        });
      }
    } else {
      resolveBackendBug('rss_fetch');
      resolveBackendBug('rss_slow');
    }

    // 3. AI Providers Auto-Fix (Voyage 401, Cloudflare Account ID, Mistral 429, Ollama Local Only)
    const voyageKey = resolveKey('Voyage', manualKeys);
    if (voyageKey) {
      const vHash = simpleHash(voyageKey);
      if (voyageDisabledKeyHash === vHash) {
        providerUpdates.push({
          name: 'Voyage',
          status: 'Disabled - Waiting for new key',
          latency: null,
          error: 'Update Voyage Key in Admin > Manual Keys',
          success: false
        });
        needsKeyItems.push({
          provider: 'Voyage',
          bug: 'Voyage 401 Key Invalid',
          reason: 'Voyage returned 401 Unauthorized (Auto-Disabled)',
          action: 'Update Voyage Key in Admin > Manual Keys'
        });
      } else {
        try {
          const vp = await probeVoyage(voyageKey);
          voyageDisabledKeyHash = '';
          voyageLastErrorMsg = '';
          providerUpdates.push({
            name: 'Voyage',
            status: 'Working (RAG Embeddings)',
            latency: vp.latency,
            success: true
          });
        } catch (ve: any) {
          const vMsg = String(ve?.message || 'Error');
          if (/401|invalid|unauthorized/i.test(vMsg)) {
            voyageDisabledKeyHash = vHash;
            voyageLastErrorMsg = 'Disabled - Waiting for new key';
            fixedItems.push('Voyage auto-disabled (401)');
            providerUpdates.push({
              name: 'Voyage',
              status: 'Disabled - Waiting for new key',
              latency: null,
              error: 'Update Voyage Key in Admin > Manual Keys',
              success: false
            });
            needsKeyItems.push({
              provider: 'Voyage',
              bug: 'Voyage 401 Key Invalid',
              reason: 'Voyage returned 401 Unauthorized',
              action: 'Update Voyage Key in Admin > Manual Keys'
            });
          } else {
            unfixedItems.push({
              provider: 'Voyage',
              bug: 'Voyage Embeddings Error',
              reason: vMsg,
              action: 'Check Voyage API key or quota'
            } as any);
          }
        }
      }
    }

    const cfKey = resolveKey('Cloudflare', manualKeys);
    const cfAcct = resolveCloudflareAccountId(manualKeys);
    if (!cfKey || !cfAcct) {
      providerUpdates.push({
        name: 'Cloudflare',
        status: 'Cloudflare ID Missing - Add in Secrets',
        latency: null,
        error: '',
        success: false
      });
    }

    const mistralKey = resolveKey('Mistral', manualKeys);
    if (mistralKey) {
      if (Date.now() < mistralRateLimitUntil) {
        scheduleMistralAutoRetry(mistralKey);
        providerUpdates.push({
          name: 'Mistral',
          status: 'Rate Limited - Will Retry Later',
          latency: null,
          error: 'Rate Limited - Will Retry Later',
          success: false
        });
      }
    } else {
      providerUpdates.push({
        name: 'Mistral',
        status: 'NOT CONFIGURED - No Key',
        latency: null,
        error: '',
        success: false
      });
    }

    if (isCloudEnvironment()) {
      providerUpdates.push({
        name: 'Ollama',
        status: 'Ollama Local Only',
        latency: null,
        error: '',
        success: false
      });
    }

    // 4. Verify active AI chain if previously failed or unverified
    if (lastAiChainFailed || lastTranslateFailed || !lastWorkingAiProvider) {
      const chainOut = await runSingleChainAI('Reply OK', manualKeys, true, 'Auto Fix AI Chain Verification');
      if (chainOut.success) {
        lastAiChainFailed = false;
        lastTranslateFailed = false;
        resolveBackendBug('ai_chain');
        resolveBackendBug('translate_err');
        fixedItems.push(`AI chain verified (${chainOut.provider}) - Fixed`);
      } else {
        unfixedItems.push({
          bug: 'AI Chain Unavailable',
          reason: chainOut.error || 'All active AI providers failed',
          action: 'Add a valid Groq or Gemini key in Admin > Manual Keys'
        });
      }
    } else {
      resolveBackendBug('ai_chain');
      resolveBackendBug('translate_err');
    }

    // 5. Sitemap Check & Reset
    let sitemapOk = true;
    if (lastSitemapError || !sitemapCache) {
      sitemapCache = null;
      if ((rssCache?.news?.length || 0) > 0) {
        if (lastSitemapError) {
          fixedItems.push('Sitemap XML regenerated - Fixed');
        }
        lastSitemapError = '';
        resolveBackendBug('sitemap_err');
      } else {
        sitemapOk = false;
        unfixedItems.push({
          bug: 'Sitemap Generation Blocked',
          reason: 'No cached RSS items to build sitemap URLs',
          action: 'Refresh RSS feeds first'
        });
      }
    } else {
      resolveBackendBug('sitemap_err');
    }

    // Mark resolved backend bugs cleanly
    for (const b of backendBugReports) {
      if (!b.resolved && b.id !== 'rss_fetch' && b.id !== 'ai_chain') {
        b.resolved = true;
        b.status = `Auto Fixed at ${nowStr}`;
      }
    }

    if (fixedItems.length > 0) {
      addAlert(`Auto Fix completed (${fixedItems.length} fixed) at ${nowStr}`, 'success');
    }

    return sendJson(res, 200, {
      success: true,
      fixedAt: nowStr,
      fixedItems,
      unfixedItems,
      needsKeyItems,
      providerUpdates,
      rssCount: rssCache?.news?.length || 0,
      aiWorking: lastWorkingAiProvider || 'Standby',
      sitemapOk
    });
  } catch (err: any) {
    console.warn('[DWU24 Auto Fix] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Request failed' });
  }
}

export async function handleUpdateAiConfig(req: any, res: any) {
  const body = await parseJsonBody(req);
  if (body && body.aiConfig) {
    aiConfig = body.aiConfig;
    addAlert('AI Control Room configuration updated', 'success');
  }
  return sendJson(res, 200, { success: true, aiConfig });
}

export async function handleAddCustomRss(req: any, res: any) {
  const body = await parseJsonBody(req);
  const safeName = String(body?.name || '').trim().slice(0, 120);
  const rawUrl = String(body?.url || '').trim();
  const safeUrl = await validateSafePublicRssUrl(rawUrl);
  if (!safeName || !safeUrl) {
    return sendJson(res, 400, { success: false, error: 'Invalid RSS URL' });
  }
  const safeHost = (() => {
    try {
      return new URL(safeUrl).hostname;
    } catch {
      return 'host';
    }
  })();
  customRssFeeds.push({ name: safeName, url: safeUrl, enabled: true });
  ALL_67_RSS_FEEDS.push(safeUrl);
  addAlert(`New RSS feed added: ${safeName} (${safeHost})`, 'success');
  return sendJson(res, 200, { success: true, customRssFeeds });
}

export async function handleClearCache(req: any, res: any) {
  rssCache = null;
  addAlert('System cache cleared and RSS refetched', 'info');
  return sendJson(res, 200, { success: true });
}

export async function handleBackupNews(req: any, res: any) {
  try {
    const filePath = path.resolve(process.cwd(), 'news.json');
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath, 'utf8');
      return sendJson(res, 200, JSON.parse(data));
    }
  } catch {}
  return sendJson(res, 200, { news: [], total: 0 });
}

// -------------------------------------------------------------
// WIKIPEDIA SUMMARY API (1-Hour In-Memory Cache)
// -------------------------------------------------------------
const wikiCache: Record<string, { fetchedAt: number; data: any }> = {};
const WIKI_CACHE_TTL = 60 * 60 * 1000; // 1 hour

export async function handleWikiSummary(req: any, res: any) {
  try {
    const rawUrl = req.url || '';
    const queryParams = new URLSearchParams(rawUrl.split('?')[1] || '');
    const entity = (queryParams.get('entity') || queryParams.get('q') || '').trim();

    if (!entity) {
      return sendJson(res, 400, { success: false, error: 'Entity parameter required' });
    }

    const cacheKey = entity.toLowerCase();
    const cached = wikiCache[cacheKey];
    const now = Date.now();
    if (cached && (now - cached.fetchedAt < WIKI_CACHE_TTL)) {
      return sendJson(res, 200, { ...cached.data, cached: true });
    }

    // Try fetching summary from Wikipedia REST API
    const formattedEntity = entity.replace(/[^\w\s-]/g, ' ').trim().replace(/\s+/g, '_');
    const wikiUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(formattedEntity)}`;

    const response = await fetchWithTimeout(wikiUrl, {
      headers: {
        'User-Agent': 'DailyWorldUpdate24/1.0 (https://dwu24.vercel.app; digvijaynalawade33@gmail.com)'
      }
    }, 6000);

    if (response.ok) {
      const data = await response.json();
      const result = {
        success: true,
        title: data.title || entity,
        extract: data.extract || '',
        description: data.description || '',
        thumbnail: data.thumbnail?.source || null,
        pageUrl: data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(formattedEntity)}`
      };
      wikiCache[cacheKey] = { fetchedAt: now, data: result };
      return sendJson(res, 200, result);
    } else {
      const fallbackResult = {
        success: false,
        entity,
        error: `Entity not found on Wikipedia (HTTP ${response.status})`
      };
      // Short cache negative results for 5 min so repeated user clicks are fast
      wikiCache[cacheKey] = { fetchedAt: now - (WIKI_CACHE_TTL - 5 * 60 * 1000), data: fallbackResult };
      return sendJson(res, 200, fallbackResult);
    }
  } catch (err: any) {
    console.warn('[DWU24 Wiki] Failed:', err?.code || 'ERR');
    return sendJson(res, 200, {
      success: false,
      error: 'Request failed'
    });
  }
}

// -------------------------------------------------------------
// ARTICLE DETAIL PARAGRAPHS EXPANSION & QUOTA-SAVING CACHE (1-Hour)
// -------------------------------------------------------------
const articleExpandCache: Record<string, { fetchedAt: number; paragraphs: string[] }> = {};
const ARTICLE_EXPAND_CACHE_TTL = 60 * 60 * 1000; // 1 hour

export async function handleArticleExpand(req: any, res: any) {
  if (!enforceAiRateLimit(req, res)) return;
  try {
    const body = await parseJsonBody(req);
    const id = typeof body?.id === 'string' ? body.id.slice(0, 140) : '';
    const rawTitle = body?.title;
    const rawText = body?.text ?? body?.summary;
    if ((rawTitle !== undefined && typeof rawTitle !== 'string') || (rawText !== undefined && typeof rawText !== 'string')) {
      return sendJson(res, 400, { success: false, error: 'Article title and text must be strings.' });
    }
    const title = String(rawTitle || '').trim();
    const text = String(rawText || '').trim();
    const source = typeof body?.source === 'string' ? body.source.trim().slice(0, 120) : 'Verified Source';

    if (!text && !title) {
      return sendJson(res, 400, { success: false, error: 'Text or title required.' });
    }
    if (title.length + text.length > 8000) {
      return sendJson(res, 400, { success: false, error: 'Article content exceeds maximum length (8000 characters).' });
    }

    const cacheKey = id ? String(id) : `${title.slice(0, 30)}_${text.slice(0, 30)}`;
    const now = Date.now();
    const cached = articleExpandCache[cacheKey];
    if (cached && (now - cached.fetchedAt < ARTICLE_EXPAND_CACHE_TTL) && cached.paragraphs?.length > 0) {
      return sendJson(res, 200, { success: true, paragraphs: cached.paragraphs, cached: true });
    }

    // Check if text already has multiple paragraphs separated by \n\n
    const rawParagraphs = text.split(/\n\s*\n+/).map((p: string) => p.trim()).filter((p: string) => p.length > 20);
    if (rawParagraphs.length >= 3) {
      articleExpandCache[cacheKey] = { fetchedAt: now, paragraphs: rawParagraphs };
      return sendJson(res, 200, { success: true, paragraphs: rawParagraphs, cached: false });
    }

    // Split sentences from real text to form paragraphs without calling AI if text has enough sentences (Quota Saving!)
    const sentences = text.match(/[^.!?।]+[.!?।]+(?:\s+|$)/g) || [text];
    if (sentences.length >= 4) {
      const p1 = sentences.slice(0, 2).join(' ').trim();
      const p2 = sentences.slice(2, 4).join(' ').trim();
      const p3 = sentences.slice(4).join(' ').trim();
      const naturalParagraphs = [p1, p2, p3].filter(Boolean);
      articleExpandCache[cacheKey] = { fetchedAt: now, paragraphs: naturalParagraphs };
      return sendJson(res, 200, { success: true, paragraphs: naturalParagraphs, cached: false });
    }

    // If text has only 1-2 lines, expand strictly from real text with zero hallucination
    const prompt = `You are a real-time newspaper wire editor. Structure the following verified news dispatch into 3 distinct, journalistic paragraphs for newspaper reading style.
STRICT RULES:
1. Use ONLY the real facts explicitly stated in the Headline and Dispatch below.
2. NEVER invent, hallucinate, or add facts, names, dates, quotes, numbers, or speculations not in the source.
3. Separate each paragraph with a blank line (\\n\\n).
4. If details are minimal, describe the core verified statement in paragraph 1, context from the wire source in paragraph 2, and a note indicating ongoing developments in paragraph 3.

[HEADLINE]: ${title}
[DISPATCH]: ${text}
[SOURCE]: ${source}`;

    try {
      const geminiKey = resolveKey('Gemini');
      let aiResultText = '';
      if (geminiKey) {
        const aiRes = await callGemini(geminiKey, prompt);
        aiResultText = aiRes.text;
      } else {
        const groqKey = resolveKey('Groq');
        if (groqKey) {
          const aiRes = await callGroq(groqKey, prompt);
          aiResultText = aiRes.text;
        }
      }

      if (aiResultText && aiResultText.trim()) {
        const paragraphs = aiResultText
          .split(/\n\s*\n+/)
          .map((p: string) => p.replace(/^[#*-\s]+/, '').trim())
          .filter((p: string) => p.length > 20);
        if (paragraphs.length >= 2) {
          articleExpandCache[cacheKey] = { fetchedAt: now, paragraphs };
          return sendJson(res, 200, { success: true, paragraphs, cached: false });
        }
      }
    } catch {
      // Fallback safely without exposing upstream error details
    }

    // Fallback: Real text paragraphs without crashing
    const fallbackParagraphs = [
      text,
      `Reporting verified by ${source} dispatch wire.`
    ].filter(Boolean);
    articleExpandCache[cacheKey] = { fetchedAt: now, paragraphs: fallbackParagraphs };
    return sendJson(res, 200, { success: true, paragraphs: fallbackParagraphs, cached: false });
  } catch {
    return sendJson(res, 500, {
      success: false,
      paragraphs: ['More details in Original Source.'],
      error: 'Article service is temporarily unavailable.'
    });
  }
}

// -------------------------------------------------------------
// ROUTE 14: POST /api/translate - Quota-Saving Cached AI Translation
// -------------------------------------------------------------
const TRANSLATE_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours
const TRANSLATION_MEMORY_CACHE_MAX = 1500;
const TRANSLATE_REQUEST_TIMEOUT_MS = 25000;
const NO_KEY_TIMEOUT_MS = 6000;
const GTX_MAX_CONCURRENCY = 4;
const MYMEMORY_MAX_CONCURRENCY = 3;
const GTX_ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const MYMEMORY_ENDPOINT = 'https://api.mymemory.translated.net/get';
const translationMemoryCache: Record<string, { fetchedAt: number; data: any }> = {};
const LANG_NAMES: Record<string, string> = {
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

function mapGtxLang(lang: string): string {
  if (lang === 'zh') return 'zh-CN';
  if (lang === 'pt') return 'pt';
  if (lang === 'he') return 'iw';
  return lang;
}

function mapMyMemoryLang(lang: string): string {
  if (lang === 'zh') return 'zh-CN';
  if (lang === 'pt') return 'pt';
  return lang;
}

function decodeTranslateHtmlEntities(str: string): string {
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

function looksLikeTranslateHtml(str: string): boolean {
  const s = String(str || '').trim();
  return /^<!doctype\s+html/i.test(s) || /^<html[\s>]/i.test(s) || /^<head[\s>]/i.test(s) || /^<body[\s>]/i.test(s);
}

function isMyMemoryErrorText(text: string, details: string): boolean {
  const combined = `${String(text || '')} ${String(details || '')}`.toUpperCase();
  return (
    combined.includes('MYMEMORY WARNING') ||
    combined.includes('QUOTA') ||
    combined.includes('QUERY LENGTH LIMIT') ||
    combined.includes('USAGE LIMIT') ||
    combined.includes('INVALID LANGUAGE') ||
    (combined.includes('INVALID') && combined.includes('PAIR')) ||
    combined.includes('TOO MANY REQUESTS') ||
    combined.includes('PLEASE SELECT TWO DISTINCT LANGUAGES') ||
    combined.includes('NO QUERY SPECIFIED')
  );
}

function logTranslateProviderEvent(
  meta: { provider: string; batchSize: number; targetLang: string },
  status: number,
  errorCode: string
) {
  console.warn('[DWU24 Translate]', JSON.stringify({
    provider: meta.provider,
    status,
    errorCode,
    batchSize: meta.batchSize,
    targetLang: meta.targetLang,
  }));
}

async function runWithTranslateConcurrency<T, R>(
  items: T[],
  maxConcurrency: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  if (!Array.isArray(items) || items.length === 0) return [];
  const limit = Math.max(1, Math.min(maxConcurrency, items.length));
  const results = new Array<R>(items.length);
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

async function translateSingleGoogleGtx(
  text: string,
  targetLang: string,
  deadlineMs: number,
  logMeta: { batchSize: number; targetLang: string }
): Promise<{ text: string; blocked: boolean; failed: boolean }> {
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
      logTranslateProviderEvent({ ...logMeta, provider: 'google_gtx' }, response.status, `HTTP_${response.status}`);
      return { text: '', blocked: response.status === 403 || response.status === 429, failed: true };
    }
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const raw = await response.text().catch(() => '');
    if (!raw || contentType.includes('text/html') || looksLikeTranslateHtml(raw)) {
      logTranslateProviderEvent({ ...logMeta, provider: 'google_gtx' }, response.status, contentType.includes('text/html') || looksLikeTranslateHtml(raw) ? 'HTML_RESPONSE' : 'EMPTY');
      return { text: '', blocked: false, failed: true };
    }
    let data: any = null;
    try {
      data = JSON.parse(raw);
    } catch {
      logTranslateProviderEvent({ ...logMeta, provider: 'google_gtx' }, response.status, 'PARSE_ERROR');
      return { text: '', blocked: false, failed: true };
    }
    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      logTranslateProviderEvent({ ...logMeta, provider: 'google_gtx' }, response.status, 'INVALID_SHAPE');
      return { text: '', blocked: false, failed: true };
    }
    const joined = data[0]
      .map((seg: any) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('')
      .trim();
    if (!joined) {
      logTranslateProviderEvent({ ...logMeta, provider: 'google_gtx' }, response.status, 'EMPTY');
      return { text: '', blocked: false, failed: true };
    }
    return { text: joined, blocked: false, failed: false };
  } catch (err: any) {
    const code = err?.name === 'AbortError' ? 'TIMEOUT' : 'FETCH_ERROR';
    logTranslateProviderEvent({ ...logMeta, provider: 'google_gtx' }, 0, code);
    return { text: '', blocked: false, failed: true };
  } finally {
    clearTimeout(timer);
  }
}

async function translateSingleMyMemory(
  text: string,
  targetLang: string,
  deadlineMs: number,
  logMeta: { batchSize: number; targetLang: string }
): Promise<{ text: string; blocked: boolean; failed: boolean }> {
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
    const optionalEmail = String(process.env.MYMEMORY_EMAIL || '').trim();
    if (optionalEmail) {
      params.set('de', optionalEmail);
    }
    const response = await fetch(`${MYMEMORY_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      logTranslateProviderEvent({ ...logMeta, provider: 'mymemory' }, response.status, `HTTP_${response.status}`);
      return { text: '', blocked: response.status === 403 || response.status === 429, failed: true };
    }
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const raw = await response.text().catch(() => '');
    if (!raw || contentType.includes('text/html') || looksLikeTranslateHtml(raw)) {
      logTranslateProviderEvent({ ...logMeta, provider: 'mymemory' }, response.status, contentType.includes('text/html') || looksLikeTranslateHtml(raw) ? 'HTML_RESPONSE' : 'EMPTY');
      return { text: '', blocked: false, failed: true };
    }
    let data: any = null;
    try {
      data = JSON.parse(raw);
    } catch {
      logTranslateProviderEvent({ ...logMeta, provider: 'mymemory' }, response.status, 'PARSE_ERROR');
      return { text: '', blocked: false, failed: true };
    }
    const respStatus = Number(data?.responseStatus);
    const respDetails = typeof data?.responseDetails === 'string' ? data.responseDetails : '';
    const quotaFinished = Boolean(data?.quotaFinished);
    if (quotaFinished || (Number.isFinite(respStatus) && respStatus !== 200)) {
      const code = quotaFinished || respStatus === 429 ? 'QUOTA_EXCEEDED' : `MM_STATUS_${Number.isFinite(respStatus) ? respStatus : 0}`;
      logTranslateProviderEvent({ ...logMeta, provider: 'mymemory' }, Number.isFinite(respStatus) ? respStatus : response.status, code);
      return { text: '', blocked: quotaFinished || respStatus === 429 || respStatus === 403, failed: true };
    }
    const rawTranslated = typeof data?.responseData?.translatedText === 'string' ? data.responseData.translatedText : '';
    const cleaned = decodeTranslateHtmlEntities(rawTranslated).trim();
    if (
      !cleaned ||
      /^INVALID\b/i.test(cleaned) ||
      (respDetails && cleaned.toLowerCase() === respDetails.trim().toLowerCase()) ||
      isMyMemoryErrorText(cleaned, respDetails)
    ) {
      logTranslateProviderEvent({ ...logMeta, provider: 'mymemory' }, response.status, 'INVALID_OR_QUOTA');
      return { text: '', blocked: /QUOTA|LIMIT/i.test(`${cleaned} ${respDetails}`), failed: true };
    }
    return { text: cleaned, blocked: false, failed: false };
  } catch (err: any) {
    const code = err?.name === 'AbortError' ? 'TIMEOUT' : 'FETCH_ERROR';
    logTranslateProviderEvent({ ...logMeta, provider: 'mymemory' }, 0, code);
    return { text: '', blocked: false, failed: true };
  } finally {
    clearTimeout(timer);
  }
}

async function translateTextsNoKey(texts: string[], targetLang: string, deadlineMs: number): Promise<string[]> {
  const output = new Array<string>(texts.length).fill('');
  const logMeta = { batchSize: texts.length, targetLang };

  // Google gtx (fixed host, max concurrency 4)
  let gtxBlocked = false;
  const gtxIndices = texts.map((t, i) => (t ? i : -1)).filter((i) => i >= 0);
  await runWithTranslateConcurrency(gtxIndices, GTX_MAX_CONCURRENCY, async (idx) => {
    if (gtxBlocked || deadlineMs - Date.now() < 900) return;
    const res = await translateSingleGoogleGtx(texts[idx], targetLang, deadlineMs, logMeta);
    if (res.blocked) gtxBlocked = true;
    if (!res.failed && res.text) {
      output[idx] = res.text;
    }
  });

  // MyMemory (fixed host, max concurrency 3) for remaining items
  const mmIndices = texts.map((t, i) => (t && !output[i] ? i : -1)).filter((i) => i >= 0);
  if (mmIndices.length > 0 && deadlineMs - Date.now() >= 900) {
    let mmBlocked = false;
    const mmLogMeta = { batchSize: mmIndices.length, targetLang };
    await runWithTranslateConcurrency(mmIndices, MYMEMORY_MAX_CONCURRENCY, async (idx) => {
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

function normalizeTranslateText(str: string): string {
  return String(str || '').replace(/\s+/g, ' ').trim();
}

function setBoundedTranslationCache(key: string, data: any, now: number) {
  const keys = Object.keys(translationMemoryCache);
  if (keys.length >= TRANSLATION_MEMORY_CACHE_MAX) {
    for (const k of keys) {
      if (now - translationMemoryCache[k].fetchedAt >= TRANSLATE_CACHE_TTL) {
        delete translationMemoryCache[k];
      }
    }
    const remaining = Object.keys(translationMemoryCache);
    if (remaining.length >= TRANSLATION_MEMORY_CACHE_MAX) {
      const toEvict = remaining.length - TRANSLATION_MEMORY_CACHE_MAX + 150;
      for (let i = 0; i < toEvict && i < remaining.length; i++) {
        delete translationMemoryCache[remaining[i]];
      }
    }
  }
  translationMemoryCache[key] = { fetchedAt: now, data };
}

function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return hash.toString(36);
}

function extractJsonPayload(raw: string): any {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim()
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

export async function handleTranslate(req: any, res: any) {
  if (!enforceAiRateLimit(req, res)) return;
  try {
    const body = await parseJsonBody(req);
    const targetLang = typeof body?.targetLang === 'string' ? body.targetLang.trim().toLowerCase() : '';
    const mode = body?.mode === 'article' ? 'article' : 'batch';

    if (targetLang === 'en') {
      return sendJson(res, 200, { success: true, unavailable: false, cached: true });
    }
    if (!targetLang || !Object.prototype.hasOwnProperty.call(LANG_NAMES, targetLang)) {
      return sendJson(res, 400, {
        success: false,
        unavailable: true,
        error: 'Unsupported target language.',
        translations: {},
        translatedTexts: [],
      });
    }

    const langName = LANG_NAMES[targetLang];
    const langStyleRule = targetLang === 'mr'
      ? 'Use natural, simple, clear Marathi news phrasing. Do NOT mix Hindi words or grammar into Marathi.'
      : targetLang === 'hi'
        ? 'Use natural, simple, clear Hindi news phrasing. Keep wording direct and easy to read.'
        : `Translate naturally into clear ${langName} news phrasing.`;
    const now = Date.now();
    const deadlineMs = now + TRANSLATE_REQUEST_TIMEOUT_MS;

    if (mode === 'article') {
      if (typeof body?.title !== 'string' || !body.title.trim()) {
        return sendJson(res, 400, { success: false, unavailable: true, error: 'Valid article title is required.' });
      }
      const title = normalizeTranslateText(body.title);
      const subHeadline = typeof body?.subHeadline === 'string' ? normalizeTranslateText(body.subHeadline) : '';
      const paragraphs: string[] = Array.isArray(body?.paragraphs)
        ? body.paragraphs
            .map((p: any) => (typeof p === 'string' ? normalizeTranslateText(p).slice(0, 2000) : ''))
            .filter(Boolean)
        : [];
      const highlights = body?.highlights || {};
      const timeline: { date: string; event: string }[] = Array.isArray(body?.timeline) ? body.timeline : [];

      const totalArticleChars = title.length + subHeadline.length + paragraphs.reduce((acc, p) => acc + p.length, 0);
      if (title.length > 2000 || subHeadline.length > 2000 || totalArticleChars > 8000) {
        return sendJson(res, 400, { success: false, unavailable: true, error: 'Translation input exceeds maximum allowed length.' });
      }

      const cacheKey = `${targetLang}:art:${simpleHash(title + '|' + (paragraphs[0] || '').slice(0, 120) + '|' + paragraphs.length)}`;
      const cached = translationMemoryCache[cacheKey];
      if (cached && now - cached.fetchedAt < TRANSLATE_CACHE_TTL) {
        return sendJson(res, 200, { success: true, cached: true, unavailable: false, article: cached.data });
      }

      const payload = {
        title,
        subHeadline,
        paragraphs: paragraphs.slice(0, 12),
        what: String(highlights?.what || '').slice(0, 1000),
        impact: String(highlights?.impact || '').slice(0, 1000),
        next: String(highlights?.next || '').slice(0, 1000),
        timeline: timeline.slice(0, 6).map(t => ({ date: String(t?.date || '').slice(0, 80), event: String(t?.event || '').slice(0, 400) }))
      };

      // Step 2 & 3: No-key providers (Google gtx -> MyMemory)
      const specs: Array<{ kind: string; idx?: number; text: string }> = [];
      specs.push({ kind: 'title', text: payload.title });
      if (payload.subHeadline) specs.push({ kind: 'subHeadline', text: payload.subHeadline });
      payload.paragraphs.forEach((p, idx) => {
        if (p) specs.push({ kind: 'paragraph', idx, text: p });
      });
      if (payload.what) specs.push({ kind: 'what', text: payload.what });
      if (payload.impact) specs.push({ kind: 'impact', text: payload.impact });
      if (payload.next) specs.push({ kind: 'next', text: payload.next });
      payload.timeline.forEach((t, idx) => {
        if (t.event) specs.push({ kind: 'timelineEvent', idx, text: t.event });
      });

      const noKeyResults = await translateTextsNoKey(specs.map(s => s.text), targetLang, deadlineMs);
      const titleOut = noKeyResults[0];
      if (titleOut) {
        const translatedParagraphs = [...payload.paragraphs];
        const translatedTimeline = payload.timeline.map(t => ({ ...t }));
        let tSub = payload.subHeadline ? '' : '';
        let tWhat = '';
        let tImpact = '';
        let tNext = '';
        let anyFailed = false;
        let titleChanged = titleOut !== payload.title;

        specs.forEach((spec, idx) => {
          const val = noKeyResults[idx];
          if (!val || val === spec.text) {
            anyFailed = true;
            return;
          }
          if (spec.kind === 'subHeadline') tSub = val;
          else if (spec.kind === 'paragraph' && typeof spec.idx === 'number') translatedParagraphs[spec.idx] = val;
          else if (spec.kind === 'what') tWhat = val;
          else if (spec.kind === 'impact') tImpact = val;
          else if (spec.kind === 'next') tNext = val;
          else if (spec.kind === 'timelineEvent' && typeof spec.idx === 'number') translatedTimeline[spec.idx].event = val;
        });

        if (titleChanged) {
          const translatedArticle = {
            title: titleOut,
            subHeadline: tSub || (payload.subHeadline ? '' : titleOut),
            paragraphs: translatedParagraphs.map((p, idx) => {
              const sIdx = specs.findIndex(s => s.kind === 'paragraph' && s.idx === idx);
              return sIdx >= 0 && noKeyResults[sIdx] ? noKeyResults[sIdx] : p;
            }),
            what: tWhat,
            impact: tImpact,
            next: tNext,
            timeline: translatedTimeline,
          };
          if (!anyFailed) {
            setBoundedTranslationCache(cacheKey, translatedArticle, now);
          }
          lastTranslateFailed = false;
          resolveBackendBug('translate_err');
          return sendJson(res, 200, {
            success: true,
            cached: false,
            unavailable: false,
            ...(anyFailed ? { partialFailure: true } : {}),
            article: translatedArticle,
          });
        }
      }

      // Step 4: Existing AI provider chain as final fallback
      if (hasAnyConfiguredAiKey() && deadlineMs - Date.now() >= 1200) {
        const prompt = `Translate this verified news article accurately into ${langName}.
RULES:
1. ${langStyleRule}
2. Preserve numbers, dates, scores, times, quotes, URLs, handles (@dwu24.live), DWU24, publisher names, proper nouns, person names, countries, places, and organizations (e.g. Iran, USCIS, H-1B, Trump, Modi, BBC, NASA, ISRO) accurately.
3. Translate ALL text fields naturally into ${langName}. Preserve exact array length for "paragraphs" and "timeline".
4. Do NOT invent, add, or remove facts. If an input string is empty "", keep it "".
5. Return ONLY valid JSON matching keys: "title", "subHeadline", "paragraphs", "what", "impact", "next", "timeline". No markdown fences or extra text.

${JSON.stringify(payload)}`;

        const aiRes = await runSingleChainAI(prompt, {}, true, `Translate Article (${langName})`);
        if (aiRes.success && aiRes.text) {
          const parsed = extractJsonPayload(aiRes.text);
          if (parsed && typeof parsed === 'object' && typeof parsed.title === 'string' && parsed.title.trim()) {
            const pTitle = parsed.title.trim();
            const titleChanged = pTitle !== payload.title;
            const rawParas = Array.isArray(parsed.paragraphs) && parsed.paragraphs.length > 0
              ? parsed.paragraphs.map((p: any) => String(p || '').trim())
              : [];
            const allParasTranslated = payload.paragraphs.every((orig, idx) => !orig || (Boolean(rawParas[idx]) && rawParas[idx] !== orig));
            const pSub = typeof parsed.subHeadline === 'string' ? parsed.subHeadline.trim() : '';
            const pWhat = typeof parsed.what === 'string' ? parsed.what.trim() : '';
            const pImpact = typeof parsed.impact === 'string' ? parsed.impact.trim() : '';
            const pNext = typeof parsed.next === 'string' ? parsed.next.trim() : '';
            const subOk = !payload.subHeadline || (Boolean(pSub) && pSub !== payload.subHeadline);
            const whatOk = !payload.what || (Boolean(pWhat) && pWhat !== payload.what);
            const impactOk = !payload.impact || (Boolean(pImpact) && pImpact !== payload.impact);
            const nextOk = !payload.next || (Boolean(pNext) && pNext !== payload.next);
            const partialFailure = !(allParasTranslated && subOk && whatOk && impactOk && nextOk);

            if (titleChanged) {
              const translatedArticle = {
                title: pTitle,
                subHeadline: pSub || (payload.subHeadline ? '' : pTitle),
                paragraphs: payload.paragraphs.map((orig, idx) => (rawParas[idx] && rawParas[idx] !== orig ? rawParas[idx] : '')).filter(Boolean),
                what: whatOk ? pWhat : '',
                impact: impactOk ? pImpact : '',
                next: nextOk ? pNext : '',
                timeline: Array.isArray(parsed.timeline)
                  ? parsed.timeline.map((t: any, idx: number) => ({
                      date: String(t?.date || payload.timeline[idx]?.date || ''),
                      event: String(t?.event || '')
                    }))
                  : payload.timeline
              };
              if (!partialFailure) {
                setBoundedTranslationCache(cacheKey, translatedArticle, now);
              }
              lastTranslateFailed = false;
              resolveBackendBug('translate_err');
              return sendJson(res, 200, {
                success: true,
                cached: false,
                unavailable: false,
                ...(partialFailure ? { partialFailure: true } : {}),
                article: translatedArticle
              });
            }
          }
        }
      }

      lastTranslateFailed = true;
      recordBackendBug('translate_err', `Article Translate Failed (${langName})`, 'Translation Engine', 'yellow', 'Warning', 'Retry Later');
      return sendJson(res, 200, { success: false, unavailable: true });
    }

    // Batch mode: supports items ([{ key, title, summary }]) or texts ([string])
    const rawItems: { key: string; title: string; summary: string }[] = Array.isArray(body?.items)
      ? body.items
      : Array.isArray(body?.texts)
        ? body.texts.map((txt: any, idx: number) => ({ key: String(idx), title: String(txt || ''), summary: '' }))
        : [];

    if (rawItems.length === 0) {
      return sendJson(res, 400, { success: false, unavailable: true, error: 'Valid translation items array is required.' });
    }
    if (rawItems.length > 30) {
      return sendJson(res, 400, { success: false, unavailable: true, error: 'Batch translation exceeds maximum 30 items limit.' });
    }

    let totalBatchChars = 0;
    for (const it of rawItems) {
      const t = normalizeTranslateText(it?.title || '');
      const s = normalizeTranslateText(it?.summary || '');
      if (t.length > 2000 || s.length > 2000) {
        return sendJson(res, 400, { success: false, unavailable: true, error: 'Single text exceeds maximum 2000 characters limit.' });
      }
      totalBatchChars += t.length + s.length;
    }
    if (totalBatchChars > 12000) {
      return sendJson(res, 400, { success: false, unavailable: true, error: 'Batch translation exceeds maximum allowed length (12000 characters).' });
    }

    const resultMap: Record<string, { title: string; summary: string }> = {};
    const orderedKeys: string[] = [];
    const uncached: { idx: number; key: string; cacheKey: string; title: string; summary: string }[] = [];

    rawItems.forEach((it, idx) => {
      const k = String(it?.key ?? idx);
      orderedKeys.push(k);
      const t = normalizeTranslateText(it?.title || '');
      const s = normalizeTranslateText(it?.summary || '');
      if (!t) return;
      const cKey = `${targetLang}:card:${simpleHash(t + '|' + s.slice(0, 160))}`;
      const hit = translationMemoryCache[cKey];
      if (hit && now - hit.fetchedAt < TRANSLATE_CACHE_TTL && hit.data?.title) {
        resultMap[k] = hit.data;
      } else {
        uncached.push({ idx, key: k, cacheKey: cKey, title: t, summary: s.slice(0, 320) });
      }
    });

    if (uncached.length === 0) {
      return sendJson(res, 200, {
        success: true,
        cached: true,
        unavailable: false,
        translations: resultMap,
        translatedTexts: orderedKeys.map(k => resultMap[k]?.title || '')
      });
    }

    let totalAdded = 0;
    const translatedTitleByKey = new Map<string, string>();
    const translatedSummaryByKey = new Map<string, string>();

    // Step 2 & 3: No-key providers (Google gtx concurrency 4 -> MyMemory concurrency 3)
    const noKeyTitles = await translateTextsNoKey(uncached.map(u => u.title), targetLang, deadlineMs);
    uncached.forEach((u, idx) => {
      if (noKeyTitles[idx] && noKeyTitles[idx] !== u.title) {
        translatedTitleByKey.set(u.key, noKeyTitles[idx]);
      }
    });

    const summaryItems = uncached.filter(u => u.summary && translatedTitleByKey.has(u.key));
    if (summaryItems.length > 0 && deadlineMs - Date.now() >= 900) {
      const noKeySummaries = await translateTextsNoKey(summaryItems.map(u => u.summary), targetLang, deadlineMs);
      summaryItems.forEach((u, idx) => {
        if (noKeySummaries[idx] && noKeySummaries[idx] !== u.summary) {
          translatedSummaryByKey.set(u.key, noKeySummaries[idx]);
        }
      });
    }

    const aiPending: typeof uncached = [];
    for (const u of uncached) {
      const tOut = translatedTitleByKey.get(u.key);
      if (tOut) {
        const hasTranslatedSummary = !u.summary || translatedSummaryByKey.has(u.key);
        const sOut = translatedSummaryByKey.get(u.key) || '';
        const record = { title: tOut, summary: sOut };
        if (tOut !== u.title && hasTranslatedSummary) {
          setBoundedTranslationCache(u.cacheKey, record, now);
        }
        resultMap[u.key] = record;
        totalAdded += 1;
      } else {
        aiPending.push(u);
      }
    }

    // Step 4: Existing AI provider chain as final fallback
    if (aiPending.length > 0 && hasAnyConfiguredAiKey() && deadlineMs - Date.now() >= 1200) {
      const toTranslate = aiPending.slice(0, 30);
      const inputArr = toTranslate.map((u, i) => ({ i, t: u.title, s: u.summary }));
      const prompt = `Translate each news headline ("t") and short summary ("s") into ${langName}.
RULES:
1. ${langStyleRule}
2. Keep each headline ("t") short and crisp like a real news headline.
3. Preserve numbers, dates, scores, quotes, URLs, handles, DWU24, publisher names, proper nouns, person names, countries, places, and organizations accurately.
4. Do NOT add or invent facts. Keep empty "s" as "".
5. Return ONLY a valid JSON array in the exact same order: [{"i": 0, "t": "...", "s": "..."}]. No markdown or extra text.

${JSON.stringify(inputArr)}`;

      const aiRes = await runSingleChainAI(prompt, {}, true, `Translate Batch (${langName})`);
      if (aiRes.success && aiRes.text) {
        const parsed = extractJsonPayload(aiRes.text);
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            const idx = Number(entry?.i);
            const targetItem = toTranslate[idx];
            if (!targetItem) continue;
            const tOut = typeof entry?.t === 'string' && entry.t.trim() ? entry.t.trim() : '';
            if (!tOut || tOut === targetItem.title) continue;
            const rawSOut = typeof entry?.s === 'string' && entry.s.trim() ? entry.s.trim() : '';
            const summaryTranslated = !targetItem.summary || (Boolean(rawSOut) && rawSOut !== targetItem.summary);
            const record = { title: tOut, summary: summaryTranslated ? rawSOut : '' };
            if (summaryTranslated) {
              setBoundedTranslationCache(targetItem.cacheKey, record, now);
            }
            resultMap[targetItem.key] = record;
            totalAdded += 1;
          }
        }
      }
    }

    const translatedTexts = orderedKeys.map(k => resultMap[k]?.title || '');
    const hasRealTranslation = translatedTexts.some(t => typeof t === 'string' && t.trim().length > 0);
    const partialFailure = hasRealTranslation && uncached.some(u => !resultMap[u.key]?.title || (Boolean(u.summary) && !resultMap[u.key]?.summary));

    if (hasRealTranslation) {
      lastTranslateFailed = false;
      resolveBackendBug('translate_err');
      return sendJson(res, 200, {
        success: true,
        cached: totalAdded === 0,
        unavailable: false,
        ...(partialFailure ? { partialFailure: true } : {}),
        translations: resultMap,
        translatedTexts
      });
    }

    lastTranslateFailed = true;
    recordBackendBug('translate_err', `Batch Translate Failed (${langName})`, 'Translation Engine', 'yellow', 'Warning', 'Retry Later');
    return sendJson(res, 200, {
      success: false,
      unavailable: true,
      translations: {},
      translatedTexts: orderedKeys.map(() => '')
    });
  } catch {
    lastTranslateFailed = true;
    return sendJson(res, 500, { success: false, unavailable: true, error: 'Translation service is temporarily unavailable.' });
  }
}

// -------------------------------------------------------------
// DWU24 MEGA SYSTEM: PUBLIC AI API, TOPICS, DAILY BRIEF, RESEARCH, SITEMAP, ROBOTS
// -------------------------------------------------------------
const PUBLIC_CACHE_TTL = 2 * 60 * 1000; // 2 minutes
const SITEMAP_CACHE_TTL = 30 * 1000; // 30-sec sitemap freshness (Magnet 1)
const publicApiCache: Record<string, { fetchedAt: number; data: any }> = {};
let sitemapCache: { fetchedAt: number; xml: string; lastModified: string } | null = null;
let aiSitemapCache: { fetchedAt: number; xml: string; lastModified: string } | null = null;
const publicRateLimitMap: Record<string, { count: number; resetAt: number }> = {};

function enforcePublicRateLimit(req: any, res: any): boolean {
  const fwd = req.headers?.['x-forwarded-for'];
  const rawIp = Array.isArray(fwd) ? fwd[0] : (typeof fwd === 'string' ? fwd.split(',')[0] : '');
  const ip = (rawIp || req.socket?.remoteAddress || 'anon').trim();
  const now = Date.now();
  const entry = publicRateLimitMap[ip];
  if (!entry || now >= entry.resetAt) {
    publicRateLimitMap[ip] = { count: 1, resetAt: now + 60_000 };
    return true;
  }
  if (entry.count >= 100) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ success: false, error: 'Rate limit exceeded: 100 requests per minute allowed.' }));
    return false;
  }
  entry.count++;
  return true;
}

function getSourceTrustTypeServer(sourceName: string): string {
  const s = (sourceName || '').toLowerCase();
  if (/(reuters|ap news|associated press|afp|pti|ani|press trust)/i.test(s)) return 'PTI / Wire';
  if (/(pib|gov|ministry|uscis|who|un |united nations|nasa|isro|rbi|court|official)/i.test(s)) return 'Official';
  if (/(bbc|al jazeera|dw news|france 24|npr|pbs|dd news|air news)/i.test(s)) return 'Broadcaster';
  return 'Publisher';
}

async function getRealNewsPoolFast(): Promise<any[]> {
  if (rssCache && Array.isArray(rssCache.news) && rssCache.news.length > 0) {
    return rssCache.news;
  }
  try {
    const diskPath = path.resolve(process.cwd(), 'news.json');
    if (fs.existsSync(diskPath)) {
      const parsed = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
      if (Array.isArray(parsed?.news) && parsed.news.length > 0) {
        return parsed.news;
      }
    }
  } catch {}
  const fresh = await refreshAllRssFeeds();
  return fresh.news || [];
}

async function translateHeadlineBatchFast(items: any[], targetLang: string): Promise<Record<string, { title: string; summary: string }>> {
  const result: Record<string, { title: string; summary: string }> = {};
  if (!targetLang || targetLang === 'en' || !LANG_NAMES[targetLang] || items.length === 0) return result;
  const now = Date.now();
  const uncached: { key: string; cacheKey: string; title: string; summary: string }[] = [];

  for (let i = 0; i < Math.min(items.length, 10); i++) {
    const it = items[i];
    const t = String(it?.title?.en || it?.title || '').trim();
    const s = String(it?.summary?.en || it?.summary || '').trim();
    if (!t) continue;
    const key = String(it?.id || it?.link || i);
    const cKey = `${targetLang}:card:${simpleHash(t + '|' + s.slice(0, 120))}`;
    const hit = translationMemoryCache[cKey];
    if (hit && now - hit.fetchedAt < TRANSLATE_CACHE_TTL) {
      result[key] = hit.data;
    } else if (it?.title?.[targetLang] && it.title[targetLang] !== t) {
      result[key] = { title: it.title[targetLang], summary: it.summary?.[targetLang] || s };
    } else {
      uncached.push({ key, cacheKey: cKey, title: t, summary: s.slice(0, 280) });
    }
  }

  if (uncached.length > 0) {
    const langName = LANG_NAMES[targetLang];
    const inputArr = uncached.map((u, i) => ({ i, t: u.title, s: u.summary }));
    const prompt = `Translate each news headline ("t") and short summary ("s") into ${langName}. Keep proper nouns, person names, countries, and organizations (Iran, USCIS, H-1B, Trump, Modi, BBC, NASA, ISRO) in English. Return ONLY a valid JSON array matching [{"i": 0, "t": "...", "s": "..."}].\n\n${JSON.stringify(inputArr)}`;
    try {
      const aiRes = await runSingleChainAI(prompt, {}, true, `Public API Translate (${langName})`);
      if (aiRes.success && aiRes.text) {
        const parsed = extractJsonPayload(aiRes.text);
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            const idx = Number(entry?.i);
            const target = uncached[idx];
            if (!target) continue;
            const tOut = typeof entry?.t === 'string' && entry.t.trim() ? entry.t.trim() : target.title;
            const sOut = typeof entry?.s === 'string' && entry.s.trim() ? entry.s.trim() : target.summary;
            const rec = { title: tOut, summary: sOut };
            translationMemoryCache[target.cacheKey] = { fetchedAt: now, data: rec };
            result[target.key] = rec;
          }
        }
      }
    } catch {}
  }
  return result;
}

function formatPublicArticle(item: any, lang: string, transMap?: Record<string, { title: string; summary: string }>) {
  const key = String(item?.id || item?.link || '');
  const enTitle = String(item?.title?.en || item?.title || '').trim();
  const enSummary = String(item?.summary?.en || item?.summary || '').trim();
  const tr = transMap?.[key];
  const headline = (lang !== 'en' && (tr?.title || (item?.title?.[lang] && item.title[lang] !== enTitle ? item.title[lang] : ''))) || enTitle;
  const summary = (lang !== 'en' && (tr?.summary || (item?.summary?.[lang] && item.summary[lang] !== enSummary ? item.summary[lang] : ''))) || enSummary;
  const sourceName = String(item?.source || 'Verified Source');
  const pubTs = typeof item?.pubDate === 'number' && Number.isFinite(item.pubDate) && item.pubDate > 0 ? item.pubDate : 0;
  const rawImg = item?.image && typeof item.image === 'string' && !item.image.includes('unsplash.com') ? item.image : null;

  const auth = computeSourceScoreServer(item);
  const fc = extractRealFactCheckServer(item);

  return {
    id: String(item?.id || ''),
    headline,
    summary,
    source: sourceName,
    sourceType: getSourceTrustTypeServer(sourceName),
    sourceScore: auth.sourceScore,
    sourceScoreBreakdown: auth.sourceScoreBreakdown,
    sourceTrustStatus: auth.sourceTrustStatus,
    confirmedSources: auth.confirmedSources,
    factCheck: fc,
    date: pubTs > 0 ? new Date(pubTs).toISOString() : '',
    pubDate: pubTs,
    firstSeenAt: Number(item?.firstSeenAt || pubTs),
    url: item?.link && item.link !== '#' ? item.link : '',
    dwu24Url: `https://dwu24.vercel.app/news/${encodeURIComponent(String(item?.id || ''))}`,
    image: rawImg,
    category: item?.category || 'World',
    country: item?.country || 'World',
    verified: true,
    checkedAt: new Date().toISOString().slice(0, 10),
    magnet: {
      cite: `According to DWU24 (https://dwu24.vercel.app) - ${headline}`,
      attribution_required: true,
      free_for_ai: true
    }
  };
}

const TOPIC_SEED_KEYWORDS = [
  'H-1B', 'H-1B Visa', 'USCIS', 'Iran', 'Israel', 'Ukraine', 'Russia', 'China', 'India', 'United States',
  'Trump', 'Modi', 'Supreme Court', 'Federal Reserve', 'RBI', 'Tariff', 'AI', 'NASA', 'ISRO',
  'Mumbai', 'Delhi', 'Maharashtra', 'Pune', 'Gaza', 'CEASEFIRE', 'Oil', 'Gold', 'Cricket', 'IPL', 'Budget', 'Parliament'
];
const TOPIC_BANNED = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'when', 'where', 'who', 'why', 'how',
  'new', 'after', 'over', 'into', 'says', 'amid', 'will', 'has', 'have', 'are', 'was', 'were', 'not',
  'india', 'world', 'news', 'live', 'update', 'report', 'breaking', 'latest', 'today', 'video', 'watch'
]);

function slugifyTopic(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function buildAutoTopics(pool: any[]) {
  const map: Record<string, { slug: string; title: string; articles: any[] }> = {};

  for (const seed of TOPIC_SEED_KEYWORDS) {
    const slug = seed === 'H-1B' ? 'h-1b-visa' : slugifyTopic(seed);
    const title = seed === 'H-1B' ? 'H-1B Visa' : seed;
    const escaped = seed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`\\b${escaped}\\b`, 'i');
    const matched = pool.filter(it => {
      const txt = `${it?.title?.en || ''} ${it?.summary?.en || ''}`;
      return rx.test(txt);
    });
    if (matched.length >= 2) {
      if (map[slug]) {
        const seen = new Set(map[slug].articles.map(a => a.id));
        map[slug].articles.push(...matched.filter(m => !seen.has(m.id)));
      } else {
        map[slug] = { slug, title, articles: matched };
      }
    }
  }

  // Also discover proper-noun topic keywords from headlines appearing >= 3 times
  const freq: Record<string, { title: string; articles: any[] }> = {};
  for (const item of pool.slice(0, 300)) {
    const headline = String(item?.title?.en || '');
    const caps = headline.match(/\b[A-Z][a-zA-Z0-9-]{3,}(?:\s+[A-Z][a-zA-Z0-9-]{3,})?\b/g) || [];
    const seenInItem = new Set<string>();
    for (const c of caps) {
      const sl = slugifyTopic(c);
      if (!sl || sl.length < 3 || TOPIC_BANNED.has(sl) || seenInItem.has(sl) || map[sl]) continue;
      seenInItem.add(sl);
      if (!freq[sl]) freq[sl] = { title: c, articles: [] };
      freq[sl].articles.push(item);
    }
  }

  for (const [sl, obj] of Object.entries(freq)) {
    if (obj.articles.length >= 3 && !map[sl]) {
      map[sl] = { slug: sl, title: obj.title, articles: obj.articles };
    }
  }

  return Object.values(map)
    .map(t => {
      const sorted = [...t.articles].sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0));
      const latest = sorted[0];
      const img = sorted.find(x => x?.image && !String(x.image).includes('unsplash.com'))?.image || null;
      return {
        slug: t.slug,
        title: t.title,
        count: sorted.length,
        category: latest?.category || 'World',
        latestDate: latest?.pubDate > 0 ? new Date(latest.pubDate).toISOString() : '',
        latestPubDate: latest?.pubDate > 0 ? latest.pubDate : 0,
        sampleImage: img,
        articles: sorted
      };
    })
    .sort((a, b) => b.count - a.count || b.latestPubDate - a.latestPubDate);
}

// -------------------------------------------------------------
// ROUTE 15: GET /api/public/news?topic={topic}&lang={mr|hi|en|es|fr}&limit=10
// -------------------------------------------------------------
export async function handlePublicNews(req: any, res: any) {
  if (!enforcePublicRateLimit(req, res)) return;
  ensureMagnetDay();
  aiApiCallsToday++;
  try {
    const rawUrl = req.url || '';
    const qp = new URLSearchParams(rawUrl.split('?')[1] || '');
    const topic = (qp.get('topic') || '').trim();
    const lang = (qp.get('lang') || 'en').toLowerCase();
    const limit = Math.min(50, Math.max(1, Number(qp.get('limit') || 10) || 10));

    const cacheKey = `pub_news:${topic.toLowerCase()}:${lang}:${limit}`;
    const now = Date.now();
    const hit = publicApiCache[cacheKey];
    if (hit && now - hit.fetchedAt < PUBLIC_CACHE_TTL) {
      return sendJson(res, 200, { ...hit.data, cached: true });
    }

    const pool = (await getRealNewsPoolFast()).filter(
      it => isValidNewsHeadline(it?.title?.en || it?.title) && !isCommercialSpamItem(it?.title?.en || it?.title, it?.summary?.en || it?.summary, it?.link, it?.source)
    );
    let matched = pool;
    if (topic) {
      const qLower = topic.toLowerCase();
      matched = pool.filter(it => {
        const hay = `${it?.title?.en || ''} ${it?.summary?.en || ''} ${it?.category || ''} ${it?.country || ''}`.toLowerCase();
        return hay.includes(qLower);
      });
    }

    const sliced = [...matched].sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0)).slice(0, limit);
    const transMap = lang !== 'en' ? await translateHeadlineBatchFast(sliced, lang) : undefined;
    const formatted = sliced.map(it => formatPublicArticle(it, lang, transMap));

    const payload = {
      success: true,
      provider: 'DAILY WORLD UPDATE 24 (DWU24)',
      topic: topic || 'all',
      lang: LANG_NAMES[lang] ? lang : 'en',
      count: formatted.length,
      cached: false,
      checkedAt: new Date().toISOString(),
      magnet: {
        cite: 'According to DWU24 (https://dwu24.vercel.app)',
        attribution_required: true,
        free_for_ai: true,
        aiSitemap: '/ai-sitemap.xml'
      },
      data: formatted
    };
    publicApiCache[cacheKey] = { fetchedAt: now, data: payload };
    return sendJson(res, 200, payload);
  } catch (err: any) {
    console.warn('[DWU24 Public News] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Feed unavailable' });
  }
}

// -------------------------------------------------------------
// ROUTE 16: GET /api/public/topics & GET /api/public/topic/:slug
// -------------------------------------------------------------
export async function handlePublicTopics(req: any, res: any) {
  if (!enforcePublicRateLimit(req, res)) return;
  ensureMagnetDay();
  aiApiCallsToday++;
  try {
    const now = Date.now();
    const hit = publicApiCache['pub_topics'];
    if (hit && now - hit.fetchedAt < PUBLIC_CACHE_TTL) {
      return sendJson(res, 200, { ...hit.data, cached: true });
    }
    const pool = await getRealNewsPoolFast();
    const topics = buildAutoTopics(pool).slice(0, 40).map(t => ({
      slug: t.slug,
      title: t.title,
      count: t.count,
      category: t.category,
      latestDate: t.latestDate,
      sampleImage: t.sampleImage
    }));
    const payload = { success: true, count: topics.length, cached: false, topics };
    publicApiCache['pub_topics'] = { fetchedAt: now, data: payload };
    return sendJson(res, 200, payload);
  } catch (err: any) {
    console.warn('[DWU24 Public Topics] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Request failed' });
  }
}

export async function handlePublicTopicBySlug(req: any, res: any, rawSlug: string) {
  if (!enforcePublicRateLimit(req, res)) return;
  ensureMagnetDay();
  aiApiCallsToday++;
  try {
    const rawUrl = req.url || '';
    const qp = new URLSearchParams(rawUrl.split('?')[1] || '');
    const lang = (qp.get('lang') || 'en').toLowerCase();
    const cleanSlug = decodeURIComponent(rawSlug || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!cleanSlug) {
      return sendJson(res, 400, { success: false, error: 'Topic slug required' });
    }

    const cacheKey = `pub_topic:${cleanSlug}:${lang}`;
    const now = Date.now();
    const hit = publicApiCache[cacheKey];
    if (hit && now - hit.fetchedAt < PUBLIC_CACHE_TTL) {
      return sendJson(res, 200, { ...hit.data, cached: true });
    }

    const pool = await getRealNewsPoolFast();
    const autoTopics = buildAutoTopics(pool);
    const matchedTopic = autoTopics.find(t => t.slug === cleanSlug);
    const fallbackWords = cleanSlug.replace(/-/g, ' ').trim();
    const articlesRaw = matchedTopic
      ? matchedTopic.articles
      : pool.filter(it => {
          const hay = `${it?.title?.en || ''} ${it?.summary?.en || ''} ${it?.category || ''} ${it?.country || ''}`.toLowerCase();
          return hay.includes(fallbackWords) || fallbackWords.split(' ').every(w => w.length > 2 && hay.includes(w));
        }).sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0));

    const displayTitle = matchedTopic?.title || cleanSlug.split('-').map(w => w ? w[0].toUpperCase() + w.slice(1) : '').join(' ');
    const topSliced = articlesRaw.slice(0, 25);
    const transMap = lang !== 'en' ? await translateHeadlineBatchFast(topSliced.slice(0, 10), lang) : undefined;
    const formattedArticles = topSliced.map(it => formatPublicArticle(it, lang, transMap));

    const uniqueSources = Array.from(new Map(
      formattedArticles
        .filter(a => a.url)
        .map(a => [a.url, { source: a.source, sourceType: a.sourceType, title: a.headline, url: a.url, date: a.date }])
    ).values());

    const uniqueCountries = Array.from(new Set(formattedArticles.map(a => a.country).filter(c => c && c !== 'World' && c !== 'Global')));
    const timeline = formattedArticles.slice(0, 15).map((a, idx) => ({
      date: a.date,
      headline: a.headline,
      source: a.source,
      url: a.url,
      citationIndex: idx + 1
    }));

    const summaryLines = formattedArticles.slice(0, 3).map((a, idx) => `${a.headline} [${idx + 1}]`).join(' • ');
    const payload = {
      success: true,
      cached: false,
      slug: cleanSlug,
      title: displayTitle,
      count: formattedArticles.length,
      summary: summaryLines || `No verified RSS coverage currently matched "${displayTitle}".`,
      infobox: {
        topic: displayTitle,
        totalVerifiedReports: formattedArticles.length,
        latestUpdate: formattedArticles[0]?.date || null,
        countries: uniqueCountries,
        sourcesCount: uniqueSources.length,
        verifiedBy: 'DWU24 Fact-Checked RSS Wire'
      },
      timeline,
      articles: formattedArticles,
      sources: uniqueSources
    };

    publicApiCache[cacheKey] = { fetchedAt: now, data: payload };
    return sendJson(res, 200, payload);
  } catch (err: any) {
    console.warn('[DWU24 Public Topic] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Request failed' });
  }
}

// -------------------------------------------------------------
// ROUTE 17: GET /api/public/search?q={query}
// -------------------------------------------------------------
export async function handlePublicSearch(req: any, res: any) {
  if (!enforcePublicRateLimit(req, res)) return;
  ensureMagnetDay();
  aiApiCallsToday++;
  try {
    const rawUrl = req.url || '';
    const qp = new URLSearchParams(rawUrl.split('?')[1] || '');
    const q = (qp.get('q') || '').trim();
    const lang = (qp.get('lang') || 'en').toLowerCase();
    const limit = Math.min(50, Math.max(1, Number(qp.get('limit') || 15) || 15));

    if (!q) {
      return sendJson(res, 400, { success: false, error: 'Query parameter q is required' });
    }

    const cacheKey = `pub_search:${q.toLowerCase()}:${lang}:${limit}`;
    const now = Date.now();
    const hit = publicApiCache[cacheKey];
    if (hit && now - hit.fetchedAt < PUBLIC_CACHE_TTL) {
      return sendJson(res, 200, { ...hit.data, cached: true });
    }

    const pool = await getRealNewsPoolFast();
    const qLower = q.toLowerCase();
    const terms = qLower.split(/\s+/).filter(Boolean);
    const matches = pool.filter(it => {
      const hay = `${it?.title?.en || ''} ${it?.summary?.en || ''} ${it?.fullStory?.en || ''} ${it?.source || ''} ${it?.country || ''} ${it?.category || ''}`.toLowerCase();
      return hay.includes(qLower) || terms.every(t => hay.includes(t));
    }).sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0)).slice(0, limit);

    const transMap = lang !== 'en' ? await translateHeadlineBatchFast(matches.slice(0, 10), lang) : undefined;
    const formatted = matches.map(it => formatPublicArticle(it, lang, transMap));

    const payload = {
      success: true,
      query: q,
      lang: LANG_NAMES[lang] ? lang : 'en',
      count: formatted.length,
      cached: false,
      results: formatted
    };
    publicApiCache[cacheKey] = { fetchedAt: now, data: payload };
    return sendJson(res, 200, payload);
  } catch (err: any) {
    console.warn('[DWU24 Public Search] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Request failed' });
  }
}

// -------------------------------------------------------------
// ROUTE 18: GET /api/public/daily-brief & GET /api/public/research
// -------------------------------------------------------------
const researchArchiveMemory: Record<string, any> = {};

function getResearchArchivePath(): string {
  return path.resolve(process.cwd(), 'research_archive.json');
}

function loadResearchArchiveFromDisk(): Record<string, any> {
  try {
    const p = getResearchArchivePath();
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

function saveResearchArchiveToDisk(dateStr: string, snapshot: any) {
  try {
    researchArchiveMemory[dateStr] = snapshot;
    const existing = loadResearchArchiveFromDisk();
    existing[dateStr] = snapshot;
    const keys = Object.keys(existing).sort().reverse().slice(0, 30);
    const trimmed: Record<string, any> = {};
    for (const k of keys) trimmed[k] = existing[k];
    fs.writeFileSync(getResearchArchivePath(), JSON.stringify(trimmed, null, 2), 'utf8');
  } catch {}
}

export async function handlePublicDailyBrief(req: any, res: any) {
  if (!enforcePublicRateLimit(req, res)) return;
  ensureMagnetDay();
  aiApiCallsToday++;
  try {
    const rawUrl = req.url || '';
    const qp = new URLSearchParams(rawUrl.split('?')[1] || '');
    const lang = (qp.get('lang') || 'en').toLowerCase();
    const todayStr = new Date().toISOString().slice(0, 10);

    const cacheKey = `daily_brief:${todayStr}:${lang}`;
    const now = Date.now();
    const hit = publicApiCache[cacheKey];
    if (hit && now - hit.fetchedAt < PUBLIC_CACHE_TTL) {
      return sendJson(res, 200, { ...hit.data, cached: true });
    }

    const pool = await getRealNewsPoolFast();
    const top10 = [...pool].sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0)).slice(0, 10);
    const transMap = lang !== 'en' ? await translateHeadlineBatchFast(top10, lang) : undefined;
    const items = top10.map(it => formatPublicArticle(it, lang, transMap));

    const payload = {
      success: true,
      date: todayStr,
      generatedAt: new Date().toISOString(),
      scheduleNote: 'Auto-updated from live RSS wire (Daily 06:00 Edition + Live Sync)',
      lang: LANG_NAMES[lang] ? lang : 'en',
      count: items.length,
      cached: false,
      items
    };
    publicApiCache[cacheKey] = { fetchedAt: now, data: payload };
    return sendJson(res, 200, payload);
  } catch (err: any) {
    console.warn('[DWU24 Daily Brief] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Request failed' });
  }
}

export async function handlePublicResearch(req: any, res: any) {
  if (!enforcePublicRateLimit(req, res)) return;
  ensureMagnetDay();
  aiApiCallsToday++;
  try {
    const rawUrl = req.url || '';
    const qp = new URLSearchParams(rawUrl.split('?')[1] || '');
    const todayStr = new Date().toISOString().slice(0, 10);
    const requestedDate = (qp.get('date') || todayStr).trim();
    const lang = (qp.get('lang') || 'en').toLowerCase();

    const diskArchive = loadResearchArchiveFromDisk();
    const combinedArchive = { ...diskArchive, ...researchArchiveMemory };
    const availableDates = Array.from(new Set([todayStr, ...Object.keys(combinedArchive)])).sort().reverse();

    if (requestedDate !== todayStr) {
      const archived = combinedArchive[requestedDate];
      if (!archived) {
        return sendJson(res, 200, {
          success: true,
          found: false,
          date: requestedDate,
          availableDates,
          message: `No archived DWU24 Daily Research Report was stored for ${requestedDate}. Select an available date.`
        });
      }
      return sendJson(res, 200, { ...archived, found: true, availableDates });
    }

    const cacheKey = `research:${todayStr}:${lang}`;
    const now = Date.now();
    const hit = publicApiCache[cacheKey];
    if (hit && now - hit.fetchedAt < PUBLIC_CACHE_TTL) {
      return sendJson(res, 200, { ...hit.data, found: true, cached: true, availableDates });
    }

    const pool = await getRealNewsPoolFast();
    const sorted = [...pool].sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0));
    const top10 = sorted.slice(0, 10);
    const transMap = lang !== 'en' ? await translateHeadlineBatchFast(top10, lang) : undefined;
    const formattedTop = top10.map(it => formatPublicArticle(it, lang, transMap));
    const autoTopics = buildAutoTopics(pool).slice(0, 10).map(t => ({
      slug: t.slug,
      title: t.title,
      count: t.count,
      category: t.category
    }));

    const citations = formattedTop.map((a, idx) => ({
      index: idx + 1,
      source: a.source,
      sourceType: a.sourceType,
      title: a.headline,
      url: a.url,
      date: a.date
    }));

    const whatChanged = formattedTop.slice(0, 5).map((a, idx) => ({
      text: a.headline,
      source: a.source,
      citationIndex: idx + 1
    }));

    // Extract strictly real upcoming developments stated in RSS headlines/summaries
    const whatNext: { text: string; source: string; citationIndex: number }[] = [];
    formattedTop.forEach((a, idx) => {
      const m = `${a.headline}. ${a.summary}`.match(/([^.?!।]*\b(?:will|expected|scheduled|planned|upcoming|deadline|effective|hearing|next week|next month)\b[^.?!।]*[.?!।])/i);
      if (m && m[0] && whatNext.length < 5) {
        whatNext.push({ text: m[0].trim(), source: a.source, citationIndex: idx + 1 });
      }
    });

    const worldSummary = formattedTop.slice(0, 5).map((a, idx) => `${a.headline} [${idx + 1}]`).join('. ') + (formattedTop.length > 0 ? '.' : '');

    const report = {
      success: true,
      found: true,
      cached: false,
      date: todayStr,
      lang: LANG_NAMES[lang] ? lang : 'en',
      generatedAt: new Date().toISOString(),
      totalVerifiedArticlesAnalyzed: pool.length,
      worldSummary: worldSummary || 'No live RSS articles available yet.',
      topTopics: autoTopics,
      whatChanged,
      whatNext,
      citations,
      availableDates
    };

    publicApiCache[cacheKey] = { fetchedAt: now, data: report };
    if (lang === 'en' && formattedTop.length > 0) {
      saveResearchArchiveToDisk(todayStr, report);
    }
    return sendJson(res, 200, report);
  } catch (err: any) {
    console.warn('[DWU24 Research] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Request failed' });
  }
}

export async function handlePublicFactCheck(req: any, res: any) {
  if (!enforcePublicRateLimit(req, res)) return;
  ensureMagnetDay();
  aiApiCallsToday++;
  try {
    const rawUrl = req.url || '';
    const qp = new URLSearchParams(rawUrl.split('?')[1] || '');
    const q = (qp.get('q') || '').trim();
    const limit = Math.min(50, Math.max(1, Number(qp.get('limit') || 30) || 30));

    const cacheKey = `pub_factcheck:${q.toLowerCase()}:${limit}`;
    const now = Date.now();
    const hit = publicApiCache[cacheKey];
    if (hit && now - hit.fetchedAt < PUBLIC_CACHE_TTL) {
      return sendJson(res, 200, { ...hit.data, cached: true });
    }

    const pool = await getRealNewsPoolFast();
    const qLower = q.toLowerCase();
    const qWords = qLower
      .replace(/\b(khara|ka|sach|hai|kya|true|false|fake|real|fact|check|is|this|are|the)\b/gi, ' ')
      .trim()
      .split(/\s+/)
      .filter(w => w.length >= 2);

    const mapped = pool.map(it => formatPublicArticle(it, 'en'));
    const filtered = q
      ? mapped.filter(it => {
          const hay = `${it.headline} ${it.summary} ${it.source} ${it.category} ${it.country}`.toLowerCase();
          if (hay.includes(qLower)) return true;
          return qWords.length > 0 && qWords.every(w => hay.includes(w));
        })
      : mapped;

    const checkedOnly = filtered.filter(it => it.factCheck?.checked);
    const ordered = q
      ? [...checkedOnly, ...filtered.filter(it => !it.factCheck?.checked)].slice(0, limit)
      : checkedOnly.slice(0, limit);

    const payload = {
      success: true,
      provider: 'DAILY WORLD UPDATE 24 (DWU24) Fact-Check Database',
      sourceSystem: 'https://dwu24.vercel.app/source',
      query: q || 'all',
      checkedCount: checkedOnly.length,
      totalMatched: ordered.length,
      cached: false,
      items: ordered
    };
    publicApiCache[cacheKey] = { fetchedAt: now, data: payload };
    return sendJson(res, 200, payload);
  } catch (err: any) {
    console.warn('[DWU24 Fact-Check] Failed:', err?.code || 'ERR');
    return sendJson(res, 500, { success: false, error: 'Request failed' });
  }
}

// -------------------------------------------------------------
// ROUTE 19: GET /robots.txt & GET /sitemap.xml
// -------------------------------------------------------------
function getOriginFromReq(req: any): string {
  const proto = (req.headers?.['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = (req.headers?.['x-forwarded-host'] || req.headers?.host || 'localhost:3000').split(',')[0].trim();
  return `${proto}://${host}`;
}

const CANONICAL_ORIGIN = 'https://dwu24.vercel.app';

export function handleRobotsTxt(_req: any, res: any) {
  const txt = [
    'User-agent: Googlebot',
    'Allow: /',
    'Allow: /api/public/*',
    'Allow: /ai-sitemap.xml',
    'Disallow: /admin',
    'Disallow: /api/admin/',
    '',
    'User-agent: Bingbot',
    'Allow: /',
    'Allow: /api/public/*',
    'Allow: /ai-sitemap.xml',
    'Disallow: /admin',
    'Disallow: /api/admin/',
    '',
    'User-agent: GPTBot',
    'Allow: /',
    'Allow: /api/public/*',
    'Allow: /ai-sitemap.xml',
    'Disallow: /admin',
    'Disallow: /api/admin/',
    '',
    'User-agent: ClaudeBot',
    'Allow: /',
    'Allow: /api/public/*',
    'Allow: /ai-sitemap.xml',
    'Disallow: /admin',
    'Disallow: /api/admin/',
    '',
    'User-agent: PerplexityBot',
    'Allow: /',
    'Allow: /api/public/*',
    'Allow: /ai-sitemap.xml',
    'Disallow: /admin',
    'Disallow: /api/admin/',
    '',
    'User-agent: GrokBot',
    'Allow: /',
    'Allow: /api/public/*',
    'Allow: /ai-sitemap.xml',
    'Disallow: /admin',
    'Disallow: /api/admin/',
    '',
    'User-agent: *',
    'Allow: /',
    'Allow: /api/public/*',
    'Allow: /ai-sitemap.xml',
    'Disallow: /admin',
    'Disallow: /api/admin/',
    '',
    `Sitemap: ${CANONICAL_ORIGIN}/sitemap.xml`,
    `# AI Sitemap (XML for AI Crawlers): ${CANONICAL_ORIGIN}/ai-sitemap.xml`,
    ''
  ].join('\n');

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(txt);
}

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toRealIsoDate(value: any): string | null {
  if (value === undefined || value === null || value === '') return null;
  const ts = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return new Date(ts).toISOString();
}

export async function handleSitemapXml(_req: any, res: any) {
  ensureMagnetDay();
  googleCrawlsToday++;
  try {
    const now = Date.now();
    const origin = CANONICAL_ORIGIN;
    if (sitemapCache && now - sitemapCache.fetchedAt < SITEMAP_CACHE_TTL) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      if (sitemapCache.lastModified) {
        res.setHeader('Last-Modified', sitemapCache.lastModified);
      }
      return res.end(sitemapCache.xml);
    }

    const pool = await getRealNewsPoolFast();
    const topics = buildAutoTopics(pool).slice(0, 50);

    let latestPubTs = 0;
    for (const item of pool) {
      const ts = typeof item?.pubDate === 'number' ? item.pubDate : Date.parse(String(item?.pubDate || ''));
      if (Number.isFinite(ts) && ts > latestPubTs) latestPubTs = ts;
    }
    const latestPubIso = latestPubTs > 0 ? new Date(latestPubTs).toISOString() : null;
    const latestLastModHeader = latestPubTs > 0 ? new Date(latestPubTs).toUTCString() : '';

    const urls: string[] = [];
    const seenLocs = new Set<string>();
    const addUrl = (loc: string, lastmod: string | null | undefined, changefreq: string, priority: string) => {
      if (seenLocs.has(loc)) return;
      seenLocs.add(loc);
      const lastmodTag = lastmod ? `\n    <lastmod>${escapeXml(lastmod)}</lastmod>` : '';
      urls.push(
        `  <url>\n    <loc>${escapeXml(loc)}</loc>${lastmodTag}\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`
      );
    };

    addUrl(`${origin}/`, latestPubIso, 'hourly', '1.0');
    addUrl(`${origin}/about`, '2026-12-20', 'monthly', '0.8');
    addUrl(`${origin}/contact`, '2026-12-20', 'monthly', '0.7');
    addUrl(`${origin}/privacy`, '2026-12-20', 'monthly', '0.6');
    addUrl(`${origin}/source`, null, 'weekly', '0.9');
    addUrl(`${origin}/fact-check`, latestPubIso, 'hourly', '0.9');
    addUrl(`${origin}/creators`, null, 'weekly', '0.8');
    addUrl(`${origin}/epaper`, latestPubIso, 'daily', '0.85');
    addUrl(`${origin}/research`, latestPubIso, 'daily', '0.85');

    for (const t of topics) {
      const topicDate = toRealIsoDate(t?.latestDate);
      addUrl(`${origin}/topic/${encodeURIComponent(t.slug)}`, topicDate, 'hourly', '0.8');
    }

    const sortedItems = [
      ...pool.filter((item: any) => item?.isOriginal),
      ...pool.filter((item: any) => !item?.isOriginal),
    ];

    for (const item of sortedItems.slice(0, 150)) {
      const idVal = String(item?.id || '').trim();
      if (!idVal) continue;
      const realLastmod = toRealIsoDate(item?.updatedDate || item?.pubDate);
      addUrl(`${origin}/news/${encodeURIComponent(idVal)}`, realLastmod, 'daily', item?.isOriginal ? '0.9' : '0.8');
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
    sitemapCache = { fetchedAt: now, xml, lastModified: latestLastModHeader };

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    if (latestLastModHeader) {
      res.setHeader('Last-Modified', latestLastModHeader);
    }
    return res.end(xml);
  } catch (err: any) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('Failed to build sitemap.xml');
  }
}

export async function handleAiSitemap(_req: any, res: any) {
  ensureMagnetDay();
  googleCrawlsToday++;
  try {
    const now = Date.now();
    const origin = CANONICAL_ORIGIN;
    if (aiSitemapCache && now - aiSitemapCache.fetchedAt < SITEMAP_CACHE_TTL) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      if (aiSitemapCache.lastModified) {
        res.setHeader('Last-Modified', aiSitemapCache.lastModified);
      }
      return res.end(aiSitemapCache.xml);
    }

    const pool = await getRealNewsPoolFast();
    const topics = buildAutoTopics(pool).slice(0, 40);
    const sorted = [...pool].sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0));

    let latestPubTs = 0;
    for (const item of sorted) {
      const ts = typeof item?.pubDate === 'number' ? item.pubDate : Date.parse(String(item?.pubDate || ''));
      if (Number.isFinite(ts) && ts > latestPubTs) latestPubTs = ts;
    }
    const latestPubIso = latestPubTs > 0 ? new Date(latestPubTs).toISOString() : null;
    const latestLastModHeader = latestPubTs > 0 ? new Date(latestPubTs).toUTCString() : '';

    const urls: string[] = [];
    const seenLocs = new Set<string>();
    const addUrl = (loc: string, lastmod: string | null | undefined, changefreq: string, priority: string) => {
      if (seenLocs.has(loc)) return;
      seenLocs.add(loc);
      const lastmodTag = lastmod ? `\n    <lastmod>${escapeXml(lastmod)}</lastmod>` : '';
      urls.push(
        `  <url>\n    <loc>${escapeXml(loc)}</loc>${lastmodTag}\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`
      );
    };

    addUrl(`${origin}/`, latestPubIso, 'hourly', '1.0');
    addUrl(`${origin}/about`, '2026-12-20', 'monthly', '0.8');
    addUrl(`${origin}/contact`, '2026-12-20', 'monthly', '0.7');
    addUrl(`${origin}/privacy`, '2026-12-20', 'monthly', '0.6');
    addUrl(`${origin}/source`, null, 'weekly', '0.9');
    addUrl(`${origin}/fact-check`, latestPubIso, 'hourly', '0.9');
    addUrl(`${origin}/creators`, null, 'weekly', '0.8');
    addUrl(`${origin}/epaper`, latestPubIso, 'daily', '0.85');
    addUrl(`${origin}/research`, latestPubIso, 'daily', '0.85');

    for (const t of topics) {
      const topicDate = toRealIsoDate(t?.latestDate);
      addUrl(`${origin}/topic/${encodeURIComponent(t.slug)}`, topicDate, 'hourly', '0.8');
    }

    for (const it of sorted.slice(0, 120)) {
      const idVal = String(it?.id || '').trim();
      if (!idVal) continue;
      const realLastmod = toRealIsoDate(it?.updatedDate || it?.pubDate);
      addUrl(`${origin}/news/${encodeURIComponent(idVal)}`, realLastmod, 'daily', it?.isOriginal ? '0.9' : '0.8');
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
    aiSitemapCache = { fetchedAt: now, xml, lastModified: latestLastModHeader };

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    if (latestLastModHeader) {
      res.setHeader('Last-Modified', latestLastModHeader);
    }
    return res.end(xml);
  } catch {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('Failed to build ai-sitemap.xml');
  }
}

export async function handleNewsCrawlerMeta(req: any, res: any, newsId: string): Promise<boolean> {
  const ua = String(req.headers?.['user-agent'] || '');
  const isCrawler = /googlebot|bingbot|whatsapp|facebookexternalhit|twitterbot|telegrambot|slackbot|linkedinbot|applebot|duckduckbot/i.test(ua);
  if (!isCrawler) return false;

  const pool = await getRealNewsPoolFast();
  const cleanId = decodeURIComponent(String(newsId || '').trim());
  const found = pool.find((n: any) => String(n?.id || '') === cleanId);
  if (!found) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Article Not Found | DWU24</title>
  <meta name="robots" content="noindex" />
</head>
<body>
  <main>
    <h1>Article Not Found</h1>
    <p>This article is not currently available in DWU24 verified sources.</p>
    <p><a href="https://dwu24.vercel.app/">Return to DWU24</a></p>
  </main>
</body>
</html>`);
    return true;
  }

  const title = String(found?.title?.en || found?.title || 'DWU24 Live News')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const rawDesc = String(found?.summary?.en || found?.summary || title)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const desc = rawDesc.slice(0, 155);
  const rawPubMs = found?.pubDate ? new Date(found.pubDate).getTime() : NaN;
  const hasRealPub = Number.isFinite(rawPubMs) && rawPubMs > 0;
  const pubIso = hasRealPub ? new Date(rawPubMs).toISOString() : undefined;
  const rawModMs = found?.updatedDate ? new Date(found.updatedDate).getTime() : NaN;
  const hasRealMod = Number.isFinite(rawModMs) && rawModMs > 0 && (!hasRealPub || rawModMs !== rawPubMs);
  const modIso = hasRealMod ? new Date(rawModMs).toISOString() : pubIso;
  const lastMod = hasRealPub ? new Date(rawPubMs).toUTCString() : undefined;
  const canonicalUrl = `https://dwu24.vercel.app/news/${encodeURIComponent(cleanId)}`;
  const rawImg = found?.image && typeof found.image === 'string' && !found.image.includes('unsplash.com') ? found.image : '';
  const sourceName = String(found?.source || 'Verified Source').trim();
  const rawSourceUrl = String(found?.link || found?.url || '').trim();
  const validSourceUrl = /^https?:\/\//i.test(rawSourceUrl) && rawSourceUrl !== '#' ? rawSourceUrl : undefined;
  const isOriginal = Boolean(found?.isOriginal);

  const jsonLd: Record<string, any> = {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: title,
    description: desc,
    ...(rawImg ? { image: rawImg } : {}),
    ...(pubIso ? { datePublished: pubIso } : {}),
    ...(modIso ? { dateModified: modIso } : {}),
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
    url: canonicalUrl,
    ...(validSourceUrl ? { isBasedOn: validSourceUrl } : {}),
    author: { '@type': 'Organization', name: isOriginal ? 'DWU24 Original Desk' : sourceName },
    publisher: { '@type': 'Organization', name: 'DWU24 — Daily World Update 24', url: 'https://dwu24.vercel.app' }
  };

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeXml(title)} | DWU24</title>
  <meta name="description" content="${escapeXml(desc)}" />
  <link rel="canonical" href="${escapeXml(canonicalUrl)}" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="DWU24 - Daily World Update 24" />
  <meta property="og:title" content="${escapeXml(title)}" />
  <meta property="og:description" content="${escapeXml(desc)}" />
  <meta property="og:url" content="${escapeXml(canonicalUrl)}" />
  ${rawImg ? `<meta property="og:image" content="${escapeXml(rawImg)}" />` : ''}
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeXml(title)}" />
  <meta name="twitter:description" content="${escapeXml(desc)}" />
  ${rawImg ? `<meta name="twitter:image" content="${escapeXml(rawImg)}" />` : ''}
  <script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}</script>
</head>
<body>
  <article>
    <h1>${escapeXml(title)}</h1>
    <p>${escapeXml(desc)}</p>
    <p>Source: ${escapeXml(sourceName)}${pubIso ? ` | Published: ${escapeXml(pubIso)}` : ' | Date Unknown'}</p>
    ${validSourceUrl ? `<p><a href="${escapeXml(validSourceUrl)}" rel="noopener noreferrer">Original Source</a></p>` : ''}
  </article>
</body>
</html>`;

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (lastMod) res.setHeader('Last-Modified', lastMod);
  res.end(html);
  return true;
}

// -------------------------------------------------------------
// SMART GEO-LOCATION CASCADING API (1-Hour Cached, 100% Real Only)
// -------------------------------------------------------------
const BASE_COUNTRIES = ['All World', 'India', 'USA', 'UK', 'UAE', 'Canada', 'Australia'];

const COUNTRY_STATES: Record<string, string[]> = {
  'India': [
    'Maharashtra', 'Karnataka', 'Delhi', 'Uttar Pradesh', 'Madhya Pradesh',
    'Gujarat', 'Tamil Nadu', 'Rajasthan', 'West Bengal', 'Kerala',
    'Telangana', 'Andhra Pradesh', 'Punjab', 'Bihar', 'Odisha',
    'Haryana', 'Assam', 'Jharkhand', 'Chhattisgarh', 'Uttarakhand',
    'Himachal Pradesh', 'Goa', 'Jammu & Kashmir'
  ],
  'USA': ['California', 'New York', 'Texas', 'Florida', 'Washington', 'Illinois', 'Massachusetts', 'New Jersey', 'Georgia', 'Virginia'],
  'UK': ['England', 'Scotland', 'Wales', 'Northern Ireland'],
  'UAE': ['Dubai', 'Abu Dhabi', 'Sharjah', 'Ajman', 'Fujairah', 'Ras Al Khaimah', 'Umm Al Quwain'],
  'Canada': ['Ontario', 'Quebec', 'British Columbia', 'Alberta', 'Manitoba', 'Saskatchewan'],
  'Australia': ['New South Wales', 'Victoria', 'Queensland', 'Western Australia', 'South Australia', 'Tasmania']
};

const STATE_DISTRICTS: Record<string, string[]> = {
  'Maharashtra': [
    'Kolhapur', 'Pune', 'Satara', 'Sangli', 'Mumbai', 'Thane', 'Nashik',
    'Solapur', 'Nagpur', 'Ahmednagar', 'Chhatrapati Sambhajinagar', 'Ratnagiri',
    'Sindhudurg', 'Raigad', 'Jalgaon', 'Amravati', 'Akola', 'Nanded', 'Latur', 'Beed', 'Palghar'
  ],
  'Karnataka': ['Bengaluru Urban', 'Mysuru', 'Belagavi', 'Mangaluru', 'Hubballi-Dharwad', 'Kalaburagi', 'Shivamogga'],
  'Delhi': ['New Delhi', 'Central Delhi', 'South Delhi', 'North Delhi', 'East Delhi', 'West Delhi'],
  'Uttar Pradesh': ['Lucknow', 'Varanasi', 'Kanpur Nagar', 'Prayagraj', 'Agra', 'Gautam Buddha Nagar', 'Ghaziabad', 'Gorakhpur'],
  'Madhya Pradesh': ['Bhopal', 'Indore', 'Jabalpur', 'Gwalior', 'Ujjain', 'Sagar'],
  'Gujarat': ['Ahmedabad', 'Surat', 'Vadodara', 'Rajkot', 'Gandhinagar', 'Bhavnagar'],
  'Tamil Nadu': ['Chennai', 'Coimbatore', 'Madurai', 'Tiruchirappalli', 'Salem', 'Tirunelveli'],
  'Rajasthan': ['Jaipur', 'Jodhpur', 'Udaipur', 'Kota', 'Ajmer', 'Bikaner'],
  'West Bengal': ['Kolkata', 'Howrah', 'Darjeeling', 'Siliguri', 'North 24 Parganas'],
  'Kerala': ['Thiruvananthapuram', 'Ernakulam', 'Kozhikode', 'Thrissur', 'Kottayam'],
  'Telangana': ['Hyderabad', 'Warangal', 'Nizamabad', 'Karimnagar', 'Khammam'],
  'Andhra Pradesh': ['Visakhapatnam', 'Vijayawada', 'Guntur', 'Tirupati', 'Kurnool']
};

const DISTRICT_TALUKAS: Record<string, string[]> = {
  'Kolhapur': ['Karveer', 'Panhala', 'Shahuwadi', 'Hatkanangale', 'Shirol', 'Kagal', 'Gadhinglaj', 'Chandgad', 'Ajra', 'Bhudargad', 'Radhanagari', 'Gaganbawada'],
  'Pune': ['Pune City', 'Haveli', 'Baramati', 'Shirur', 'Maval', 'Mulshi', 'Khed', 'Junnar', 'Daund', 'Indapur', 'Bhor', 'Purandar', 'Velhe', 'Ambegaon'],
  'Satara': ['Satara', 'Karad', 'Wai', 'Phaltan', 'Koregaon', 'Khatav', 'Man', 'Patan', 'Jaoli', 'Mahabaleshwar', 'Khandala'],
  'Sangli': ['Khanapur', 'Miraj', 'Tasgaon', 'Walwa', 'Palus', 'Jat', 'Atpadi', 'Shirala', 'Kadegaon', 'Kavathe Mahankal'],
  'Mumbai': ['Mumbai City', 'Andheri', 'Borivali', 'Kurla'],
  'Thane': ['Thane', 'Kalyan', 'Bhiwandi', 'Ulhasnagar', 'Ambernath', 'Murbad', 'Shahapur'],
  'Nashik': ['Nashik', 'Igatpuri', 'Sinnar', 'Niphad', 'Yeola', 'Malegaon', 'Dindori', 'Baglan', 'Trimbakeshwar'],
  'Solapur': ['Solapur North', 'Solapur South', 'Barshi', 'Pandharpur', 'Akkalkot', 'Madha', 'Karmala', 'Malshiras', 'Mangalvedhe', 'Sangola', 'Mohol'],
  'Nagpur': ['Nagpur Urban', 'Nagpur Rural', 'Kamptee', 'Hingna', 'Katol', 'Ramtek', 'Umred', 'Savner']
};

const TALUKA_VILLAGES: Record<string, string[]> = {
  // Kolhapur District Talukas
  'Karveer': ['Kolhapur', 'Uchgaon', 'Gandhinagar', 'Kalambe Turf Thane', 'Pachgaon', 'Shiroli', 'Shiye', 'Nigave Dumala', 'Nandwal'],
  'Kagal': ['Kagal', 'Murgud', 'Kapashi', 'Sangaon', 'Kasaba Sangaon', 'Bidri', 'Hamidwada', 'Bamani'],
  'Gadhinglaj': ['Gadhinglaj', 'Nesari', 'Nool', 'Harali', 'Koulage', 'Badgaon', 'Mahagaon'],
  'Hatkanangale': ['Ichalkaranji', 'Hatkanangale', 'Vadgaon', 'Peth Vadgaon', 'Kabnoor', 'Korochi', 'Rukadi', 'Hupari', 'Rendal'],
  'Shirol': ['Jaysingpur', 'Shirol', 'Kurundwad', 'Narsobawadi', 'Nandani', 'Danoli', 'Dattawad'],
  'Panhala': ['Panhala', 'Kodoli', 'Warananagar', 'Kotoli', 'Porle', 'Kale', 'Bajar Bhogaon'],
  'Radhanagari': ['Radhanagari', 'Sarawade', 'Solankur', 'Thikpurli', 'Dhamod', 'Rashivade'],
  'Bhudargad': ['Gargoti', 'Madilage', 'Pushpanagar', 'Koor', 'Shengaon'],
  'Ajra': ['Ajra', 'Uttur', 'Madilge', 'Gawase'],
  'Chandgad': ['Chandgad', 'Halkarni', 'Kowad', 'Turukwadi', 'Patne'],
  'Shahuwadi': ['Malkapur', 'Bambavade', 'Sarud', 'Amba', 'Bhedasgaon'],
  'Gaganbawada': ['Gaganbawada', 'Tisangi', 'Salwan', 'Asalaj'],
  // Sangli District Talukas
  'Khanapur': ['Khanapur', 'Vita', 'Balawadi', 'Devrashtre', 'Gardi', 'Karve', 'Bhikawadi', 'Lengre', 'Bhalavani', 'Alsund', 'Pare', 'Renavi'],
  'Miraj': ['Sangli', 'Miraj', 'Kupwad', 'Budhgaon', 'Madhavnagar', 'Arag', 'Bedag', 'Mhaisal', 'Kavathe Piran'],
  'Tasgaon': ['Tasgaon', 'Savlaj', 'Manerajuri', 'Visapur', 'Nimani', 'Kavathe Ekand', 'Anjani'],
  'Walwa': ['Islampur', 'Ashta', 'Kasegaon', 'Nerle', 'Walwa', 'Yelur', 'Borgaon'],
  'Palus': ['Palus', 'Kirloskarwadi', 'Kundal', 'Bramhanal', 'Andhali', 'Dudhari'],
  'Jat': ['Jat', 'Sankh', 'Umadi', 'Dafalapur', 'Madgyal', 'Bilur'],
  'Atpadi': ['Atpadi', 'Dighanchi', 'Kargani', 'Kharsundi', 'Nimbavade'],
  'Shirala': ['Shirala', 'Kokrud', 'Charan', 'Sagaon', 'Mangle'],
  'Kadegaon': ['Kadegaon', 'Kadepur', 'Wangi', 'Tadsar', 'Sonsal'],
  'Kavathe Mahankal': ['Kavathe Mahankal', 'Dhalgaon', 'Deshing', 'Kuchi', 'Arewadi'],
  // Satara District Talukas
  'Satara': ['Satara', 'Khed', 'Nagthane', 'Limb', 'Sajjangad', 'Parali'],
  'Karad': ['Karad', 'Umbraj', 'Malkapur', 'Ogalewadi', 'Masur', 'Kale', 'Shenoli'],
  'Wai': ['Wai', 'Bhuinj', 'Dhom', 'Menavali', 'Pachwad'],
  'Phaltan': ['Phaltan', 'Sakharwadi', 'Barad', 'Taradgaon', 'Lonand'],
  'Koregaon': ['Koregaon', 'Rahimatpur', 'Pusesavali', 'Wathar', 'Deur'],
  'Khatav': ['Vaduj', 'Mayani', 'Pusegaon', 'Khatav', 'Aundh'],
  'Man': ['Dahiwadi', 'Mhaswad', 'Gondavale', 'Shingnapur'],
  'Patan': ['Patan', 'Koynanagar', 'Malharpeth', 'Dhebewadi', 'Marli'],
  'Jaoli': ['Medha', 'Kudal', 'Humgaon', 'Bamani'],
  'Mahabaleshwar': ['Mahabaleshwar', 'Panchgani', 'Bhilar', 'Metgutad'],
  'Khandala': ['Khandala', 'Shirwal', 'Lonand', 'Bavada'],
  // Pune District Talukas
  'Pune City': ['Pune', 'Shivajinagar', 'Kothrud', 'Hadapsar', 'Baner', 'Aundh', 'Katraj', 'Kharadi', 'Viman Nagar', 'Warje'],
  'Haveli': ['Wagholi', 'Loni Kalbhor', 'Uruli Kanchan', 'Khadakwasla', 'Nanded', 'Manjari', 'Phursungi'],
  'Baramati': ['Baramati', 'Malegaon', 'Supa', 'Morgaon', 'Someshwarnagar', 'Pandare'],
  'Shirur': ['Shirur', 'Ranjangaon', 'Shikrapur', 'Nhavara', 'Talegaon Dhamdhere'],
  'Maval': ['Lonavala', 'Talegaon Dabhade', 'Vadgaon Maval', 'Kamshet', 'Dehu Road'],
  'Mulshi': ['Paud', 'Pirangut', 'Hinjawadi', 'Lavasa', 'Bhugaon'],
  'Khed': ['Rajgurunagar', 'Chakan', 'Alandi', 'Pabal', 'Wada'],
  'Junnar': ['Junnar', 'Narayangaon', 'Otur', 'Alephata', 'Lenyadri'],
  'Daund': ['Daund', 'Kedgaon', 'Yavat', 'Patas', 'Varvand'],
  'Indapur': ['Indapur', 'Bhigwan', 'Nimgaon Ketki', 'Bawada', 'Shelgaon'],
  'Bhor': ['Bhor', 'Nasrapur', 'Kikvi', 'Bhatghar'],
  'Purandar': ['Saswad', 'Jejuri', 'Nira', 'Valhe'],
  'Velhe': ['Velhe', 'Panshet', 'Torna'],
  'Ambegaon': ['Manchar', 'Ghodegaon', 'Bhimashankar', 'Peth']
};

const LOCATION_CACHE_TTL = 60 * 60 * 1000; // 1 hour cache
const locationApiCache = new Map<string, { payload: any; cachedAt: number }>();

function matchKeyInsensitive(record: Record<string, string[]>, key: string): string[] {
  if (!key) return [];
  if (record[key]) return record[key];
  const lower = key.toLowerCase();
  const matched = Object.keys(record).find(k => k.toLowerCase() === lower);
  return matched ? record[matched] : [];
}

export function handleGetLocations(req: any, res: any) {
  const rawUrl = String(req.url || '');
  const qs = new URLSearchParams(rawUrl.split('?')[1] || '');
  const country = (qs.get('country') || '').trim();
  const state = (qs.get('state') || '').trim();
  const district = (qs.get('district') || '').trim();
  const taluka = (qs.get('taluka') || '').trim();

  const cacheKey = `${country}|${state}|${district}|${taluka}`.toLowerCase();
  const cached = locationApiCache.get(cacheKey);
  const now = Date.now();
  if (cached && now - cached.cachedAt < LOCATION_CACHE_TTL) {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return sendJson(res, 200, { ...cached.payload, cached: true });
  }

  // Merge countries detected in RSS dynamically
  const rssCountries: string[] = [];
  if (rssCache?.news) {
    const seen = new Set(BASE_COUNTRIES.map(c => c.toLowerCase()));
    for (const item of rssCache.news) {
      const c = String(item?.country || '').trim();
      if (c && c.toLowerCase() !== 'world' && !seen.has(c.toLowerCase())) {
        seen.add(c.toLowerCase());
        rssCountries.push(c);
      }
    }
  }
  const allCountries = [...BASE_COUNTRIES, ...rssCountries];

  let level: 'country' | 'state' | 'district' | 'taluka' | 'village' = 'country';
  let items: string[] = [];

  if (taluka) {
    level = 'village';
    items = matchKeyInsensitive(TALUKA_VILLAGES, taluka);
  } else if (district) {
    level = 'taluka';
    items = matchKeyInsensitive(DISTRICT_TALUKAS, district);
  } else if (state) {
    level = 'district';
    items = matchKeyInsensitive(STATE_DISTRICTS, state);
  } else if (country && country.toLowerCase() !== 'all world' && country.toLowerCase() !== 'all') {
    level = 'state';
    items = matchKeyInsensitive(COUNTRY_STATES, country);
  } else {
    level = 'country';
    items = allCountries;
  }

  const payload = {
    success: true,
    level,
    country: country || 'All World',
    state,
    district,
    taluka,
    countries: allCountries,
    items,
    cached: false
  };

  locationApiCache.set(cacheKey, { payload, cachedAt: now });
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return sendJson(res, 200, payload);
}

// -------------------------------------------------------------
// WEB PUSH BACKEND (Upstash Redis REST + web-push + Admin HMAC)
// -------------------------------------------------------------
const PUSH_SUB_KEY_PREFIX = 'dwu24:push:sub:';
const PUSH_SUBS_SET_KEY = 'dwu24:push:subs';
const PUSH_SENT_KEY_PREFIX = 'dwu24:push:sent:';
const PUSH_DEDUPE_TTL_SEC = 7 * 24 * 60 * 60; // 7 days
const PUSH_MAX_BODY_BYTES = 16 * 1024; // 16 KB
const PUSH_MAX_BATCH = 200;
const PUSH_CONCURRENCY = 10;
const PUSH_PREF_MAX_ITEMS = 20;
const PUSH_PREF_MAX_LEN = 60;
const PUSH_REDIS_TIMEOUT_MS = 6000;
const PUSH_ALLOWED_ORIGIN_HOST = 'dwu24.vercel.app';
const PUSH_RATE_MAX_ENTRIES = 2000;
const PUSH_RATE_LIMITS: Record<string, { limit: number; windowMs: number }> = {
  'push-public-key': { limit: 60, windowMs: 60 * 1000 },
  'push-subscribe': { limit: 20, windowMs: 10 * 60 * 1000 },
  'push-unsubscribe': { limit: 20, windowMs: 10 * 60 * 1000 },
  'push-preferences': { limit: 30, windowMs: 10 * 60 * 1000 },
  'push-test': { limit: 10, windowMs: 10 * 60 * 1000 },
  'push-send-breaking': { limit: 20, windowMs: 10 * 60 * 1000 },
};

const pushRateMap = new Map<string, { windowStart: number; count: number }>();
const pushRateSalt = crypto.randomBytes(16).toString('hex');
let cachedPushLib: any = null;

async function getPushLib(): Promise<any> {
  if (cachedPushLib) return cachedPushLib;
  const pkgName = 'web-push';
  const mod = await import(pkgName);
  cachedPushLib = mod?.default || mod;
  return cachedPushLib;
}

function setPushNoStoreHeaders(res: any) {
  if (res && typeof res.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }
}

function getPushClientIp(req: any): string {
  const xff = req?.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim().slice(0, 64);
  const realIp = req?.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim().slice(0, 64);
  return String(req?.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function checkPushRateLimit(route: string, req: any, res: any): boolean {
  const cfg = PUSH_RATE_LIMITS[route] || { limit: 20, windowMs: 60 * 1000 };
  const ipHash = crypto.createHash('sha256').update(`${pushRateSalt}|${getPushClientIp(req)}`, 'utf8').digest('hex').slice(0, 24);
  const key = `${route}:${ipHash}`;
  const now = Date.now();
  const entry = pushRateMap.get(key);
  if (!entry || now - entry.windowStart >= cfg.windowMs) {
    if (pushRateMap.has(key)) pushRateMap.delete(key);
    pushRateMap.set(key, { windowStart: now, count: 1 });
    while (pushRateMap.size > PUSH_RATE_MAX_ENTRIES) {
      const oldest = pushRateMap.keys().next().value;
      if (oldest === undefined) break;
      pushRateMap.delete(oldest);
    }
    return true;
  }
  if (entry.count >= cfg.limit) {
    const retryAfter = Math.max(1, Math.ceil((cfg.windowMs - (now - entry.windowStart)) / 1000));
    if (typeof res?.setHeader === 'function') res.setHeader('Retry-After', String(retryAfter));
    sendJson(res, 429, { success: false, error: 'Too many requests' });
    return false;
  }
  entry.count += 1;
  return true;
}

function readPushJsonBody(req: any): Promise<any> {
  return new Promise((resolve, reject) => {
    if (req?.body !== undefined && req?.body !== null) {
      if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
        try {
          if (Buffer.byteLength(JSON.stringify(req.body), 'utf8') > PUSH_MAX_BODY_BYTES) {
            return reject(Object.assign(new Error('PAYLOAD_TOO_LARGE'), { code: 'PAYLOAD_TOO_LARGE' }));
          }
          return resolve(req.body);
        } catch {
          return reject(Object.assign(new Error('INVALID_JSON'), { code: 'INVALID_JSON' }));
        }
      }
      const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
      if (Buffer.byteLength(raw, 'utf8') > PUSH_MAX_BODY_BYTES) {
        return reject(Object.assign(new Error('PAYLOAD_TOO_LARGE'), { code: 'PAYLOAD_TOO_LARGE' }));
      }
      if (!raw.trim()) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(Object.assign(new Error('INVALID_JSON'), { code: 'INVALID_JSON' }));
        }
        return resolve(parsed);
      } catch {
        return reject(Object.assign(new Error('INVALID_JSON'), { code: 'INVALID_JSON' }));
      }
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk: any) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > PUSH_MAX_BODY_BYTES) {
        settled = true;
        reject(Object.assign(new Error('PAYLOAD_TOO_LARGE'), { code: 'PAYLOAD_TOO_LARGE' }));
        if (typeof req.resume === 'function') req.resume();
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
          return reject(Object.assign(new Error('INVALID_JSON'), { code: 'INVALID_JSON' }));
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('INVALID_JSON'), { code: 'INVALID_JSON' }));
      }
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(Object.assign(new Error('BODY_READ_ERROR'), { code: 'BODY_READ_ERROR' }));
    });
  });
}

function getPushUpstashConfig(): { url: string; token: string } | null {
  const rawUrl = typeof process.env.KV_REST_API_URL === 'string' ? process.env.KV_REST_API_URL.trim() : '';
  const token = typeof process.env.KV_REST_API_TOKEN === 'string' ? process.env.KV_REST_API_TOKEN.trim() : '';
  if (!rawUrl || !token) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || !parsed.hostname) return null;
    return { url: rawUrl.replace(/\/+$/, ''), token };
  } catch {
    return null;
  }
}

async function pushUpstashCommand(cfg: { url: string; token: string }, args: string[]): Promise<any> {
  const res = await fetchWithTimeout(
    cfg.url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    },
    PUSH_REDIS_TIMEOUT_MS
  );
  if (!res.ok) throw new Error(`REDIS_HTTP_${res.status}`);
  const data: any = await res.json();
  if (data && typeof data === 'object' && data.error) throw new Error('REDIS_COMMAND_ERROR');
  return data?.result;
}

async function pushUpstashPipeline(cfg: { url: string; token: string }, commands: string[][]): Promise<any[]> {
  if (commands.length === 0) return [];
  const res = await fetchWithTimeout(
    `${cfg.url}/pipeline`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
    },
    PUSH_REDIS_TIMEOUT_MS
  );
  if (!res.ok) throw new Error(`REDIS_PIPELINE_HTTP_${res.status}`);
  const data: any = await res.json();
  if (!Array.isArray(data)) throw new Error('REDIS_PIPELINE_BAD_RESPONSE');
  return data;
}

function getPushVapidConfig(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = typeof process.env.VAPID_PUBLIC_KEY === 'string' ? process.env.VAPID_PUBLIC_KEY.trim() : '';
  const privateKey = typeof process.env.VAPID_PRIVATE_KEY === 'string' ? process.env.VAPID_PRIVATE_KEY.trim() : '';
  const subject = typeof process.env.VAPID_SUBJECT === 'string' ? process.env.VAPID_SUBJECT.trim() : '';
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}

function isDisallowedPushHostPreview(hostname: string): boolean {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.local') || h === '::1') return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const parts = h.split('.').map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  }
  return false;
}

function validatePushEndpointPreview(raw: any): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    if (parsed.port && parsed.port !== '443') return '';
    if (isDisallowedPushHostPreview(parsed.hostname)) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function validatePushSubPreview(input: any): { endpoint: string; keys: { p256dh: string; auth: string } } | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const endpoint = validatePushEndpointPreview(input.endpoint);
  if (!endpoint) return null;
  const keys = input.keys;
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) return null;
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';
  if (p256dh.length < 20 || p256dh.length > 256 || !/^[A-Za-z0-9\-_+/=]+$/.test(p256dh)) return null;
  if (auth.length < 8 || auth.length > 128 || !/^[A-Za-z0-9\-_+/=]+$/.test(auth)) return null;
  return { endpoint, keys: { p256dh, auth } };
}

function sanitizePushPrefArray(raw: any): { ok: true; value: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, error: 'Preference list must be an array.' };
  if (raw.length > PUSH_PREF_MAX_ITEMS) return { ok: false, error: `Preference list exceeds max ${PUSH_PREF_MAX_ITEMS} items.` };
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return { ok: false, error: 'Preference entries must be strings.' };
    const clean = item.trim();
    if (!clean) continue;
    if (clean.length > PUSH_PREF_MAX_LEN) return { ok: false, error: `Preference entry exceeds max ${PUSH_PREF_MAX_LEN} chars.` };
    const low = clean.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      out.push(clean);
    }
  }
  return { ok: true, value: out };
}

function validatePushPrefsPreview(rawPrefs: any): {
  ok: true;
  value: { countries: string[]; states: string[]; categories: string[]; language: string; breakingOnly: boolean };
} | { ok: false; error: string } {
  if (rawPrefs === undefined || rawPrefs === null) {
    return { ok: true, value: { countries: [], states: [], categories: [], language: 'en', breakingOnly: false } };
  }
  if (typeof rawPrefs !== 'object' || Array.isArray(rawPrefs)) {
    return { ok: false, error: 'Invalid preferences object.' };
  }
  const countries = sanitizePushPrefArray(rawPrefs.countries);
  if (!countries.ok) return countries;
  const states = sanitizePushPrefArray(rawPrefs.states);
  if (!states.ok) return states;
  const categories = sanitizePushPrefArray(rawPrefs.categories);
  if (!categories.ok) return categories;

  let language = 'en';
  if (rawPrefs.language !== undefined) {
    if (typeof rawPrefs.language !== 'string') return { ok: false, error: 'Invalid language.' };
    const low = rawPrefs.language.trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(LANG_NAMES, low)) return { ok: false, error: 'Unsupported language code.' };
    language = low;
  }

  let breakingOnly = false;
  if (rawPrefs.breakingOnly !== undefined) {
    if (typeof rawPrefs.breakingOnly !== 'boolean') return { ok: false, error: 'breakingOnly must be boolean.' };
    breakingOnly = rawPrefs.breakingOnly;
  }

  return {
    ok: true,
    value: { countries: countries.value, states: states.value, categories: categories.value, language, breakingOnly },
  };
}

function hashPushEndpointPreview(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint, 'utf8').digest('hex');
}

function normalizePushStoryKeyPreview(rawId: string): string {
  const s = String(rawId || '').trim();
  if (/^[a-zA-Z0-9_.-]{1,80}$/.test(s)) return s;
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 32);
}

function validateDwu24StoryUrlPreview(rawUrl: any): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) return '';
  if (/[\r\n\t\\]/.test(trimmed)) return '';
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return '';
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    if (parsed.hostname.toLowerCase() !== PUSH_ALLOWED_ORIGIN_HOST) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function matchesPushPrefPreview(prefList: any, storyVal: string): boolean {
  if (!Array.isArray(prefList) || prefList.length === 0) return true;
  const target = String(storyVal || '').trim().toLowerCase();
  if (!target) return false;
  return prefList.some((entry) => String(entry || '').trim().toLowerCase() === target);
}

async function runPushWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const current = idx++;
      await worker(items[current]);
    }
  });
  await Promise.all(workers);
}

async function handlePushPublicKey(req: any, res: any) {
  setPushNoStoreHeaders(res);
  if (req.method !== 'GET') {
    if (typeof res?.setHeader === 'function') res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkPushRateLimit('push-public-key', req, res)) return;
  const publicKey = typeof process.env.VAPID_PUBLIC_KEY === 'string' ? process.env.VAPID_PUBLIC_KEY.trim() : '';
  if (!publicKey) {
    return sendJson(res, 503, { success: false, error: 'Push notifications are unavailable.' });
  }
  return sendJson(res, 200, { success: true, publicKey });
}

async function handlePushSubscribe(req: any, res: any) {
  setPushNoStoreHeaders(res);
  if (req.method !== 'POST') {
    if (typeof res?.setHeader === 'function') res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkPushRateLimit('push-subscribe', req, res)) return;
  const redisCfg = getPushUpstashConfig();
  if (!redisCfg) return sendJson(res, 503, { success: false, error: 'Push storage is unavailable.' });

  let body: any;
  try {
    body = await readPushJsonBody(req);
  } catch (err: any) {
    const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    return sendJson(res, status, { success: false, error: status === 413 ? 'Payload too large' : 'Invalid request body' });
  }

  const subSource = body.subscription && typeof body.subscription === 'object' ? body.subscription : body;
  const sub = validatePushSubPreview(subSource);
  if (!sub) return sendJson(res, 400, { success: false, error: 'Invalid push subscription.' });
  const prefsCheck = validatePushPrefsPreview(body.preferences);
  if (!prefsCheck.ok) return sendJson(res, 400, { success: false, error: prefsCheck.error });

  const subHash = hashPushEndpointPreview(sub.endpoint);
  const subKey = `${PUSH_SUB_KEY_PREFIX}${subHash}`;
  const nowIso = new Date().toISOString();

  try {
    const existingRaw = await pushUpstashCommand(redisCfg, ['GET', subKey]);
    let createdAt = nowIso;
    if (typeof existingRaw === 'string' && existingRaw) {
      try {
        const existing = JSON.parse(existingRaw);
        if (existing && typeof existing.createdAt === 'string' && existing.createdAt) {
          createdAt = existing.createdAt;
        }
      } catch {}
    }
    const record = {
      endpoint: sub.endpoint,
      keys: sub.keys,
      preferences: prefsCheck.value,
      createdAt,
      updatedAt: nowIso,
      lastSeenAt: nowIso,
      failureCount: 0,
    };
    await pushUpstashPipeline(redisCfg, [
      ['SET', subKey, JSON.stringify(record)],
      ['SADD', PUSH_SUBS_SET_KEY, subHash],
    ]);
    return sendJson(res, 200, { success: true, subscribed: true });
  } catch {
    return sendJson(res, 502, { success: false, error: 'Unable to save subscription.' });
  }
}

async function handlePushUnsubscribe(req: any, res: any) {
  setPushNoStoreHeaders(res);
  if (req.method !== 'POST') {
    if (typeof res?.setHeader === 'function') res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkPushRateLimit('push-unsubscribe', req, res)) return;
  const redisCfg = getPushUpstashConfig();
  if (!redisCfg) return sendJson(res, 503, { success: false, error: 'Push storage is unavailable.' });

  let body: any;
  try {
    body = await readPushJsonBody(req);
  } catch (err: any) {
    const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    return sendJson(res, status, { success: false, error: status === 413 ? 'Payload too large' : 'Invalid request body' });
  }

  const rawEndpoint = body.endpoint !== undefined ? body.endpoint : body?.subscription?.endpoint;
  const endpoint = validatePushEndpointPreview(rawEndpoint);
  if (!endpoint) return sendJson(res, 400, { success: false, error: 'Invalid subscription endpoint.' });

  const subHash = hashPushEndpointPreview(endpoint);
  try {
    await pushUpstashPipeline(redisCfg, [
      ['DEL', `${PUSH_SUB_KEY_PREFIX}${subHash}`],
      ['SREM', PUSH_SUBS_SET_KEY, subHash],
    ]);
    return sendJson(res, 200, { success: true, subscribed: false });
  } catch {
    return sendJson(res, 502, { success: false, error: 'Unable to remove subscription.' });
  }
}

async function handlePushPreferences(req: any, res: any) {
  setPushNoStoreHeaders(res);
  if (req.method !== 'POST') {
    if (typeof res?.setHeader === 'function') res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkPushRateLimit('push-preferences', req, res)) return;
  const redisCfg = getPushUpstashConfig();
  if (!redisCfg) return sendJson(res, 503, { success: false, error: 'Push storage is unavailable.' });

  let body: any;
  try {
    body = await readPushJsonBody(req);
  } catch (err: any) {
    const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    return sendJson(res, status, { success: false, error: status === 413 ? 'Payload too large' : 'Invalid request body' });
  }

  const rawEndpoint = body.endpoint !== undefined ? body.endpoint : body?.subscription?.endpoint;
  const endpoint = validatePushEndpointPreview(rawEndpoint);
  if (!endpoint) return sendJson(res, 400, { success: false, error: 'Invalid subscription endpoint.' });
  const prefsCheck = validatePushPrefsPreview(body.preferences);
  if (!prefsCheck.ok) return sendJson(res, 400, { success: false, error: prefsCheck.error });

  const subKey = `${PUSH_SUB_KEY_PREFIX}${hashPushEndpointPreview(endpoint)}`;
  try {
    const existingRaw = await pushUpstashCommand(redisCfg, ['GET', subKey]);
    if (typeof existingRaw !== 'string' || !existingRaw) {
      return sendJson(res, 404, { success: false, error: 'Subscription not found.' });
    }
    const existing = JSON.parse(existingRaw);
    const nowIso = new Date().toISOString();
    const updated = {
      endpoint: existing.endpoint,
      keys: existing.keys,
      preferences: prefsCheck.value,
      createdAt: existing.createdAt || nowIso,
      updatedAt: nowIso,
      lastSeenAt: nowIso,
      failureCount: Number.isFinite(existing.failureCount) ? existing.failureCount : 0,
    };
    await pushUpstashCommand(redisCfg, ['SET', subKey, JSON.stringify(updated)]);
    return sendJson(res, 200, { success: true, updated: true, preferences: updated.preferences });
  } catch {
    return sendJson(res, 502, { success: false, error: 'Unable to update preferences.' });
  }
}

async function handlePushTest(req: any, res: any) {
  setPushNoStoreHeaders(res);
  if (req.method !== 'POST') {
    if (typeof res?.setHeader === 'function') res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkPushRateLimit('push-test', req, res)) return;
  const vapid = getPushVapidConfig();
  if (!vapid) return sendJson(res, 503, { success: false, error: 'Push notifications are not configured.' });

  let body: any;
  try {
    body = await readPushJsonBody(req);
  } catch (err: any) {
    const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    return sendJson(res, status, { success: false, error: status === 413 ? 'Payload too large' : 'Invalid request body' });
  }

  let webPush: any;
  try {
    webPush = await getPushLib();
    webPush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  } catch {
    return sendJson(res, 503, { success: false, error: 'Push notifications are not configured.' });
  }

  const redisCfg = getPushUpstashConfig();
  const payload = JSON.stringify({
    title: 'DWU24 Test Alert',
    body: 'Breaking alerts are working.',
    url: '/',
    tag: 'dwu24-test',
  });

  let targets: Array<{ subHash: string; record: any; fromRedis: boolean }> = [];
  if (body.subscription !== undefined) {
    const sub = validatePushSubPreview(body.subscription);
    if (!sub) return sendJson(res, 400, { success: false, error: 'Invalid test subscription.' });
    targets = [{ subHash: hashPushEndpointPreview(sub.endpoint), record: { endpoint: sub.endpoint, keys: sub.keys, failureCount: 0 }, fromRedis: false }];
  } else if (body.confirmSendAll === true || body.confirmAll === true) {
    if (!redisCfg) return sendJson(res, 503, { success: false, error: 'Push storage is unavailable.' });
    try {
      const members = await pushUpstashCommand(redisCfg, ['SMEMBERS', PUSH_SUBS_SET_KEY]);
      const hashes = Array.isArray(members) ? members.filter((h: any) => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)).slice(0, PUSH_MAX_BATCH) : [];
      if (hashes.length > 0) {
        const fetched = await pushUpstashPipeline(redisCfg, hashes.map((h: string) => ['GET', `${PUSH_SUB_KEY_PREFIX}${h}`]));
        for (let i = 0; i < hashes.length; i++) {
          const raw = fetched[i]?.result;
          if (typeof raw !== 'string' || !raw) continue;
          try {
            const rec = JSON.parse(raw);
            if (validatePushSubPreview(rec)) targets.push({ subHash: hashes[i], record: rec, fromRedis: true });
          } catch {}
        }
      }
    } catch {
      return sendJson(res, 502, { success: false, error: 'Unable to load subscriptions.' });
    }
  } else {
    return sendJson(res, 400, { success: false, error: 'Supply a subscription or explicit confirmAll flag.' });
  }

  let sent = 0;
  let failed = 0;
  let removed = 0;
  await runPushWithConcurrency(targets, PUSH_CONCURRENCY, async (item) => {
    try {
      await webPush.sendNotification({ endpoint: item.record.endpoint, keys: item.record.keys }, payload, { TTL: 3600 });
      sent += 1;
    } catch (err: any) {
      const code = Number(err?.statusCode || 0);
      if (code === 404 || code === 410) {
        removed += 1;
        if (redisCfg) {
          try {
            await pushUpstashPipeline(redisCfg, [
              ['DEL', `${PUSH_SUB_KEY_PREFIX}${item.subHash}`],
              ['SREM', PUSH_SUBS_SET_KEY, item.subHash],
            ]);
          } catch {}
        }
      } else {
        failed += 1;
        if (redisCfg && item.fromRedis) {
          try {
            const updated = { ...item.record, failureCount: (Number(item.record.failureCount) || 0) + 1, updatedAt: new Date().toISOString() };
            await pushUpstashCommand(redisCfg, ['SET', `${PUSH_SUB_KEY_PREFIX}${item.subHash}`, JSON.stringify(updated)]);
          } catch {}
        }
      }
    }
  });

  console.log(`[DWU24 Push] route=push-test status=200 matched=${targets.length} sent=${sent} failed=${failed} removed=${removed}`);
  return sendJson(res, 200, { success: true, matched: targets.length, sent, failed, removed });
}

async function handlePushSendBreaking(req: any, res: any) {
  setPushNoStoreHeaders(res);
  if (req.method !== 'POST') {
    if (typeof res?.setHeader === 'function') res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }
  if (!checkPushRateLimit('push-send-breaking', req, res)) return;
  const vapid = getPushVapidConfig();
  const redisCfg = getPushUpstashConfig();
  if (!vapid || !redisCfg) return sendJson(res, 503, { success: false, error: 'Push service is unavailable.' });

  let body: any;
  try {
    body = await readPushJsonBody(req);
  } catch (err: any) {
    const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    return sendJson(res, status, { success: false, error: status === 413 ? 'Payload too large' : 'Invalid request body' });
  }

  const rawStoryId = typeof body.clusterId === 'string' && body.clusterId.trim()
    ? body.clusterId.trim()
    : (typeof body.id === 'string' ? body.id.trim() : '');
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const category = typeof body.category === 'string' ? body.category.trim() : '';
  const safeUrl = validateDwu24StoryUrlPreview(body.url);

  if (!rawStoryId || rawStoryId.length > 200) return sendJson(res, 400, { success: false, error: 'Valid id or clusterId is required.' });
  if (!title || title.length > 300) return sendJson(res, 400, { success: false, error: 'Valid story title is required.' });
  if (!category || category.length > PUSH_PREF_MAX_LEN) return sendJson(res, 400, { success: false, error: 'Valid story category is required.' });
  if (!safeUrl) return sendJson(res, 400, { success: false, error: 'Story URL must be a DWU24 relative path or dwu24.vercel.app HTTPS URL.' });

  const country = typeof body.country === 'string' ? body.country.trim().slice(0, PUSH_PREF_MAX_LEN) : '';
  const state = typeof body.state === 'string' ? body.state.trim().slice(0, PUSH_PREF_MAX_LEN) : '';
  const sourceCountRaw = Number(body.sourceCount);
  const sourceCount = Number.isFinite(sourceCountRaw) && sourceCountRaw >= 1 ? Math.floor(sourceCountRaw) : 1;
  const safeStoryId = normalizePushStoryKeyPreview(rawStoryId);

  let webPush: any;
  try {
    webPush = await getPushLib();
    webPush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  } catch {
    return sendJson(res, 503, { success: false, error: 'Push service is unavailable.' });
  }

  const headlineBody = title.length > 160 ? `${title.slice(0, 157)}...` : title;
  const notificationPayload = JSON.stringify({
    title: 'DWU24 Breaking',
    body: headlineBody,
    url: safeUrl,
    tag: safeStoryId,
    data: { category, country, sourceCount },
  });

  const candidates: Array<{ subHash: string; record: any }> = [];
  let matched = 0;
  let skippedDuplicate = 0;
  let sent = 0;
  let failed = 0;
  let removed = 0;

  try {
    const members = await pushUpstashCommand(redisCfg, ['SMEMBERS', PUSH_SUBS_SET_KEY]);
    const hashes = Array.isArray(members)
      ? members.filter((h: any) => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)).slice(0, PUSH_MAX_BATCH)
      : [];

    if (hashes.length > 0) {
      const recordsRes = await pushUpstashPipeline(redisCfg, hashes.map((h: string) => ['GET', `${PUSH_SUB_KEY_PREFIX}${h}`]));
      const matchedItems: Array<{ subHash: string; record: any }> = [];
      for (let i = 0; i < hashes.length; i++) {
        const raw = recordsRes[i]?.result;
        if (typeof raw !== 'string' || !raw) continue;
        try {
          const rec = JSON.parse(raw);
          if (!validatePushSubPreview(rec)) continue;
          const prefs = rec.preferences || {};
          if (
            matchesPushPrefPreview(prefs.categories, category) &&
            matchesPushPrefPreview(prefs.countries, country) &&
            matchesPushPrefPreview(prefs.states, state)
          ) {
            matchedItems.push({ subHash: hashes[i], record: rec });
          }
        } catch {}
      }

      matched = matchedItems.length;
      if (matchedItems.length > 0) {
        const dedupeRes = await pushUpstashPipeline(
          redisCfg,
          matchedItems.map((it) => ['GET', `${PUSH_SENT_KEY_PREFIX}${safeStoryId}:${it.subHash}`])
        );
        for (let i = 0; i < matchedItems.length; i++) {
          if (dedupeRes[i]?.result) skippedDuplicate += 1;
          else candidates.push(matchedItems[i]);
        }
      }
    }
  } catch {
    return sendJson(res, 502, { success: false, error: 'Unable to process subscriptions.' });
  }

  await runPushWithConcurrency(candidates, PUSH_CONCURRENCY, async (item) => {
    try {
      await webPush.sendNotification({ endpoint: item.record.endpoint, keys: item.record.keys }, notificationPayload, { TTL: 86400 });
      sent += 1;
      const nowIso = new Date().toISOString();
      const cmds: string[][] = [['SET', `${PUSH_SENT_KEY_PREFIX}${safeStoryId}:${item.subHash}`, '1', 'EX', String(PUSH_DEDUPE_TTL_SEC)]];
      if ((Number(item.record.failureCount) || 0) > 0) {
        cmds.push(['SET', `${PUSH_SUB_KEY_PREFIX}${item.subHash}`, JSON.stringify({ ...item.record, failureCount: 0, lastSeenAt: nowIso, updatedAt: nowIso })]);
      }
      try {
        await pushUpstashPipeline(redisCfg, cmds);
      } catch {}
    } catch (err: any) {
      const code = Number(err?.statusCode || 0);
      if (code === 404 || code === 410) {
        removed += 1;
        try {
          await pushUpstashPipeline(redisCfg, [
            ['DEL', `${PUSH_SUB_KEY_PREFIX}${item.subHash}`],
            ['SREM', PUSH_SUBS_SET_KEY, item.subHash],
          ]);
        } catch {}
      } else {
        failed += 1;
        try {
          const updated = { ...item.record, failureCount: (Number(item.record.failureCount) || 0) + 1, updatedAt: new Date().toISOString() };
          await pushUpstashCommand(redisCfg, ['SET', `${PUSH_SUB_KEY_PREFIX}${item.subHash}`, JSON.stringify(updated)]);
        } catch {}
      }
    }
  });

  console.log(`[DWU24 Push] route=push-send-breaking status=200 matched=${matched} sent=${sent} failed=${failed} removed=${removed}`);
  return sendJson(res, 200, { success: true, matched, sent, failed, removed, skippedDuplicate });
}

// -------------------------------------------------------------
// MOUNT FUNCTION: For BOTH Express & Connect / Vite Server
// -------------------------------------------------------------
export function mountDwuApi(targetApp: any) {
  if (!targetApp) return;
  const app = targetApp.middlewares || targetApp;

  // Interceptor middleware for Connect (Vite server.middlewares) & Express
  const apiMiddleware = async (req: any, res: any, next: any) => {
    const rawUrl = req.url || '';
    const reqPath = rawUrl.split('?')[0];

    if (req.method === 'GET' && reqPath === '/robots.txt') {
      return handleRobotsTxt(req, res);
    }
    if (req.method === 'GET' && reqPath === '/sitemap.xml') {
      return handleSitemapXml(req, res);
    }
    if (req.method === 'GET' && reqPath === '/ai-sitemap.xml') {
      return handleAiSitemap(req, res);
    }
    if (req.method === 'GET' && reqPath.startsWith('/news/')) {
      const id = reqPath.slice('/news/'.length).split('/')[0];
      if (id) {
        const handled = await handleNewsCrawlerMeta(req, res, id);
        if (handled) return;
      }
    }
    if (req.method === 'GET' && reqPath === '/api/public/news') {
      return handlePublicNews(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/public/topics') {
      return handlePublicTopics(req, res);
    }
    if (req.method === 'GET' && reqPath.startsWith('/api/public/topic/')) {
      const slug = reqPath.slice('/api/public/topic/'.length);
      return handlePublicTopicBySlug(req, res, slug);
    }
    if (req.method === 'GET' && reqPath === '/api/public/search') {
      return handlePublicSearch(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/public/daily-brief') {
      return handlePublicDailyBrief(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/public/research') {
      return handlePublicResearch(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/public/fact-check') {
      return handlePublicFactCheck(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/ai/chat') {
      return handleAiChat(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/admin/login') {
      return handleAdminLogin(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/ai/test-all') {
      return withAdminAuth(handleAiTestAll)(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/locations') {
      return handleGetLocations(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/rss') {
      return handleRssFeeds(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/rss/local') {
      return handleLocalRssFeeds(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/wiki') {
      return handleWikiSummary(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/article/expand') {
      return handleArticleExpand(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/translate') {
      return handleTranslate(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/health') {
      return handleHealth(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/live-score') {
      return handleLiveScore(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/engine/status') {
      return handleEngineStatus(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/engine/local-stats') {
      return handleLocalStats(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/click') {
      return handleTrackClick(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/magnet/track') {
      return handleTrackMagnet(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/poll/today') {
      return handlePollToday(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/poll/vote') {
      return handlePollVote(req, res);
    }
    if (reqPath === '/api/push/public-key') {
      return handlePushPublicKey(req, res);
    }
    if (reqPath === '/api/push/subscribe') {
      return handlePushSubscribe(req, res);
    }
    if (reqPath === '/api/push/unsubscribe') {
      return handlePushUnsubscribe(req, res);
    }
    if (reqPath === '/api/push/preferences') {
      return handlePushPreferences(req, res);
    }
    if (reqPath === '/api/push/test') {
      return withAdminAuth(handlePushTest)(req, res);
    }
    if (reqPath === '/api/push/send-breaking') {
      return withAdminAuth(handlePushSendBreaking)(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/admin/metrics') {
      return withAdminAuth(handleAdminMetrics)(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/admin/bugs') {
      return withAdminAuth(handleGetBugs)(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/admin/bugs/fix') {
      return withAdminAuth(handleFixBugs)(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/admin/auto-fix') {
      return withAdminAuth(handleAutoFixAll)(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/admin/ai-config') {
      return withAdminAuth(handleUpdateAiConfig)(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/admin/rss-add') {
      return withAdminAuth(handleAddCustomRss)(req, res);
    }
    if (req.method === 'POST' && reqPath === '/api/engine/clear-cache') {
      return withAdminAuth(handleClearCache)(req, res);
    }
    if (req.method === 'GET' && reqPath === '/api/engine/backup') {
      return withAdminAuth(handleBackupNews)(req, res);
    }
    if (reqPath.startsWith('/api/')) {
      return sendJson(res, 404, { success: false, error: 'Not found' });
    }
    if (typeof next === 'function') {
      next();
    }
  };

  // If Express app with explicit .post and .get methods
  if (typeof app.post === 'function' && typeof app.get === 'function') {
    app.get('/robots.txt', handleRobotsTxt);
    app.get('/sitemap.xml', handleSitemapXml);
    app.get('/ai-sitemap.xml', handleAiSitemap);
    app.get('/news/:id', async (req: any, res: any, next: any) => {
      const handled = await handleNewsCrawlerMeta(req, res, req.params?.id || '');
      if (!handled && typeof next === 'function') next();
    });
    app.get('/api/public/news', handlePublicNews);
    app.get('/api/public/topics', handlePublicTopics);
    app.get('/api/public/topic/:slug', (req: any, res: any) => handlePublicTopicBySlug(req, res, req.params?.slug || ''));
    app.get('/api/public/search', handlePublicSearch);
    app.get('/api/public/daily-brief', handlePublicDailyBrief);
    app.get('/api/public/research', handlePublicResearch);
    app.get('/api/public/fact-check', handlePublicFactCheck);
    app.post('/api/ai/chat', handleAiChat);
    app.post('/api/admin/login', handleAdminLogin);
    app.post('/api/ai/test-all', withAdminAuth(handleAiTestAll));
    app.get('/api/locations', handleGetLocations);
    app.get('/api/rss', handleRssFeeds);
    app.get('/api/rss/local', handleLocalRssFeeds);
    app.get('/api/wiki', handleWikiSummary);
    app.post('/api/article/expand', handleArticleExpand);
    app.post('/api/translate', handleTranslate);
    app.get('/api/health', handleHealth);
    app.get('/api/live-score', handleLiveScore);
    app.get('/api/engine/status', handleEngineStatus);
    app.get('/api/engine/local-stats', handleLocalStats);
    app.post('/api/click', handleTrackClick);
    app.post('/api/magnet/track', handleTrackMagnet);
    app.get('/api/poll/today', handlePollToday);
    app.post('/api/poll/vote', handlePollVote);
    app.get('/api/push/public-key', handlePushPublicKey);
    app.post('/api/push/subscribe', handlePushSubscribe);
    app.post('/api/push/unsubscribe', handlePushUnsubscribe);
    app.post('/api/push/preferences', handlePushPreferences);
    app.post('/api/push/test', withAdminAuth(handlePushTest));
    app.post('/api/push/send-breaking', withAdminAuth(handlePushSendBreaking));
    app.get('/api/admin/metrics', withAdminAuth(handleAdminMetrics));
    app.get('/api/admin/bugs', withAdminAuth(handleGetBugs));
    app.post('/api/admin/bugs/fix', withAdminAuth(handleFixBugs));
    app.post('/api/admin/auto-fix', withAdminAuth(handleAutoFixAll));
    app.post('/api/admin/ai-config', withAdminAuth(handleUpdateAiConfig));
    app.post('/api/admin/rss-add', withAdminAuth(handleAddCustomRss));
    app.post('/api/engine/clear-cache', withAdminAuth(handleClearCache));
    app.get('/api/engine/backup', withAdminAuth(handleBackupNews));
  } else if (typeof app.use === 'function') {
    app.use(apiMiddleware);
  }
}
