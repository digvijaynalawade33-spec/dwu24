const HOME_RSS_FEEDS = [
  // Interleaved across World, India, Tech, Economy, Sports, Local (verified URLs from src/server/dwuApi.ts)
  'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en',
  'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/headlines/section/topic/SPORTS?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=Maharashtra+OR+Pune+OR+Mumbai+OR+Kolhapur+OR+Sangli&hl=en-IN&gl=IN&ceid=IN:en',
  'https://feeds.bbci.co.uk/news/world/rss.xml',
  'https://news.google.com/rss/search?q=India+News&hl=en-IN&gl=IN&ceid=IN:en',
  'https://feeds.bbci.co.uk/news/technology/rss.xml',
  'https://economictimes.indiatimes.com/rssfeedstopstories.cms',
  'https://feeds.bbci.co.uk/sport/rss.xml',
  'https://news.google.com/rss/search?q=Satara+OR+Karad+OR+Vita+OR+Khanapur&hl=en-IN&gl=IN&ceid=IN:en',
  'https://www.aljazeera.com/xml/rss/all.xml',
  'https://feeds.feedburner.com/ndtvnews-topstories',
  'https://techcrunch.com/feed/',
  'https://www.cnbc.com/id/100003114/device/rss/rss.html',
  'https://news.google.com/rss/search?q=BREAKING+OR+Earthquake+OR+Election&hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=Maharashtra&hl=en-IN&gl=IN&ceid=IN:en',
  'https://rss.dw.com/rdf/rss-en-all',
  'https://feeds.feedburner.com/ndtvnews-india-news',
  'https://www.wired.com/feed/rss',
  'https://www.forbes.com/business/feed/',
  'https://www.france24.com/en/rss',
  'https://timesofindia.indiatimes.com/rssfeedstopstories.cms',
  'https://www.theverge.com/rss/index.xml',
  'https://www.livemint.com/rss/news',
  'https://feeds.skynews.com/feeds/rss/world.xml',
  'https://www.hindustantimes.com/feeds/rss/india-news/rssfeed.xml',
  'https://rss.nytimes.com/services/xml/rss/nyt/World.xml',
  'https://www.indiatoday.in/rss/home',
  'https://www.thehindu.com/news/national/feeder/default.rss',
  'https://news.google.com/rss/search?q=H-1B+OR+USCIS+OR+Visa&hl=en&gl=US&ceid=US:en'
];

const MAX_ITEMS_PER_FEED = 8;
const MAX_POOL_ITEMS = 280;
const MAX_ITEMS_PER_SOURCE = 8;
const FEED_CONCURRENCY = 10;
const FEED_TIMEOUT_MS = 3200;
const OVERALL_FETCH_BUDGET_MS = 7000;
const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

let rssCache = null;
const RSS_TTL = 60 * 1000;
const localCache = new Map();

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function cleanXmlText(str) {
  if (!str) return '';
  let out = String(str).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  out = decodeHtmlEntities(decodeHtmlEntities(out))
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\b(?:href|target|rel|oc|style|class)=["'][^"']*["']/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return out;
}

const GENERIC_IMAGE_PATH_RX = /(?:^|[/_.-])(?:logo|site[-_]?logo|publisher[-_]?logo|brand[-_]?logo|masthead|wordmark|favicon|apple[-_]?touch[-_]?icon|default[-_]?img|default[-_]?image|no[-_]?image|placeholder|fallback[-_]?img|fallback[-_]?image|spacer|blank|pixel|1x1|tracking|beacon|avatar|profile[-_]?pic|generic[-_]?share|social[-_]?share|og[-_]?default|default[-_]?og|share[-_]?default)(?:[/_.-]|$)/i;
const TRACKING_HOST_RX = /(?:scorecardresearch\.com|doubleclick\.net|googlesyndication\.com|googletagmanager\.com|google-analytics\.com|gstatic\.com|google\.com\/images|facebook\.com\/tr|pixel\.wp\.com)/i;
const SIGNED_URL_PARAM_RX = /(?:signature|x-amz-|key-pair-id|policy|expires|hmac|token|sig)=/i;
const TRACKING_QUERY_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', 'mc_cid', 'mc_eid'];

function getXmlAttr(tagStr, attrName) {
  const rx = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = String(tagStr || '').match(rx);
  return (m?.[1] ?? m?.[2] ?? '').trim();
}

