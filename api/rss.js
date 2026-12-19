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

function parseFeedTimestamp(rawDateStr) {
  const s = String(rawDateStr || '').trim();
  if (!s) return 0;
  const ts = Date.parse(s);
  if (!Number.isFinite(ts) || ts < 946684800000 || ts > Date.now() + 24 * 3600000) return 0;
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

function parseXmlFeed(xmlText, feedUrl) {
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
    const imgInfo = extractImage(itemXml);
    const source = (defaultSource === 'Google News' && srcTag) ? srcTag : defaultSource;
    const country = detectCountryFromItem(title, cleanDesc, source);

    if (isValidNewsHeadline(title) && !isCommercialSpamItem(title, cleanDesc, `${link} ${srcDomainUrl}`, source)) {
      const id = `rss-${simpleHash(title + link)}`;
      items.push({
        id,
        title: { en: title, mr: title, hi: title, es: title, fr: title },
        summary: { en: summary, mr: summary, hi: summary, es: summary, fr: summary },
        fullStory: { en: cleanDesc, mr: cleanDesc, hi: cleanDesc, es: cleanDesc, fr: cleanDesc },
        aiOneLiner: { en: title, mr: title, hi: title, es: title, fr: title },
        whyItMatters: {},
        gkFact: '',
        timeline: [],
        category,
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
        sourceTag: category,
        isLocal,
        link,
        image: imgInfo.url,
        isRealImage: imgInfo.isReal
      });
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

async function fetchRssUrl(url, timeoutMs = FEED_TIMEOUT_MS) {
  const now = Date.now();
  const cooldownAt = feedCooldownUntil.get(url) || 0;
  if (cooldownAt > now) {
    return getLastGoodFeed(url, now);
  }

  const host = getFeedHost(url);
  const startWait = Date.now();
  await acquireHostSlot(host);
  const waitedMs = Date.now() - startWait;
  const remainingTimeout = Math.max(400, timeoutMs - waitedMs);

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
    if (resp.status === 429) {
      const cooldownMs = parseRetryAfterMs(resp.headers?.get?.('retry-after'));
      feedCooldownUntil.set(url, Date.now() + cooldownMs);
      console.warn(`[DWU24 RSS] Publisher rate-limited (${host}); cooling down.`);
      return getLastGoodFeed(url);
    }
    if (!resp.ok) {
      return getLastGoodFeed(url);
    }
    const txt = await resp.text();
    const parsed = parseXmlFeed(txt, url);
    if (parsed.length > 0) {
      setLastGoodFeed(url, parsed);
      return parsed;
    }
    return getLastGoodFeed(url);
  } catch {
    clearTimeout(timer);
    return getLastGoodFeed(url);
  } finally {
    releaseHostSlot(host);
  }
}

async function fetchFeedsWithConcurrency(urls, concurrency = FEED_CONCURRENCY, perFeedTimeoutMs = FEED_TIMEOUT_MS, budgetMs = OVERALL_FETCH_BUDGET_MS) {
  const deadlineAt = Date.now() + budgetMs;
  const results = new Array(urls.length).fill(null);
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= urls.length) break;
      const remaining = deadlineAt - Date.now();
      if (remaining < 400) break;
      const effectiveTimeout = Math.min(perFeedTimeoutMs, remaining);
      results[idx] = await fetchRssUrl(urls[idx], effectiveTimeout).catch(() => getLastGoodFeed(urls[idx]));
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
  for (const item of raw) {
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

  const sorted = Array.from(unique.values())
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
    }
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
