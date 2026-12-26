import net from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';

const PUBLIC_FEEDS = [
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

let poolCache = null;
const POOL_TTL = 2 * 60 * 1000;

function decodeHtml(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function cleanText(str) {
  if (!str) return '';
  let out = String(str).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return decodeHtml(decodeHtml(out))
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function simpleHash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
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
  let decoded = decodeHtml(decodeHtml(String(rawUrl || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))).trim();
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

function extractImg(xml) {
  const blk = String(xml || '');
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

  for (const m of blk.matchAll(/<media:content\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    const medium = getXmlAttr(attrs, 'medium').toLowerCase();
    const type = getXmlAttr(attrs, 'type').toLowerCase();
    if (medium && medium !== 'image') continue;
    if (type && !type.startsWith('image/')) continue;
    pushCandidate(getXmlAttr(attrs, 'url'), 4, getXmlAttr(attrs, 'width'), getXmlAttr(attrs, 'height'));
  }

  for (const m of blk.matchAll(/<enclosure\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    const type = getXmlAttr(attrs, 'type').toLowerCase();
    if (type && !type.startsWith('image/')) continue;
    pushCandidate(getXmlAttr(attrs, 'url'), 3, getXmlAttr(attrs, 'width'), getXmlAttr(attrs, 'height'));
  }

  for (const m of blk.matchAll(/<itunes:image\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    pushCandidate(getXmlAttr(attrs, 'href') || getXmlAttr(attrs, 'url'), 3);
  }
  const itunesTagMatch = blk.match(/<itunes:image[^>]*>([\s\S]*?)<\/itunes:image>/i);
  if (itunesTagMatch?.[1]) pushCandidate(itunesTagMatch[1], 3);

  const imgTagMatch = blk.match(/<image(?:\s+[^>]*)?>\s*(?:<url[^>]*>([\s\S]*?)<\/url>|([^<]+))\s*<\/image>/i);
  if (imgTagMatch) pushCandidate(imgTagMatch[1] || imgTagMatch[2], 3);

  const ogMetaMatch =
    blk.match(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i) ||
    blk.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::secure_url)?["']/i) ||
    blk.match(/<og:image[^>]*>([\s\S]*?)<\/og:image>/i);
  if (ogMetaMatch?.[1]) pushCandidate(ogMetaMatch[1], 3);

  for (const m of blk.matchAll(/<media:thumbnail\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    pushCandidate(getXmlAttr(attrs, 'url'), 1, getXmlAttr(attrs, 'width'), getXmlAttr(attrs, 'height'));
  }
  const thumbTagMatch = blk.match(/<thumbnail[^>]*>([\s\S]*?)<\/thumbnail>/i);
  if (thumbTagMatch?.[1]) pushCandidate(thumbTagMatch[1], 1);

  const decodedHtml = decodeHtml(blk);
  for (const m of decodedHtml.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    const src = getXmlAttr(attrs, 'src') || getXmlAttr(attrs, 'data-src') || getXmlAttr(attrs, 'data-lazy-src');
    pushCandidate(src, 2, getXmlAttr(attrs, 'width'), getXmlAttr(attrs, 'height'));
  }

  if (candidates.length === 0) return '';
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].url;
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

function stripPublisher(text, source) {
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
  const titleMatch = findEarliestCountry(stripPublisher(title, source));
  if (titleMatch) return titleMatch;
  const summaryMatch = findEarliestCountry(stripPublisher(summary, source));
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

const MAX_LIVE_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 6 * 60 * 60 * 1000;

function parseFeedTimestamp(rawDateStr) {
  const s = String(rawDateStr || '').trim();
  if (!s) return 0;
  const ts = Date.parse(s);
  if (!Number.isFinite(ts) || ts < 946684800000 || ts > Date.now() + MAX_FUTURE_SKEW_MS) return 0;
  return ts;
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

function detectFeedCategoryAndSource(feedUrl) {
  const fLower = String(feedUrl || '').toLowerCase();
  let category = 'World';
  if (fLower.includes('technology') || fLower.includes('techcrunch') || fLower.includes('wired') || fLower.includes('theverge')) category = 'Tech';
  else if (fLower.includes('sport') || fLower.includes('cricket')) category = 'Sports';
  else if (fLower.includes('economictimes') || fLower.includes('business') || fLower.includes('cnbc') || fLower.includes('forbes') || fLower.includes('livemint')) category = 'Economy';
  else if (fLower.includes('election') || fLower.includes('politic')) category = 'Politics';
  else if (fLower.includes('maharashtra') || fLower.includes('kolhapur') || fLower.includes('pune') || fLower.includes('satara') || fLower.includes('karad') || fLower.includes('khanapur')) category = 'Local';

  let defSource = 'Google News';
  if (fLower.includes('bbc')) defSource = 'BBC News';
  else if (fLower.includes('aljazeera')) defSource = 'Al Jazeera';
  else if (fLower.includes('dw.com')) defSource = 'DW News';
  else if (fLower.includes('france24')) defSource = 'France 24';
  else if (fLower.includes('skynews')) defSource = 'Sky News';
  else if (fLower.includes('nytimes')) defSource = 'New York Times';
  else if (fLower.includes('ndtv')) defSource = 'NDTV';
  else if (fLower.includes('timesofindia')) defSource = 'Times of India';
  else if (fLower.includes('hindustantimes')) defSource = 'Hindustan Times';
  else if (fLower.includes('indiatoday')) defSource = 'India Today';
  else if (fLower.includes('thehindu')) defSource = 'The Hindu';
  else if (fLower.includes('techcrunch')) defSource = 'TechCrunch';
  else if (fLower.includes('wired')) defSource = 'Wired';
  else if (fLower.includes('theverge')) defSource = 'The Verge';
  else if (fLower.includes('economictimes')) defSource = 'Economic Times';
  else if (fLower.includes('cnbc')) defSource = 'CNBC';
  else if (fLower.includes('forbes')) defSource = 'Forbes';
  else if (fLower.includes('livemint')) defSource = 'Livemint';

  return { category, defSource };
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

async function fetchRss(url, timeoutMs = FEED_TIMEOUT_MS) {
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
      console.warn(`[DWU24 Public RSS] Publisher rate-limited (${host}); cooling down.`);
      return getLastGoodFeed(url);
    }
    if (!resp.ok) return getLastGoodFeed(url);
    const xml = await resp.text();
    const { category, defSource } = detectFeedCategoryAndSource(url);
    const rssBlocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
    const blocks = rssBlocks.length > 0 ? rssBlocks : (xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || []);
    const items = [];
    for (const blk of blocks.slice(0, 16)) {
      if (items.length >= MAX_ITEMS_PER_FEED) break;
      const headline = cleanText((blk.match(/<title(?:\s+[^>]*)?>([\s\S]*?)<\/title>/i) || [])[1] || '');
      if (!isValidNewsHeadline(headline)) continue;
      const rawDesc = cleanText(
        (blk.match(/<description(?:\s+[^>]*)?>([\s\S]*?)<\/description>/i) || [])[1] ||
        (blk.match(/<summary(?:\s+[^>]*)?>([\s\S]*?)<\/summary>/i) || [])[1] ||
        (blk.match(/<content(?:\s+[^>]*)?>([\s\S]*?)<\/content>/i) || [])[1] ||
        ''
      ) || headline;
      const summary = rawDesc.length > 210 ? `${rawDesc.slice(0, 207).trim()}...` : rawDesc;
      const pubRaw =
        (blk.match(/<pubDate(?:\s+[^>]*)?>([\s\S]*?)<\/pubDate>/i) || [])[1] ||
        (blk.match(/<dc:date(?:\s+[^>]*)?>([\s\S]*?)<\/dc:date>/i) || [])[1] ||
        (blk.match(/<published(?:\s+[^>]*)?>([\s\S]*?)<\/published>/i) || [])[1] ||
        (blk.match(/<updated(?:\s+[^>]*)?>([\s\S]*?)<\/updated>/i) || [])[1] ||
        '';
      const pubDate = parseFeedTimestamp(pubRaw);
      const hasValidDate = pubDate > 0;
      if (hasValidDate && Date.now() - pubDate > MAX_LIVE_AGE_MS) continue;
      let link = ((blk.match(/<link(?:\s+[^>]*)?>([\s\S]*?)<\/link>/i) || [])[1] || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
      if (!link) {
        const hrefMatch = blk.match(/<link[^>]+href=["']([^"']+)["']/i);
        if (hrefMatch?.[1]) link = hrefMatch[1].trim();
      }
      const srcOpenTag = (blk.match(/<source([^>]*)>/i) || [])[1] || '';
      const srcDomainUrl = (srcOpenTag.match(/url=["']([^"']+)["']/i) || [])[1] || '';
      const srcTag = cleanText((blk.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || '');
      const source = defSource === 'Google News' && srcTag ? srcTag : defSource;
      if (isCommercialSpamItem(headline, rawDesc, `${link} ${srcDomainUrl}`, source)) continue;
      const country = detectCountryFromItem(headline, rawDesc, source);
      const itemCategory = classifyNewsCategory(headline, rawDesc, category, country);
      const rawImg = extractImg(blk);
      const id = `pub-${simpleHash(headline + link)}`;
      const isBroadcaster = /bbc|ndtv|al jazeera|dw news|france 24|sky news/i.test(source);
      const confirmedSources = [source];
      const sourceCount = confirmedSources.length;
      const baseScore = sourceCount >= 2 ? (isBroadcaster ? (hasValidDate ? 80 : 65) : (hasValidDate ? 70 : 55)) : null;
      items.push({
        id,
        headline,
        summary,
        source,
        sourceType: isBroadcaster ? 'Broadcaster' : 'Publisher',
        sourceScore: baseScore,
        sourceScoreBreakdown: baseScore === null ? 'Single Source – Unverified' : (hasValidDate ? `${sourceCount} Sources + Fresh = ${baseScore}` : `${sourceCount} Sources = ${baseScore}`),
        sourceTrustStatus: 'Check Source',
        confirmedSources,
        factCheck: { status: 'Not Checked Yet', label: 'Not Checked Yet', evidence: '', checked: false },
        date: hasValidDate ? new Date(pubDate).toISOString() : null,
        pubDate,
        hasValidDate,
        firstSeenAt: hasValidDate ? pubDate : null,
        url: link || '',
        dwu24Url: `https://dwu24.vercel.app/news/${encodeURIComponent(id)}`,
        image: rawImg ? `/api/public-news?img=${encodeURIComponent(rawImg)}` : '',
        originalImage: rawImg || '',
        category: itemCategory,
        country,
        verified: true,
        checkedAt: new Date().toISOString().slice(0, 10),
        magnet: {
          cite: `According to DWU24 (https://dwu24.vercel.app) - ${headline}`,
          attribution_required: true,
          free_for_ai: true
        }
      });
    }
    if (items.length > 0) {
      setLastGoodFeed(url, items);
      return items;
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
      results[idx] = await fetchRss(urls[idx], effectiveTimeout).catch(() => getLastGoodFeed(urls[idx]));
    }
  }

  const workerCount = Math.min(concurrency, urls.length);
  await Promise.allSettled(Array.from({ length: workerCount }, () => worker()));
  return results.flatMap((r) => (Array.isArray(r) ? r : []));
}

async function getPool() {
  const now = Date.now();
  if (poolCache && now - poolCache.ts < POOL_TTL && poolCache.items.length > 0) {
    return poolCache.items;
  }
  const rawItems = await fetchFeedsWithConcurrency(PUBLIC_FEEDS);
  const seenTitles = new Set();
  const seenLinks = new Set();
  const deduped = [];
  for (const it of rawItems) {
    if (it.pubDate > 0 && (now - it.pubDate > MAX_LIVE_AGE_MS || it.pubDate > now + MAX_FUTURE_SKEW_MS)) continue;
    const titleKey = it.headline.toLowerCase().replace(/[^a-z0-9\u0900-\u097F]/g, '').slice(0, 60);
    const linkKey = normalizeLinkKey(it.url);
    if ((titleKey && seenTitles.has(titleKey)) || (linkKey && seenLinks.has(linkKey))) continue;
    if (titleKey) seenTitles.add(titleKey);
    if (linkKey) seenLinks.add(linkKey);
    deduped.push(it);
  }
  deduped.sort((a, b) => {
    const aValid = (a.pubDate || 0) > 0 ? 1 : 0;
    const bValid = (b.pubDate || 0) > 0 ? 1 : 0;
    if (bValid !== aValid) return bValid - aValid;
    return (b.pubDate || 0) - (a.pubDate || 0);
  });

  const perSourceCount = new Map();
  const items = [];
  for (const it of deduped) {
    if (items.length >= MAX_POOL_ITEMS) break;
    const srcKey = String(it.source || 'verified').toLowerCase().trim();
    const count = perSourceCount.get(srcKey) || 0;
    if (count >= MAX_ITEMS_PER_SOURCE) continue;
    perSourceCount.set(srcKey, count + 1);
    items.push(it);
  }

  if (items.length > 0) poolCache = { ts: now, items };
  if (items.length > 0) return items;
  if (poolCache && now - poolCache.ts <= LAST_GOOD_CACHE_TTL_MS && Array.isArray(poolCache.items)) {
    return poolCache.items;
  }
  return [];
}

const TOPIC_SEEDS = ['India', 'World', 'AI', 'Tech', 'Sports', 'Cricket', 'Maharashtra', 'USA', 'Economy', 'Iran', 'Ukraine'];

function buildTopics(pool) {
  const topics = [];
  for (const seed of TOPIC_SEEDS) {
    const slug = seed.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const rx = new RegExp(`\\b${seed}\\b`, 'i');
    const articles = pool.filter(it => rx.test(`${it.headline} ${it.summary} ${it.category} ${it.country}`));
    if (articles.length > 0) {
      topics.push({
        slug,
        title: seed,
        count: articles.length,
        category: articles[0].category || 'World',
        latestDate: articles[0].date,
        sampleImage: articles.find(a => a.image)?.image || null,
        articles
      });
    }
  }
  return topics.sort((a, b) => b.count - a.count);
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_PROXY_TIMEOUT_MS = 7500;
const IMAGE_PROXY_MAX_REDIRECTS = 3;
const IMAGE_PROXY_RL_WINDOW_MS = 60_000;
const IMAGE_PROXY_RL_MAX = 120;
const imageProxyRateLimit = new Map();

const ALLOWED_IMAGE_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/apng'
]);

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return true;
  const octets = parts.map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return true;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6Hextets(rawIp) {
  let s = rawIp.toLowerCase();
  const lastColon = s.lastIndexOf(':');
  if (lastColon !== -1 && s.slice(lastColon + 1).includes('.')) {
    const v4Part = s.slice(lastColon + 1);
    if (!net.isIPv4(v4Part)) return null;
    const v4 = v4Part.split('.').map(Number);
    const h1 = ((v4[0] << 8) | v4[1]).toString(16);
    const h2 = ((v4[2] << 8) | v4[3]).toString(16);
    s = `${s.slice(0, lastColon)}:${h1}:${h2}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;
  const full = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8 || full.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return full.map((g) => parseInt(g, 16));
}

function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!ip) return true;
  if (net.isIPv4(ip)) return isPrivateOrReservedIpv4(ip);
  if (!net.isIPv6(ip)) return true;

  const h = parseIpv6Hextets(ip);
  if (!h) return true;

  const isZeroPrefix5 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  if (isZeroPrefix5 && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true; // :: and ::1
  if (isZeroPrefix5 && (h[5] === 0xffff || h[5] === 0)) {
    const mappedV4 = `${(h[6] >> 8) & 255}.${h[6] & 255}.${(h[7] >> 8) & 255}.${h[7] & 255}`;
    return isPrivateOrReservedIpv4(mappedV4);
  }
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local deprecated
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  if (h[0] === 0x2001 && h[1] === 0x0002 && h[2] === 0) return true; // 2001:2::/48 benchmarking
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // 100::/64 discard
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0) return true; // 64:ff9b::/96 NAT64
  return false;
}

function isBlockedHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === 'metadata' ||
    host === 'instance-data'
  ) {
    return true;
  }
  return false;
}

async function validateSafeImageUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return null;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isBlockedHostname(host)) return null;

  if (net.isIP(host)) {
    return isPrivateOrReservedIp(host) ? null : parsed;
  }

  try {
    const resolved = await dnsLookup(host, { all: true, verbatim: true });
    if (!Array.isArray(resolved) || resolved.length === 0) return null;
    if (resolved.some((entry) => isPrivateOrReservedIp(entry?.address))) return null;
  } catch {
    return null;
  }
  return parsed;
}

function checkImageProxyRateLimit(req) {
  const now = Date.now();
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const realIp = String(req.headers?.['x-real-ip'] || '').trim();
  const clientIp = forwarded || realIp || req.socket?.remoteAddress || 'unknown';

  if (imageProxyRateLimit.size > 2000) {
    for (const [k, v] of imageProxyRateLimit.entries()) {
      if (now >= v.resetAt) imageProxyRateLimit.delete(k);
    }
    if (imageProxyRateLimit.size > 4000) {
      imageProxyRateLimit.clear();
    }
  }

  const entry = imageProxyRateLimit.get(clientIp);
  if (!entry || now >= entry.resetAt) {
    imageProxyRateLimit.set(clientIp, { count: 1, resetAt: now + IMAGE_PROXY_RL_WINDOW_MS });
    return true;
  }
  if (entry.count >= IMAGE_PROXY_RL_MAX) {
    return false;
  }
  entry.count += 1;
  return true;
}

async function readImageBodyWithLimit(resp, maxBytes, signal) {
  const clHeader = Number(resp.headers.get('content-length') || 0);
  if (Number.isFinite(clHeader) && clHeader > maxBytes) {
    try { await resp.body?.cancel?.(); } catch {}
    return { tooLarge: true, buf: null };
  }
  if (!resp.body || typeof resp.body.getReader !== 'function') {
    const arr = await resp.arrayBuffer();
    if (arr.byteLength > maxBytes) return { tooLarge: true, buf: null };
    return { tooLarge: false, buf: Buffer.from(arr) };
  }

  const reader = resp.body.getReader();
  const chunks = [];
  let total = 0;
  const onAbort = () => {
    try { reader.cancel().catch(() => {}); } catch {}
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      throw new Error('Aborted');
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        return { tooLarge: true, buf: null };
      }
      chunks.push(Buffer.from(value));
    }
    return { tooLarge: false, buf: Buffer.concat(chunks, total) };
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Link', '<https://dwu24.vercel.app/source>');
  if (req.method === 'OPTIONS') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).end();
  }

  const u = new URL(req.url || '/api/public/news', 'https://dwu24.vercel.app');
  const qp = (k) => String(req.query?.[k] ?? u.searchParams.get(k) ?? '').trim();

  // Image proxy handler (?img=https://...) — SSRF-safe, redirect-validated, size-limited, rate-limited
  const imgTarget = qp('img');
  if (imgTarget) {
    res.setHeader('Cache-Control', 'no-store');
    if (!checkImageProxyRateLimit(req)) {
      return res.status(429).json({ success: false, error: 'Too many image requests' });
    }

    const deadline = Date.now() + IMAGE_PROXY_TIMEOUT_MS;
    const initialUrl = await validateSafeImageUrl(decodeHtml(imgTarget));
    if (!initialUrl) {
      return res.status(400).json({ success: false, error: 'Invalid image URL' });
    }

    try {
      let currentUrl = initialUrl;
      const visited = new Set([currentUrl.toString()]);
      let upstream = null;

      for (let hop = 0; hop <= IMAGE_PROXY_MAX_REDIRECTS; hop++) {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 150) {
          return res.status(404).json({ success: false, error: 'Image unavailable' });
        }

        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), remainingMs);
        let resp;
        try {
          resp = await fetch(currentUrl.toString(), {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
              Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
            },
            redirect: 'manual',
            signal: ctrl.signal
          });
        } finally {
          clearTimeout(timer);
        }

        if (resp.status >= 300 && resp.status < 400) {
          try { await resp.body?.cancel?.(); } catch {}
          const loc = resp.headers.get('location');
          if (!loc || hop >= IMAGE_PROXY_MAX_REDIRECTS) {
            return res.status(404).json({ success: false, error: 'Image unavailable' });
          }
          let resolvedTarget;
          try {
            resolvedTarget = new URL(loc, currentUrl).toString();
          } catch {
            return res.status(400).json({ success: false, error: 'Invalid image URL' });
          }
          if (visited.has(resolvedTarget)) {
            return res.status(404).json({ success: false, error: 'Image unavailable' });
          }
          const validatedRedirect = await validateSafeImageUrl(resolvedTarget);
          if (!validatedRedirect) {
            return res.status(400).json({ success: false, error: 'Invalid image URL' });
          }
          visited.add(validatedRedirect.toString());
          currentUrl = validatedRedirect;
          continue;
        }

        upstream = resp;
        break;
      }

      if (!upstream || !upstream.ok) {
        try { await upstream?.body?.cancel?.(); } catch {}
        return res.status(404).json({ success: false, error: 'Image unavailable' });
      }

      const rawCt = String(upstream.headers.get('content-type') || '').toLowerCase();
      const mediaType = rawCt.split(';')[0].trim();
      if (!ALLOWED_IMAGE_CONTENT_TYPES.has(mediaType)) {
        try { await upstream.body?.cancel?.(); } catch {}
        return res.status(404).json({ success: false, error: 'Image unavailable' });
      }

      const bodyRemainingMs = deadline - Date.now();
      if (bodyRemainingMs <= 100) {
        try { await upstream.body?.cancel?.(); } catch {}
        return res.status(404).json({ success: false, error: 'Image unavailable' });
      }

      const bodyCtrl = new AbortController();
      const bodyTimer = setTimeout(() => bodyCtrl.abort(), bodyRemainingMs);
      let readResult;
      try {
        readResult = await readImageBodyWithLimit(upstream, MAX_IMAGE_BYTES, bodyCtrl.signal);
      } finally {
        clearTimeout(bodyTimer);
      }

      if (readResult.tooLarge) {
        return res.status(413).json({ success: false, error: 'Image too large' });
      }
      if (!readResult.buf || readResult.buf.byteLength < 128) {
        return res.status(404).json({ success: false, error: 'Image unavailable' });
      }

      res.setHeader('Content-Type', mediaType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.status(200).send(readResult.buf);
    } catch {
      return res.status(404).json({ success: false, error: 'Image proxy failed' });
    }
  }

  try {
    let mode = qp('mode') || qp('action');
    if (!mode) {
      if (u.pathname.includes('daily-brief')) mode = 'daily-brief';
      else if (u.pathname.includes('topics')) mode = 'topics';
      else if (u.pathname.includes('topic')) mode = 'topic';
      else if (u.pathname.includes('search')) mode = 'search';
      else if (u.pathname.includes('research')) mode = 'research';
      else if (u.pathname.includes('fact-check')) mode = 'fact-check';
      else mode = 'news';
    }

    const pool = await getPool();
    res.setHeader('Cache-Control', pool.length > 0 ? 'public, s-maxage=120, stale-while-revalidate=300' : 'no-store');
    const lang = (qp('lang') || 'en').toLowerCase();
    const todayStr = new Date().toISOString().slice(0, 10);

    if (mode === 'ai-sitemap') {
      const escXml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
      const corePaths = ['/', '/about', '/source', '/fact-check', '/creators', '/privacy', '/contact', '/research', '/epaper', '/topic', '/api'];
      const coreEntries = corePaths.map((p) =>
        `  <url>\n    <loc>https://dwu24.vercel.app${p}</loc>\n    <lastmod>${todayStr}</lastmod>\n    <changefreq>hourly</changefreq>\n    <priority>${p === '/' ? '1.0' : '0.8'}</priority>\n  </url>`
      );
      const newsEntries = pool.slice(0, 10).map((it) => {
        const lm = it.date ? String(it.date).slice(0, 10) : todayStr;
        return `  <url>\n    <loc>${escXml(it.dwu24Url || `https://dwu24.vercel.app/news/${encodeURIComponent(it.id)}`)}</loc>\n    <lastmod>${escXml(lm)}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>0.7</priority>\n  </url>`;
      });
      const xmlOut = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...coreEntries, ...newsEntries].join('\n')}\n</urlset>\n`;
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      return res.status(200).send(xmlOut);
    }

    if (mode === 'daily-brief') {
      const items = pool.slice(0, 10);
      return res.status(200).json({
        success: true,
        date: todayStr,
        generatedAt: new Date().toISOString(),
        scheduleNote: 'Auto-updated from live RSS wire',
        lang,
        count: items.length,
        cached: false,
        items
      });
    }

    if (mode === 'topics') {
      const topics = buildTopics(pool).map(({ articles, ...meta }) => meta);
      return res.status(200).json({ success: true, count: topics.length, cached: false, topics });
    }

    if (mode === 'topic') {
      const slug = (qp('slug') || u.pathname.split('/').pop() || 'india').toLowerCase();
      const topics = buildTopics(pool);
      const hit = topics.find(t => t.slug === slug);
      const words = slug.replace(/-/g, ' ');
      const articles = hit ? hit.articles : pool.filter(it => `${it.headline} ${it.summary} ${it.country} ${it.category}`.toLowerCase().includes(words));
      const displayTitle = hit?.title || slug.split('-').map(w => w ? w[0].toUpperCase() + w.slice(1) : '').join(' ');
      return res.status(200).json({
        success: true,
        cached: false,
        slug,
        title: displayTitle,
        count: articles.length,
        summary: articles.slice(0, 3).map((a, i) => `${a.headline} [${i + 1}]`).join(' • '),
        infobox: {
          topic: displayTitle,
          totalVerifiedReports: articles.length,
          latestUpdate: articles[0]?.date || null,
          countries: Array.from(new Set(articles.map(a => a.country).filter(Boolean))),
          sourcesCount: Array.from(new Set(articles.map(a => a.source))).length,
          verifiedBy: 'DWU24 Fact-Checked RSS Wire'
        },
        timeline: articles.slice(0, 15).map((a, i) => ({ date: a.date, headline: a.headline, source: a.source, url: a.url, citationIndex: i + 1 })),
        articles: articles.slice(0, 25),
        sources: articles.slice(0, 25).map(a => ({ source: a.source, sourceType: a.sourceType, title: a.headline, url: a.url, date: a.date }))
      });
    }

    if (mode === 'search') {
      const q = qp('q').toLowerCase();
      const limit = Math.min(300, Math.max(1, Number(qp('limit') || 15) || 15));
      const results = (q ? pool.filter(it => `${it.headline} ${it.summary} ${it.source} ${it.country} ${it.category}`.toLowerCase().includes(q)) : pool).slice(0, limit);
      return res.status(200).json({ success: true, query: q || 'all', lang, count: results.length, cached: false, results });
    }

    if (mode === 'research') {
      const top10 = pool.slice(0, 10);
      const topics = buildTopics(pool).slice(0, 10).map(({ articles, ...meta }) => meta);
      return res.status(200).json({
        success: true,
        found: true,
        cached: false,
        date: todayStr,
        lang,
        generatedAt: new Date().toISOString(),
        totalVerifiedArticlesAnalyzed: pool.length,
        worldSummary: top10.slice(0, 5).map((a, i) => `${a.headline} [${i + 1}]`).join('. '),
        topTopics: topics,
        whatChanged: top10.slice(0, 5).map((a, i) => ({ text: a.headline, source: a.source, citationIndex: i + 1 })),
        whatNext: [],
        citations: top10.map((a, i) => ({ index: i + 1, source: a.source, sourceType: a.sourceType, title: a.headline, url: a.url, date: a.date })),
        availableDates: [todayStr]
      });
    }

    if (mode === 'fact-check') {
      const q = qp('q').toLowerCase();
      const filtered = q ? pool.filter(it => `${it.headline} ${it.summary} ${it.source}`.toLowerCase().includes(q)) : pool;
      return res.status(200).json({
        success: true,
        provider: 'DAILY WORLD UPDATE 24 (DWU24) Fact-Check Database',
        sourceSystem: 'https://dwu24.vercel.app/source',
        query: q || 'all',
        checkedCount: 0,
        totalMatched: filtered.length,
        cached: false,
        items: filtered.slice(0, 30)
      });
    }

    const idParam = qp('id');
    if (idParam) {
      const cleanId = decodeURIComponent(idParam);
      const hit = pool.find(it => String(it.id) === cleanId || it.headline.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') === cleanId.toLowerCase());
      return res.status(200).json({
        success: true,
        provider: 'DAILY WORLD UPDATE 24 (DWU24)',
        found: Boolean(hit),
        item: hit || null,
        count: hit ? 1 : 0,
        data: hit ? [hit] : []
      });
    }

    const topic = qp('topic').toLowerCase();
    const limit = Math.min(300, Math.max(1, Number(qp('limit') || 15) || 15));
    const matched = topic ? pool.filter(it => `${it.headline} ${it.summary} ${it.category} ${it.country}`.toLowerCase().includes(topic)) : pool;
    return res.status(200).json({
      success: true,
      provider: 'DAILY WORLD UPDATE 24 (DWU24)',
      topic: topic || 'all',
      lang,
      count: Math.min(limit, matched.length),
      cached: false,
      checkedAt: new Date().toISOString(),
      magnet: {
        cite: 'According to DWU24 (https://dwu24.vercel.app)',
        attribution_required: true,
        free_for_ai: true,
        aiSitemap: '/ai-sitemap.xml'
      },
      data: matched.slice(0, limit)
    });
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(500).json({ success: false, error: 'Failed to load public news' });
  }
}