function cleanAndValidateImageUrl(rawUrl) {
  let decoded = decodeHtmlEntities(decodeHtmlEntities(String(rawUrl || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))).trim();
  if (!decoded || /^(?:data:|javascript:|blob:|about:|#)/i.test(decoded)) return '';
  if (decoded.startsWith('//')) decoded = `https:${decoded}`;
  if (!/^https?:\/\//i.test(decoded)) return '';
  try {
    const u = new URL(decoded);
    const hostLower = u.hostname.toLowerCase();
    const pathLower = u.pathname.toLowerCase();
    if (TRACKING_HOST_RX.test(`${hostLower}${pathLower}`)) return '';
    if (/\.(?:svg|ico|mp4|webm|mp3|m4a|pdf)(?:$|\?)/i.test(pathLower)) return '';
    if (GENERIC_IMAGE_PATH_RX.test(pathLower)) return '';
    if (/\b1x1\b/i.test(u.pathname) || /\/1x1\//i.test(u.pathname)) return '';

    // Deterministic BBC ichef recipe upgrade (only standard ichef paths with small width < 800)
    if (hostLower === 'ichef.bbci.co.uk') {
      u.pathname = u.pathname
        .replace(/^(\/(?:ace\/standard|news|onesport\/cps|ace\/branded_news)\/)(?:144|200|240|320|400|480)(\/)/i, '$1976$2')
        .replace(/^(\/(?:ace\/standard|news|onesport\/cps)\/)(?:240x135|320x180|480x270)(\/)/i, '$1976$2');
    }

    if (!SIGNED_URL_PARAM_RX.test(u.search)) {
      for (const p of TRACKING_QUERY_PARAMS) u.searchParams.delete(p);
    }
    return u.toString();
  } catch {
    return '';
  }
}

function extractImage(itemXml) {
  const xml = String(itemXml || '');
  const candidates = [];

  const pushCandidate = (rawUrl, priority, wRaw = '', hRaw = '') => {
    const url = cleanAndValidateImageUrl(rawUrl);
    if (!url) return;
    const w = Number.parseInt(String(wRaw || ''), 10) || 0;
    const h = Number.parseInt(String(hRaw || ''), 10) || 0;
    if ((w > 0 && w <= 32) || (h > 0 && h <= 32)) return;
    const area = (w > 0 && h > 0) ? (w * h) : (w > 0 ? w * w * 0.6 : 0);
    const dimScore = area > 0 ? Math.min(5000, Math.round(area / 500)) : 300;
    const tinyPenalty = (w > 0 && w < 200) ? -400 : 0;
    const score = dimScore + (priority * 100) + tinyPenalty;
    candidates.push({ url, score });
  };

  for (const m of xml.matchAll(/<media:content\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    const medium = getXmlAttr(attrs, 'medium').toLowerCase();
    const type = getXmlAttr(attrs, 'type').toLowerCase();
    if (medium && medium !== 'image') continue;
    if (type && !type.startsWith('image/')) continue;
    pushCandidate(getXmlAttr(attrs, 'url'), 4, getXmlAttr(attrs, 'width'), getXmlAttr(attrs, 'height'));
  }

  for (const m of xml.matchAll(/<enclosure\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    const type = getXmlAttr(attrs, 'type').toLowerCase();
    if (type && !type.startsWith('image/')) continue;
    pushCandidate(getXmlAttr(attrs, 'url'), 3, getXmlAttr(attrs, 'width'), getXmlAttr(attrs, 'height'));
  }

  for (const m of xml.matchAll(/<itunes:image\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    pushCandidate(getXmlAttr(attrs, 'href') || getXmlAttr(attrs, 'url'), 3);
  }
  const itunesTagMatch = xml.match(/<itunes:image[^>]*>([\s\S]*?)<\/itunes:image>/i);
  if (itunesTagMatch?.[1]) pushCandidate(itunesTagMatch[1], 3);

  const imgTagMatch = xml.match(/<image(?:\s+[^>]*)?>\s*(?:<url[^>]*>([\s\S]*?)<\/url>|([^<]+))\s*<\/image>/i);
  if (imgTagMatch) pushCandidate(imgTagMatch[1] || imgTagMatch[2], 3);

  const ogMetaMatch =
    xml.match(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i) ||
    xml.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::secure_url)?["']/i) ||
    xml.match(/<og:image[^>]*>([\s\S]*?)<\/og:image>/i);
  if (ogMetaMatch?.[1]) pushCandidate(ogMetaMatch[1], 3);

  for (const m of xml.matchAll(/<media:thumbnail\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    pushCandidate(getXmlAttr(attrs, 'url'), 1, getXmlAttr(attrs, 'width'), getXmlAttr(attrs, 'height'));
  }
  const thumbTagMatch = xml.match(/<thumbnail[^>]*>([\s\S]*?)<\/thumbnail>/i);
  if (thumbTagMatch?.[1]) pushCandidate(thumbTagMatch[1], 1);

  const decodedHtml = decodeHtmlEntities(xml);
  for (const m of decodedHtml.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    const src = getXmlAttr(attrs, 'src') || getXmlAttr(attrs, 'data-src') || getXmlAttr(attrs, 'data-lazy-src');
    pushCandidate(src, 2, getXmlAttr(attrs, 'width'), getXmlAttr(attrs, 'height'));
  }

  if (candidates.length === 0) return { url: '', isReal: false };
  candidates.sort((a, b) => b.score - a.score);
  return { url: candidates[0].url, isReal: true };
}

function simpleHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash).toString(36);
}

function normalizeHeadlineKey(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/\s+-\s+[a-z0-9 .&|'-]{2,40}$/i, '')
    .replace(/[^a-z0-9\u0900-\u097F\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const MAX_LIVE_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 6 * 60 * 60 * 1000;

function parseFeedTimestamp(rawDateStr) {
  const s = String(rawDateStr || '').trim();
  if (!s) return 0;
  const ts = Date.parse(s);
  if (!Number.isFinite(ts) || ts < 946684800000 || ts > Date.now() + MAX_FUTURE_SKEW_MS) return 0;
  return ts;
}

function formatTimeAgo(ts) {
  if (!ts || ts <= 0) return 'Date Unknown';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 2) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `${diffH}h ago`;
  const diffD = Math.floor(diffH / 24);
  return `${diffD}d ago`;
}

function normalizeLinkKey(link) {
  const s = String(link || '').trim();
  if (!s || s === '#' || s.includes('news.google.com/rss/')) return '';
  try {
    const u = new URL(s);
    u.hash = '';
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid'].forEach((p) => u.searchParams.delete(p));
    return u.toString().replace(/\/$/, '').toLowerCase();
  } catch {
    return s.toLowerCase();
  }
}

function computeSourceScore(item) {
  const sources = Array.isArray(item.sourcesList) && item.sourcesList.length > 0 ? item.sourcesList : [item.source || 'Verified Source'];
  const count = sources.length;
  const txt = sources.join(' ').toLowerCase();
  const sourcesPts = count >= 4 ? 30 : count === 3 ? 25 : count === 2 ? 20 : 10;
  const hasDate = typeof item.pubDate === 'number' && item.pubDate > 0;
  const ageH = hasDate ? Math.max(0, (Date.now() - item.pubDate) / 3600000) : Infinity;
  const freshPts = !hasDate ? 0 : ageH <= 6 ? 20 : ageH <= 24 ? 15 : ageH <= 48 ? 10 : 5;
  let offPts = 10;
  let offLabel = '';
  if (/(reuters|ap news|afp|pti|ani|pib|gov|ministry|uscis|nasa|isro|rbi|court|official)/i.test(txt)) {
    offPts = 30;
    offLabel = 'Official';
  } else if (/(bbc|al jazeera|dw|france 24|ndtv|times of india|the hindu|hindustan times|india today|indian express|cnbc|techcrunch|wired|verge|forbes|livemint|economic times|new york times|sky news)/i.test(txt)) {
    offPts = count >= 2 ? 25 : 20;
    offLabel = 'Trusted Media';
  }
  const linkPts = item.link && item.link !== '#' ? 20 : 10;
  const sourceScore = Math.min(98, sourcesPts + freshPts + offPts + linkPts);
  const parts = [`${count} ${count === 1 ? 'Source' : 'Sources'}`];
  if (offLabel) parts.push(offLabel);
  if (freshPts >= 15) parts.push('Fresh');
  return {
    sourceScore,
    sourceScoreBreakdown: `${parts.join(' + ')} = ${sourceScore}`,
    sourceTrustStatus: sourceScore >= 90 ? 'High Trust' : 'Check Source',
    confirmedSources: sources
  };
}

const COUNTRY_SIGNALS = [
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

const COUNTRY_FLAGS = {
  India: '🇮🇳', USA: '🇺🇸', UK: '🇬🇧', Ukraine: '🇺🇦', Russia: '🇷🇺',
  Israel: '🇮🇱', Palestine: '🇵🇸', China: '🇨🇳', Japan: '🇯🇵', Pakistan: '🇵🇰',
  Bangladesh: '🇧🇩', Nepal: '🇳🇵', 'Sri Lanka': '🇱🇰', Australia: '🇦🇺', Canada: '🇨🇦',
  Germany: '🇩🇪', France: '🇫🇷', Italy: '🇮🇹', Spain: '🇪🇸', Brazil: '🇧🇷',
  'South Korea': '🇰🇷', Iran: '🇮🇷', Iraq: '🇮🇶', Turkey: '🇹🇷', UAE: '🇦🇪',
  'Saudi Arabia': '🇸🇦', Qatar: '🇶🇦', Afghanistan: '🇦🇫', Myanmar: '🇲🇲', Thailand: '🇹🇭',
  Indonesia: '🇮🇩', Malaysia: '🇲🇾', Singapore: '🇸🇬', 'South Africa': '🇿🇦', Nigeria: '🇳🇬',
  Kenya: '🇰🇪', Egypt: '🇪🇬', Mexico: '🇲🇽', Argentina: '🇦🇷', World: '🌍'
};

function stripPublisherFromText(text, source) {
  let out = String(text || '').replace(/\s+(?:-|–|—|\|)\s+[^-–—|]{2,60}$/, ' ').trim();
  if (source && source.length > 2) {
    const esc = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`(^|[^\\w])${esc}(?=$|[^\\w])`, 'gi'), '$1 ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

function findEarliestCountry(text) {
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

function detectCountryFromItem(title, summary, source) {
  const titleMatch = findEarliestCountry(stripPublisherFromText(title, source));
  if (titleMatch) return titleMatch;
  const summaryMatch = findEarliestCountry(stripPublisherFromText(summary, source));
  if (summaryMatch) return summaryMatch;
  return 'World';
}

const BLOCKED_SPAM_DOMAINS_RX = /(?:zigwheels\.com|bikedekho\.com|cardekho\.com|carwale\.com|91mobiles\.com|justdial\.com|magicbricks\.com|olx\.in|quikr\.com|\b(?:zigwheels|bikedekho|cardekho|carwale|91mobiles|justdial|magicbricks|quikr)\b|\bolx\b)/i;
const COMMERCIAL_TITLE_RX = /(?:\bon[\s-]+road\s+prices?\b|\bex[\s-]+showroom\s+prices?\b|\bprice\s+in\s+[a-z][a-z\s,.-]{1,35}\b20\d{2}\b|\bemi\s+calculator\b|\b(?:buy|sell)\s+(?:used|second[\s-]+hand|new)?\s*(?:cars?|bikes?|scooters?|mobiles?|phones?|flats?|apartments?|plots?|property|properties)\b.*\b(?:in|online|near)\b|\b(?:flats?|apartments?|houses?|plots?|villas?|property|properties|1\s*bhk|2\s*bhk|3\s*bhk|commercial\s+space)\s+(?:for\s+(?:sale|rent|lease)|in\s+[a-z]))/i;

function isCommercialSpamItem(title, summary, urlOrDomain, source) {
  if (BLOCKED_SPAM_DOMAINS_RX.test(`${urlOrDomain || ''} ${source || ''}`)) return true;
  if (COMMERCIAL_TITLE_RX.test(String(title || '')) || COMMERCIAL_TITLE_RX.test(String(summary || ''))) return true;
  return false;
}

function isValidNewsHeadline(title) {
  const t = String(title || '').trim();
  if (!t || t.length < 12) return false;
  if (/^https?:\/\//i.test(t)) return false;
  return true;
}

function detectFeedCategoryAndSource(feedUrl) {
  const fLower = String(feedUrl || '').toLowerCase();
  let category = 'World';
  if (fLower.includes('technology') || fLower.includes('techcrunch') || fLower.includes('wired') || fLower.includes('theverge')) category = 'Tech';
  else if (fLower.includes('sport') || fLower.includes('cricket')) category = 'Sports';
  else if (fLower.includes('economictimes') || fLower.includes('business') || fLower.includes('cnbc') || fLower.includes('forbes') || fLower.includes('livemint')) category = 'Economy';
  else if (fLower.includes('election') || fLower.includes('politic')) category = 'Politics';
  else if (fLower.includes('maharashtra') || fLower.includes('kolhapur') || fLower.includes('pune') || fLower.includes('satara') || fLower.includes('karad') || fLower.includes('khanapur')) category = 'Local';

  let defaultSource = 'Google News';
  if (fLower.includes('bbc')) defaultSource = 'BBC News';
  else if (fLower.includes('aljazeera')) defaultSource = 'Al Jazeera';
  else if (fLower.includes('dw.com')) defaultSource = 'DW News';
  else if (fLower.includes('france24')) defaultSource = 'France 24';
  else if (fLower.includes('skynews')) defaultSource = 'Sky News';
  else if (fLower.includes('nytimes')) defaultSource = 'New York Times';
  else if (fLower.includes('ndtv')) defaultSource = 'NDTV';
  else if (fLower.includes('timesofindia')) defaultSource = 'Times of India';
  else if (fLower.includes('hindustantimes')) defaultSource = 'Hindustan Times';
  else if (fLower.includes('indiatoday')) defaultSource = 'India Today';
  else if (fLower.includes('thehindu')) defaultSource = 'The Hindu';
  else if (fLower.includes('techcrunch')) defaultSource = 'TechCrunch';
  else if (fLower.includes('wired')) defaultSource = 'Wired';
  else if (fLower.includes('theverge')) defaultSource = 'The Verge';
  else if (fLower.includes('economictimes')) defaultSource = 'Economic Times';
  else if (fLower.includes('cnbc')) defaultSource = 'CNBC';
  else if (fLower.includes('forbes')) defaultSource = 'Forbes';
  else if (fLower.includes('livemint')) defaultSource = 'Livemint';

  return { category, isLocal: category === 'Local', defaultSource };
}

function classifyNewsCategory(title, summary, feedCategory, country) {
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

function parseXmlFeed(xmlText, feedUrl, healthStats = null) {
  const items = [];
  const { category, isLocal, defaultSource } = detectFeedCategoryAndSource(feedUrl);

  const rssBlocks = xmlText.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const blocks = rssBlocks.length > 0
    ? rssBlocks
    : (xmlText.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || []);

  for (const itemXml of blocks.slice(0, 16)) {
    if (items.length >= MAX_ITEMS_PER_FEED) break;
    const rawTitle = (itemXml.match(/<title(?:\s+[^>]*)?>([\s\S]*?)<\/title>/i) || [])[1] || '';
    const rawDesc =
      (itemXml.match(/<description(?:\s+[^>]*)?>([\s\S]*?)<\/description>/i) || [])[1] ||
      (itemXml.match(/<summary(?:\s+[^>]*)?>([\s\S]*?)<\/summary>/i) || [])[1] ||
      (itemXml.match(/<content(?:\s+[^>]*)?>([\s\S]*?)<\/content>/i) || [])[1] ||
      '';
    const rawPub =
      (itemXml.match(/<pubDate(?:\s+[^>]*)?>([\s\S]*?)<\/pubDate>/i) || [])[1] ||
      (itemXml.match(/<dc:date(?:\s+[^>]*)?>([\s\S]*?)<\/dc:date>/i) || [])[1] ||
      (itemXml.match(/<published(?:\s+[^>]*)?>([\s\S]*?)<\/published>/i) || [])[1] ||
      (itemXml.match(/<updated(?:\s+[^>]*)?>([\s\S]*?)<\/updated>/i) || [])[1] ||
      '';
    let rawLink = (itemXml.match(/<link(?:\s+[^>]*)?>([\s\S]*?)<\/link>/i) || [])[1] || '';
    if (!rawLink.trim()) {
      const hrefMatch = itemXml.match(/<link[^>]+href=["']([^"']+)["']/i);
      if (hrefMatch?.[1]) rawLink = hrefMatch[1];
    }
    const srcOpenTag = (itemXml.match(/<source([^>]*)>/i) || [])[1] || '';
    const srcDomainUrl = (srcOpenTag.match(/url=["']([^"']+)["']/i) || [])[1] || '';
    const srcTag = cleanXmlText((itemXml.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || '');
    const title = cleanXmlText(rawTitle);
    const cleanDesc = cleanXmlText(rawDesc) || title;
    const summary = cleanDesc.length > 210 ? `${cleanDesc.slice(0, 207).trim()}...` : cleanDesc;
    const link = rawLink.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() || '#';
    const pubDate = parseFeedTimestamp(rawPub);
    const hasValidDate = pubDate > 0;
    if (hasValidDate && Date.now() - pubDate > MAX_LIVE_AGE_MS) {
      if (healthStats) healthStats.staleCount += 1;
      continue;
    }
    const imgInfo = extractImage(itemXml);
    const source = (defaultSource === 'Google News' && srcTag) ? srcTag : defaultSource;
    const country = detectCountryFromItem(title, cleanDesc, source);
    const itemCategory = classifyNewsCategory(title, cleanDesc, category, country);

    if (isValidNewsHeadline(title) && !isCommercialSpamItem(title, cleanDesc, `${link} ${srcDomainUrl}`, source)) {
      const id = `rss-${simpleHash(title + link)}`;
      items.push({
        id,
        title: { en: title },
        summary: { en: summary },
        fullStory: { en: cleanDesc },
        aiOneLiner: { en: title },
        whyItMatters: {},
        gkFact: '',
        timeline: [],
        category: itemCategory,
        country,
        flagEmoji: COUNTRY_FLAGS[country] || '🌍',
        timeAgo: formatTimeAgo(pubDate),
        pubDate,
        updatedDate: pubDate,
        hasValidDate,
        source,
        readTime: '3 min read',
        isNew: hasValidDate ? (Date.now() - pubDate < 3 * 3600000) : false,
        impact: 'High',
        sourceTag: itemCategory,
        isLocal,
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
  return items;
}

const MAX_CONCURRENT_PER_HOST = 2;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 10 * 60 * 1000;
const LAST_GOOD_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_LAST_GOOD_ENTRIES = 200;

const feedCooldownUntil = new Map();
const lastGoodFeedCache = new Map();
const hostInFlight = new Map();
const hostWaiters = new Map();

function getFeedHost(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return 'unknown-host';
  }
}

function parseRetryAfterMs(headerVal) {
  const raw = String(headerVal || '').trim();
  if (!raw) return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(60 * 60 * 1000, Math.max(60 * 1000, Math.round(sec * 1000)));
  }
  const dt = Date.parse(raw);
  if (Number.isFinite(dt)) {
    const diff = dt - Date.now();
    if (diff > 0) return Math.min(60 * 60 * 1000, Math.max(60 * 1000, diff));
  }
  return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
}

function acquireHostSlot(host) {
  const active = hostInFlight.get(host) || 0;
  if (active < MAX_CONCURRENT_PER_HOST) {
    hostInFlight.set(host, active + 1);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const list = hostWaiters.get(host) || [];
    list.push(resolve);
    hostWaiters.set(host, list);
  });
}

function releaseHostSlot(host) {
  const list = hostWaiters.get(host);
  if (list && list.length > 0) {
    const next = list.shift();
    if (list.length === 0) hostWaiters.delete(host);
    next();
    return;
  }
  const active = (hostInFlight.get(host) || 1) - 1;
  if (active <= 0) hostInFlight.delete(host);
  else hostInFlight.set(host, active);
}

function getLastGoodFeed(url, now = Date.now()) {
  const entry = lastGoodFeedCache.get(url);
  if (!entry || !Array.isArray(entry.items) || entry.items.length === 0) return [];
  if (now - entry.fetchedAt > LAST_GOOD_CACHE_TTL_MS) {
    lastGoodFeedCache.delete(url);
    return [];
  }
  return entry.items;
}

function setLastGoodFeed(url, items, now = Date.now()) {
  if (!Array.isArray(items) || items.length === 0) return;
  if (!lastGoodFeedCache.has(url) && lastGoodFeedCache.size >= MAX_LAST_GOOD_ENTRIES) {
    const oldestKey = lastGoodFeedCache.keys().next().value;
    if (oldestKey) lastGoodFeedCache.delete(oldestKey);
  }
  lastGoodFeedCache.set(url, { items, fetchedAt: now });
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

const CL_WORD_NUMS = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  ten: '10', eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15', sixteen: '16',
  seventeen: '17', eighteen: '18', nineteen: '19', twenty: '20', thirty: '30', forty: '40', fifty: '50',
  sixty: '60', seventy: '70', eighty: '80', ninety: '90'
};

const CL_SYNONYMS = {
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

const CL_PUB_PRIORITY = new Map([
  ['reuters', 3], ['associated press', 3], ['ap', 3], ['afp', 3], ['bbc', 3], ['al jazeera', 3],
  ['the hindu', 3], ['indian express', 3], ['the guardian', 3], ['new york times', 3], ['washington post', 3],
  ['ndtv', 2], ['times of india', 2], ['hindustan times', 2], ['cnn', 2], ['dw', 2], ['pti', 2], ['ani', 2],
  ['loksatta', 2], ['maharashtra times', 2], ['sakal', 2], ['cnbc', 2], ['bloomberg', 2], ['financial times', 2]
]);

const CL_WIRE_RX = /\b(?:via|by|source|inputs\s+from|credit)?\s*(pti|ani|ians|reuters|afp|associated\s+press|\bap\b)\b/i;
const CL_NUMBER_UNITS = new Set(['wicket', 'run', 'goal', 'death', 'injured', 'hurt', 'arrested', 'crore', 'lakh', 'million', 'billion', 'percent', 'year', 'seat', 'vote']);

function clHashFnv1a(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function clCleanTitle(raw) {
  let s = String(raw || '').replace(/【entity-[^¦]+¦canonical_name=([^】]+)】/g, '$1').trim();
  s = s.replace(/^[A-Za-z][A-Za-z0-9 .&'-]{1,28}:\s+/, '');
  s = s.replace(/\s+(?:[-–—|•]+)\s+[A-Za-z0-9 .&'()/-]{2,40}$/, '');
  s = s.replace(/\s+\bvia\s+[A-Za-z0-9 .&'-]{2,30}$/i, '');
  return s.trim();
}

function clNormPublisher(raw) {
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

function clGetDisplayPublisher(raw) {
  return String(raw || '')
    .replace(/【entity-[^¦]+¦canonical_name=([^】]+)】/g, '$1')
    .replace(/\s*\(\d+\)\s*$/, '')
    .trim() || 'Verified Source';
}

function clDetectWireTag(rawTitle, rawSummary, rawSource) {
  const combined = `${rawSource || ''} ${rawTitle || ''} ${String(rawSummary || '').slice(0, 220)}`;
  const explicit = combined.match(/\((pti|ani|ians|reuters|afp|ap)\)|(?:^|\s)(pti|ani|ians)\s*[-:–—]|(?:via|inputs\s+from|courtesy)\s+(pti|ani|ians|reuters|afp|ap|associated\s+press)/i);
  if (!explicit) return '';
  const tag = (explicit[1] || explicit[2] || explicit[3] || '').toLowerCase().trim();
  return tag === 'associated press' ? 'ap' : tag;
}

function clStemToken(tok) {
  if (tok.length > 4 && tok.endsWith('ies')) return tok.slice(0, -3) + 'y';
  if (tok.length > 4 && /(ches|shes|xes|zes)$/.test(tok)) return tok.slice(0, -2);
  if (tok.length > 3 && tok.endsWith('s') && !tok.endsWith('ss') && tok !== 'series' && tok !== 'news' && tok !== 'us' && tok !== 'vs') {
    return tok.slice(0, -1);
  }
  return tok;
}

function clTokenize(text) {
  let s = String(text || '').toLowerCase();
  s = s.replace(/【entity-[^¦]+¦canonical_name=([^】]+)】/g, '$1');
  s = s.replace(/(\d+)\s*[-–]\s*([a-z]+)/g, '$1 $2');
  s = s.replace(/([a-z]+)\s*[-–]\s*([a-z]+)/g, '$1 $2');
  s = s.replace(/[^a-z0-9.\u0900-\u097F\s]/g, ' ');
  const raw = s.split(/\s+/).filter(Boolean);
  const tokens = [];
  const numbers = new Set();
  const scaledNumbers = new Set();
  const unitNumbers = new Map();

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

function clDetectSubtype(rawTitle) {
  const s = String(rawTitle || '').toLowerCase();
  if (/\b(live\s+updates?|live\s+blog|live\s+score|ball-by-ball|minute-by-minute|as\s+it\s+happened)\b/.test(s)) return 'liveblog';
  if (/\b(announce[sd]?\s+squad|squad\s+announced|named?\s+squad|squad\s+for|picks?\s+squad|drops?\s+.{0,20}squad|injury\s+update|ruled\s+out)\b/.test(s)) return 'squad';
  if (/\b(preview|ahead of|speaks?\s+before|talks?\s+before|gearing up|likely xi|playing xi|set to face|probable xi|watch out)\b/.test(s)) return 'preview';
  if (/\b(reacts?|reaction|speaks?\s+after|post-match|press\s+conference|admits|blames|praises|lauds|slams|hails)\b/.test(s)) return 'reaction';
  if (/\b(beat|beats|defeat|defeats|defeated|win|wins|won|clinch|clinches|clinched|eliminated|qualified|crowned|champions?|final\s+over|wickets?)\b/.test(s)) return 'result';
  return 'general';
}

function clExtractEntities(origTitle, tokenSet) {
  const entities = new Set();
  const places = new Set();
  const teams = new Set();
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

function clCompatibleCategory(catA, catB) {
  if (!catA || !catB || catA === catB) return true;
  const general = new Set(['World', 'India', 'Politics', 'Crime', 'Economy', 'Local']);
  if (general.has(catA) && general.has(catB)) return true;
  const techSci = new Set(['Tech', 'Science']);
  if (techSci.has(catA) && techSci.has(catB)) return true;
  const sport = new Set(['Sports', 'Cricket']);
  if (sport.has(catA) && sport.has(catB)) return true;
  return false;
}

function clExtractFeatures(item, idx) {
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

  const rawSources = Array.isArray(item?.confirmedSources) && item.confirmedSources.length > 0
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

function clJaccard(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  const [small, big] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const v of small) if (big.has(v)) inter++;
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function clIntersectionCount(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  const [small, big] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const v of small) if (big.has(v)) inter++;
  return inter;
}

function clHasNumberConflict(a, b) {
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

function clMatchScore(a, b) {
  if (a.pubDate <= 0 || b.pubDate <= 0) return null;
  const timeDiffMs = Math.abs(a.pubDate - b.pubDate);
  const isLongWindow = a.category === 'Sports' || a.category === 'Cricket' || b.category === 'Sports' || b.category === 'Cricket' || a.category === 'Politics' || b.category === 'Politics';
  const maxWindowMs = (isLongWindow ? 24 : 12) * 3600000;
  if (timeDiffMs > maxWindowMs) return null;
  if (!clCompatibleCategory(a.category, b.category)) return null;

  // Event subtype guard (preview / squad / reaction / liveblog vs result)
  if (a.subtype !== 'general' && b.subtype !== 'general' && a.subtype !== b.subtype) return null;
  // Number conflict guard
  if (clHasNumberConflict(a, b)) return null;
  // Disjoint place guard
  if (a.places.size > 0 && b.places.size > 0 && clIntersectionCount(a.places, b.places) === 0) return null;
  // Conflicting sports teams when both list 2+ teams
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

function clIsSyndicatedDuplicate(member, groupMembers) {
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

function applyCrossSourceClustering(items) {
  if (!Array.isArray(items) || items.length === 0) return items;

  const features = items.map((it, idx) => clExtractFeatures(it, idx));
  const docFreq = new Map();
  for (const f of features) {
    for (const tok of f.tokenSet) {
      docFreq.set(tok, (docFreq.get(tok) || 0) + 1);
    }
  }
  const maxCommonDf = Math.max(40, Math.floor(features.length * 0.12));

  // Primary selection order: valid recent pubDate, real image, summary quality, established publisher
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

  const clusters = [];
  const invertedIndex = new Map();

  for (const f of order) {
    if (f.pubDate <= 0) {
      clusters.push({ primary: f, members: [f], matchScores: new Map([[f.idx, 1]]) });
      continue;
    }

    const candidates = new Set();
    const rareTokens = [];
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
    // Anti-chain: only compare candidate against cluster primary/medoid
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
    const independentAccepted = [];
    const independentDisplay = [];
    const seenIndependentKeys = new Set();

    for (const m of members) {
      if (!clIsSyndicatedDuplicate(m, independentAccepted)) {
        independentAccepted.push(m);
        if (!seenIndependentKeys.has(m.normSource)) {
          seenIndependentKeys.add(m.normSource);
          independentDisplay.push(m.displaySource);
        }
      }
    }

    // Preserve any distinct publishers already merged by exact-title dedup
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

    // Confirmed multi-source cluster (2+ independent publishers)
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

const SH_SLOW_MS = 8000;
const SH_COOLDOWN_2_MS = 5 * 60 * 1000;
const SH_COOLDOWN_3_MS = 15 * 60 * 1000;
const SH_COOLDOWN_4_MS = 60 * 60 * 1000;
const sourceHealthMap = new Map();
const shItemFeedUrl = new WeakMap();
let shLastCheckedAt = null;

function shHashId(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fh-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

function shGetEntry(url) {
  let entry = sourceHealthMap.get(url);
  if (!entry) {
    const info = detectFeedCategoryAndSource(url);
    const hostname = getFeedHost(url);
    entry = {
      feedId: shHashId(url),
      source: info.defaultSource || hostname || 'Unknown',
      hostname: hostname || 'unknown',
      category: info.category || 'World',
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

function shGetCooldownDurationMs(failures) {
  if (failures <= 1) return 0;
  if (failures === 2) return SH_COOLDOWN_2_MS;
  if (failures === 3) return SH_COOLDOWN_3_MS;
  return SH_COOLDOWN_4_MS;
}

function shRecordFailure(url, status, latencyMs, explicitCooldownMs = 0, now = Date.now()) {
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
    feedCooldownUntil.set(url, entry.cooldownUntil);
  } else {
    entry.cooldownUntil = null;
    entry.healthStatus = 'down';
  }
  shLastCheckedAt = now;
  return entry;
}

function shRecordSuccess(url, status, latencyMs, freshCount, staleCount, missingImageCount, now = Date.now()) {
  const entry = shGetEntry(url);
  entry.lastAttemptAt = now;
  entry.lastSuccessAt = now;
  entry.consecutiveFailures = 0;
  entry.cooldownUntil = null;
  feedCooldownUntil.delete(url);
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

function shApplyDuplicateStats(dupByUrl, totalByUrl) {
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

function shBuildCategoryProbeSet(urls, now = Date.now()) {
  const byCategory = new Map();
  for (const url of urls) {
    const entry = shGetEntry(url);
    const cat = entry.category || 'World';
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat).push({ url, entry });
  }
  const probeSet = new Set();
  for (const list of byCategory.values()) {
    if (list.length === 0) continue;
    const hasEligible = list.some(({ url, entry }) => {
      const cd = Math.max(entry.cooldownUntil || 0, feedCooldownUntil.get(url) || 0);
      return cd <= now;
    });
    if (!hasEligible) {
      let oldest = list[0];
      let minCd = Math.max(oldest.entry.cooldownUntil || 0, feedCooldownUntil.get(oldest.url) || 0);
      for (let i = 1; i < list.length; i++) {
        const cd = Math.max(list[i].entry.cooldownUntil || 0, feedCooldownUntil.get(list[i].url) || 0);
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

function shShouldSkipFeed(url, now = Date.now(), probeSet = null) {
  if (probeSet && probeSet.has(url)) return false;
  const entry = sourceHealthMap.get(url);
  const cd = Math.max(entry?.cooldownUntil || 0, feedCooldownUntil.get(url) || 0);
  return cd > now;
}

function getSourceHealthSummary(urls = [], now = Date.now()) {
  let healthyFeeds = 0;
  let slowFeeds = 0;
  let staleFeeds = 0;
  let duplicateHeavyFeeds = 0;
  let downFeeds = 0;
  let cooldownFeeds = 0;
  const targetUrls = urls.length > 0 ? urls : Array.from(sourceHealthMap.keys());
  for (const url of targetUrls) {
    const entry = shGetEntry(url);
    const activeCd = Math.max(entry.cooldownUntil || 0, feedCooldownUntil.get(url) || 0);
    const status = activeCd > now ? 'cooldown' : entry.healthStatus;
    if (status === 'cooldown') cooldownFeeds += 1;
    else if (status === 'down') downFeeds += 1;
    else if (status === 'stale') staleFeeds += 1;
    else if (status === 'duplicate-heavy') duplicateHeavyFeeds += 1;
    else if (status === 'slow') slowFeeds += 1;
    else healthyFeeds += 1;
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
  };
}

async function fetchRssUrl(url, timeoutMs = FEED_TIMEOUT_MS, probeSet = null) {
  const now = Date.now();
  if (shShouldSkipFeed(url, now, probeSet)) {
    return getLastGoodFeed(url, now);
  }

  const host = getFeedHost(url);
  const startWait = Date.now();
  await acquireHostSlot(host);
  const waitedMs = Date.now() - startWait;
  const remainingTimeout = Math.max(400, timeoutMs - waitedMs);

  const reqStart = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remainingTimeout);
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
      },
      signal: controller.signal
    });
    clearTimeout(timer);
    const latencyMs = Date.now() - reqStart;
    if (resp.status === 429) {
      const cooldownMs = parseRetryAfterMs(resp.headers?.get?.('retry-after'));
      shRecordFailure(url, 429, latencyMs, cooldownMs, Date.now());
      console.warn(`[DWU24 RSS] Publisher rate-limited (${host}); cooling down.`);
      return getLastGoodFeed(url);
    }
    if (!resp.ok) {
      shRecordFailure(url, resp.status, latencyMs, 0, Date.now());
      return getLastGoodFeed(url);
    }
    const txt = await resp.text();
    const healthStats = { freshCount: 0, staleCount: 0, missingImageCount: 0 };
    const parsed = parseXmlFeed(txt, url, healthStats);
    if (parsed.length > 0 || healthStats.staleCount > 0) {
      shRecordSuccess(url, resp.status, latencyMs, healthStats.freshCount, healthStats.staleCount, healthStats.missingImageCount, Date.now());
    } else {
      shRecordFailure(url, resp.status, latencyMs, 0, Date.now());
    }
    if (parsed.length > 0) {
      setLastGoodFeed(url, parsed);
      return parsed;
    }
    return getLastGoodFeed(url);
  } catch {
    clearTimeout(timer);
    shRecordFailure(url, null, Date.now() - reqStart, 0, Date.now());
    return getLastGoodFeed(url);
  } finally {
    releaseHostSlot(host);
  }
}

async function fetchFeedsWithConcurrency(urls, concurrency = FEED_CONCURRENCY, perFeedTimeoutMs = FEED_TIMEOUT_MS, budgetMs = OVERALL_FETCH_BUDGET_MS) {
  const now = Date.now();
  const probeSet = shBuildCategoryProbeSet(urls, now);
  const deadlineAt = now + budgetMs;
  const results = new Array(urls.length).fill(null);
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= urls.length) break;
      const remaining = deadlineAt - Date.now();
      if (remaining < 400) break;
      const effectiveTimeout = Math.min(perFeedTimeoutMs, remaining);
      const url = urls[idx];
      const fetched = await fetchRssUrl(url, effectiveTimeout, probeSet).catch(() => getLastGoodFeed(url));
      if (Array.isArray(fetched)) {
        for (const it of fetched) {
          if (it && typeof it === 'object') shItemFeedUrl.set(it, url);
        }
      }
      results[idx] = fetched;
    }
  }

  const workerCount = Math.min(concurrency, urls.length);
  await Promise.allSettled(Array.from({ length: workerCount }, () => worker()));
  return results.flatMap((r) => (Array.isArray(r) ? r : []));
}

export async function getAllHomeNews(force = false) {
  const now = Date.now();
  if (!force && rssCache && now - rssCache.fetchedAt < RSS_TTL && rssCache.news.length >= 15) {
    return rssCache;
  }

  const raw = await fetchFeedsWithConcurrency(HOME_RSS_FEEDS);

  const unique = new Map();
  const linkToKey = new Map();
  const shDupByUrl = new Map();
  const shTotalByUrl = new Map();
  for (const item of raw) {
    const srcFeedUrl = shItemFeedUrl.get(item);
    if (srcFeedUrl) shTotalByUrl.set(srcFeedUrl, (shTotalByUrl.get(srcFeedUrl) || 0) + 1);
    const titleKey = normalizeHeadlineKey(item.title?.en || item.id) || item.id;
    const linkKey = normalizeLinkKey(item.link);
    const matchedKey = unique.has(titleKey) ? titleKey : (linkKey && linkToKey.get(linkKey)) || '';
    const prev = matchedKey ? unique.get(matchedKey) : null;
    if (!prev) {
      unique.set(titleKey, {
        ...item,
        primarySource: item.source || 'Verified Source',
        firstSeenAt: now,
        sourcesList: [item.source || 'Verified Source'],
        sourcesCount: 1
      });
      if (linkKey) linkToKey.set(linkKey, titleKey);
    } else {
      if (srcFeedUrl) shDupByUrl.set(srcFeedUrl, (shDupByUrl.get(srcFeedUrl) || 0) + 1);
      const merged = Array.from(new Set([...(prev.sourcesList || []), item.source].filter(Boolean)));
      const bestPubDate = Math.max(prev.pubDate || 0, item.pubDate || 0);
      unique.set(matchedKey, {
        ...prev,
        pubDate: bestPubDate,
        updatedDate: bestPubDate,
        hasValidDate: bestPubDate > 0,
        timeAgo: formatTimeAgo(bestPubDate),
        isNew: bestPubDate > 0 ? (now - bestPubDate < 3 * 3600000) : false,
        image: (!prev.isRealImage && item.isRealImage) ? item.image : prev.image,
        isRealImage: (!prev.isRealImage && item.isRealImage) ? true : prev.isRealImage,
        sourcesList: merged,
        sourcesCount: merged.length,
        source: merged.length > 1 ? `${merged.slice(0, 3).join(' + ')} (${merged.length})` : prev.source
      });
    }
  }
  shApplyDuplicateStats(shDupByUrl, shTotalByUrl);

  const sorted = Array.from(unique.values())
    .filter(it => !(Number(it.pubDate || 0) > 0 && (now - Number(it.pubDate) > MAX_LIVE_AGE_MS || Number(it.pubDate) > now + MAX_FUTURE_SKEW_MS)))
    .map(it => ({ ...it, ...computeSourceScore(it) }))
    .sort((a, b) => {
      const aValid = (a.pubDate || 0) > 0 ? 1 : 0;
      const bValid = (b.pubDate || 0) > 0 ? 1 : 0;
      if (bValid !== aValid) return bValid - aValid;
      return (b.pubDate || 0) - (a.pubDate || 0);
    });

  // Cap items per primary source so one outlet does not dominate homepage or crowd out World/categories
  const perSourceCount = new Map();
  const news = [];
  for (const it of sorted) {
    if (news.length >= MAX_POOL_ITEMS) break;
    const srcKey = String(it.primarySource || it.sourcesList?.[0] || it.source || 'verified').toLowerCase().trim();
    const count = perSourceCount.get(srcKey) || 0;
    if (count >= MAX_ITEMS_PER_SOURCE) continue;
    perSourceCount.set(srcKey, count + 1);
    const { primarySource: _ps, ...cleanItem } = it;
    news.push(cleanItem);
  }

  applyCrossSourceClustering(news);

  if (news.length === 0 && rssCache?.news?.length && now - rssCache.fetchedAt <= LAST_GOOD_CACHE_TTL_MS) {
    return { ...rssCache, showingCached: true };
  }

  const timeString = new Date(now).toLocaleTimeString();
  rssCache = {
    success: true,
    news,
    fetchedAt: now,
    nextFetchAt: now + 60 * 1000,
    total: news.length,
    newCount: 0,
    newItems: [],
    showingCached: false,
    stats: {
      World: { count: news.filter(n => n.category === 'World').length, lastTime: timeString },
      India: { count: news.filter(n => n.country === 'India').length, lastTime: timeString },
      Tech: { count: news.filter(n => n.category === 'Tech').length, lastTime: timeString },
      Economy: { count: news.filter(n => n.category === 'Economy').length, lastTime: timeString },
      Sports: { count: news.filter(n => n.category === 'Sports').length, lastTime: timeString },
      Maharashtra: { count: news.filter(n => n.isLocal).length, lastTime: timeString }
    },
    sourceHealth: getSourceHealthSummary(HOME_RSS_FEEDS, now)
  };
  return rssCache;
}

function itemMatchesPlace(item, term) {
  const clean = String(term || '').trim().toLowerCase();
  if (!clean || clean === 'all world' || clean === 'all') return true;
  const hay = `${item?.title?.en || ''} ${item?.summary?.en || ''} ${item?.country || ''} ${item?.source || ''}`.toLowerCase();
  if (clean === 'usa') return /\b(usa|u\.s\.|united states|america|washington|new york)\b/i.test(hay);
  if (clean === 'uk') return /\b(uk|u\.k\.|united kingdom|britain|london)\b/i.test(hay);
  if (clean === 'uae') return /\b(uae|dubai|abu dhabi|emirates)\b/i.test(hay);
  if (clean === 'india') return item?.country === 'India' || /\b(india|indian|delhi|mumbai|maharashtra|kolhapur|pune)\b/i.test(hay);
  if (clean.length <= 4) {
    const esc = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${esc}\\b`, 'i').test(hay);
  }
  return hay.includes(clean);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).end();
  }

  try {
    const qUrl = new URL(req.url || '/api/rss', 'https://dwu24.vercel.app');
    const qp = (k) => String(req.query?.[k] ?? qUrl.searchParams.get(k) ?? '').trim();
    const mode = qp('mode');
    const force = qp('force') === 'true';
    const place = qp('place');
    const country = qp('country');
    const state = qp('state');
    const district = qp('district');
    const taluka = qp('taluka');
    const village = qp('village');

    if (mode === 'local' || place) {
      const target = place || 'Khanapur';
      const cacheKey = `local:${target.toLowerCase()}`;
      const hit = localCache.get(cacheKey);
      if (hit && Date.now() - hit.ts < 15 * 60 * 1000) {
        res.setHeader('Cache-Control', 'public, s-maxage=120, stale-while-revalidate=300');
        return res.status(200).json(hit.payload);
      }
      const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(target)}&hl=en-IN&gl=IN&ceid=IN:en`;
      let items = await fetchRssUrl(rssUrl, FEED_TIMEOUT_MS);
      const matchedPlace = target;

      if (items.length === 0) {
        const home = await getAllHomeNews(false);
        items = home.news.filter(n => itemMatchesPlace(n, target));
      }
      items = items
        .filter(it => isValidNewsHeadline(it?.title?.en) && !isCommercialSpamItem(it?.title?.en, it?.summary?.en, it?.link, it?.source))
        .map(it => ({ ...it, isLocal: true, ...computeSourceScore(it) }));
      const noMatchMsg = items.length === 0 ? 'No verified news found for this search.' : '';
      const payload = {
        success: true,
        place: target,
        matchedPlace,
        fallbackToState: false,
        localNote: noMatchMsg,
        fallbackNote: noMatchMsg,
        total: items.length,
        fetchedAt: Date.now(),
        news: items
      };
      localCache.set(cacheKey, { ts: Date.now(), payload });
      res.setHeader('Cache-Control', 'public, s-maxage=120, stale-while-revalidate=300');
      return res.status(200).json(payload);
    }

    const data = await getAllHomeNews(force);
    const hasGeo = Boolean((country && country.toLowerCase() !== 'all world' && country.toLowerCase() !== 'all') || state || district || taluka || village);
    if (!hasGeo) {
      res.setHeader('Cache-Control', data.news?.length ? 'public, s-maxage=120, stale-while-revalidate=300' : 'no-store');
      return res.status(200).json(data);
    }

    const levels = [];
    if (village) levels.push({ level: 'village', place: village });
    if (taluka) levels.push({ level: 'taluka', place: taluka });
    if (district) levels.push({ level: 'district', place: district });
    if (state) levels.push({ level: 'state', place: state });
    if (country && country.toLowerCase() !== 'all world') levels.push({ level: 'country', place: country });

    const requested = levels[0];
    let pool = [...data.news];
    if (requested && requested.level !== 'country') {
      const exact = pool.filter(it => itemMatchesPlace(it, requested.place));
      if (exact.length < 2) {
        const localUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(requested.place)}&hl=en-IN&gl=IN&ceid=IN:en`;
        const extra = await fetchRssUrl(localUrl, FEED_TIMEOUT_MS);
        if (extra.length > 0) {
          pool = [...extra.map(it => ({ ...it, isLocal: true, ...computeSourceScore(it) })), ...pool];
        }
      }
    }

    let matchedNews = [];
    let matchedPlace = requested?.place || 'All World';
    let matchedLevel = requested?.level || 'world';
    for (const lvl of levels) {
      const hits = pool.filter(it => itemMatchesPlace(it, lvl.place));
      if (hits.length > 0) {
        matchedNews = hits;
        matchedPlace = lvl.place;
        matchedLevel = lvl.level;
        break;
      }
    }
    if (matchedNews.length === 0) {
      matchedNews = pool.slice(0, 25);
      matchedPlace = 'All World';
      matchedLevel = 'world';
    }

    const fallbackNote = (requested && matchedPlace.toLowerCase() !== requested.place.toLowerCase())
      ? `No News for ${requested.place} Yet - Showing ${matchedPlace} News`
      : '';

    res.setHeader('Cache-Control', matchedNews.length ? 'public, s-maxage=120, stale-while-revalidate=300' : 'no-store');
    return res.status(200).json({
      ...data,
      news: matchedNews,
      total: matchedNews.length,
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
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(500).json({ success: false, error: 'Failed to load news feed' });
  }
}
