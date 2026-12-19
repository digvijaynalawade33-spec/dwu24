const HOME_RSS_FEEDS = [
  'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=India+News&hl=en-IN&gl=IN&ceid=IN:en',
  'https://news.google.com/rss/search?q=Maharashtra+OR+Pune+OR+Mumbai+OR+Kolhapur&hl=en-IN&gl=IN&ceid=IN:en',
  'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/headlines/section/topic/SPORTS?hl=en&gl=US&ceid=US:en',
  'https://feeds.bbci.co.uk/news/world/rss.xml',
  'https://feeds.bbci.co.uk/news/technology/rss.xml',
  'https://feeds.bbci.co.uk/sport/rss.xml',
  'https://feeds.feedburner.com/ndtvnews-topstories',
  'https://timesofindia.indiatimes.com/rssfeedstopstories.cms'
];

let rssCache = null;
const RSS_TTL = 60 * 1000;
const localCache = new Map();
const ogCache = new Map();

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

function extractImage(itemXml) {
  const m1 = itemXml.match(/<media:content[^>]+url=["']([^"']+)["']/i);
  if (m1?.[1]?.startsWith('http')) return { url: m1[1].trim(), isReal: true };
  const m2 = itemXml.match(/<media:thumbnail[^>]+url=["']([^"']+)["']/i);
  if (m2?.[1]?.startsWith('http')) return { url: m2[1].trim(), isReal: true };
  const m3 = itemXml.match(/<enclosure[^>]+url=["']([^"']+)["']/i);
  if (m3?.[1]?.startsWith('http')) return { url: m3[1].trim(), isReal: true };
  const rawHtml = decodeHtmlEntities(itemXml);
  const m4 = rawHtml.match(/<img[^>]+src=["']([^"']+)["']/i);
  if (m4?.[1]?.startsWith('http')) return { url: m4[1].trim(), isReal: true };
  return { url: '', isReal: false };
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

function computeSourceScore(item) {
  const sources = Array.isArray(item.sourcesList) && item.sourcesList.length > 0 ? item.sourcesList : [item.source || 'Verified Source'];
  const count = sources.length;
  const txt = sources.join(' ').toLowerCase();
  const sourcesPts = count >= 4 ? 30 : count === 3 ? 25 : count === 2 ? 20 : 10;
  const ageH = Math.max(0, (Date.now() - (item.pubDate || Date.now())) / 3600000);
  const freshPts = ageH <= 6 ? 20 : ageH <= 24 ? 15 : ageH <= 48 ? 10 : 5;
  let offPts = 10;
  let offLabel = '';
  if (/(reuters|ap news|afp|pti|ani|pib|gov|ministry|uscis|nasa|isro|rbi|court|official)/i.test(txt)) {
    offPts = 30;
    offLabel = 'Official';
  } else if (/(bbc|al jazeera|dw|france 24|ndtv|times of india|the hindu|hindustan times|india today|indian express|cnbc|techcrunch|wired|verge|forbes|livemint|economic times)/i.test(txt)) {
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

function parseXmlFeed(xmlText, feedUrl) {
  const items = [];
  const fLower = feedUrl.toLowerCase();
  let category = 'World';
  if (fLower.includes('technology') || fLower.includes('tech')) category = 'Tech';
  else if (fLower.includes('sport') || fLower.includes('cricket')) category = 'Sports';
  else if (fLower.includes('maharashtra') || fLower.includes('kolhapur') || fLower.includes('pune')) category = 'Local';

  const isLocal = category === 'Local';
  let defaultSource = 'Google News';
  if (fLower.includes('bbc')) defaultSource = 'BBC News';
  else if (fLower.includes('ndtv')) defaultSource = 'NDTV';
  else if (fLower.includes('timesofindia')) defaultSource = 'Times of India';

  const blocks = xmlText.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  for (const itemXml of blocks.slice(0, 14)) {
    const rawTitle = (itemXml.match(/<title[\s>]([\s\S]*?)<\/title>/i) || [])[1] || '';
    const rawDesc = (itemXml.match(/<description[\s>]([\s\S]*?)<\/description>/i) || [])[1] || '';
    const rawPub = (itemXml.match(/<pubDate[\s>]([\s\S]*?)<\/pubDate>/i) || [])[1] || '';
    const rawLink = (itemXml.match(/<link[\s>]([\s\S]*?)<\/link>/i) || [])[1] || '';
    const srcOpenTag = (itemXml.match(/<source([^>]*)>/i) || [])[1] || '';
    const srcDomainUrl = (srcOpenTag.match(/url=["']([^"']+)["']/i) || [])[1] || '';
    const srcTag = cleanXmlText((itemXml.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || '');
    const title = cleanXmlText(rawTitle);
    const cleanDesc = cleanXmlText(rawDesc) || title;
    const summary = cleanDesc.length > 210 ? `${cleanDesc.slice(0, 207).trim()}...` : cleanDesc;
    const link = rawLink.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() || '#';
    const pubDate = rawPub ? (new Date(rawPub).getTime() || Date.now()) : Date.now();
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
        timeAgo: 'Just now',
        pubDate,
        updatedDate: pubDate,
        source,
        readTime: '3 min read',
        isNew: Date.now() - pubDate < 3 * 3600000,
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

async function fetchRssUrl(url, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; DWU24Bot/2.0; +https://dwu24.vercel.app)',
        Accept: 'application/rss+xml, application/xml, text/xml, */*'
      },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const txt = await resp.text();
    return parseXmlFeed(txt, url);
  } catch {
    clearTimeout(timer);
    return [];
  }
}

async function enrichOgImages(items, limit = 12) {
  const candidates = items
    .filter(it => (!it.image || !it.isRealImage) && it.link && it.link !== '#' && !it.link.includes('news.google.com/rss/'))
    .slice(0, limit);
  if (candidates.length === 0) return;

  await Promise.allSettled(
    candidates.map(async (it) => {
      const cached = ogCache.get(it.link);
      if (cached && Date.now() - cached.ts < 3600000) {
        if (cached.url) {
          it.image = cached.url;
          it.isRealImage = true;
        }
        return;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1800);
      try {
        const resp = await fetch(it.link, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DWU24Bot/2.0)', Accept: 'text/html' },
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!resp.ok) {
          ogCache.set(it.link, { url: '', ts: Date.now() });
          return;
        }
        const html = (await resp.text()).slice(0, 50000);
        const m =
          html.match(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i) ||
          html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::secure_url)?["']/i) ||
          html.match(/<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i);
        let url = m?.[1]?.trim() || '';
        if (url && !url.startsWith('http')) url = '';
        if (url && /(googleusercontent\.com|gstatic\.com|google\.com\/images|favicon|logo-default)/i.test(url)) url = '';
        ogCache.set(it.link, { url, ts: Date.now() });
        if (url) {
          it.image = url;
          it.isRealImage = true;
        }
      } catch {
        clearTimeout(timer);
        ogCache.set(it.link, { url: '', ts: Date.now() });
      }
    })
  );
}

export async function getAllHomeNews(force = false) {
  const now = Date.now();
  if (!force && rssCache && now - rssCache.fetchedAt < RSS_TTL && rssCache.news.length >= 15) {
    return rssCache;
  }

  const results = await Promise.allSettled(HOME_RSS_FEEDS.map(u => fetchRssUrl(u, 4500)));
  const raw = [];
  for (const r of results) {
    if (r.status === 'fulfilled' && Array.isArray(r.value)) raw.push(...r.value);
  }

  const unique = new Map();
  for (const item of raw) {
    const key = normalizeHeadlineKey(item.title?.en || item.id) || item.id;
    const prev = unique.get(key);
    if (!prev) {
      unique.set(key, {
        ...item,
        firstSeenAt: now,
        sourcesList: [item.source || 'Verified Source'],
        sourcesCount: 1
      });
    } else {
      const merged = Array.from(new Set([...(prev.sourcesList || []), item.source].filter(Boolean)));
      unique.set(key, {
        ...prev,
        pubDate: Math.max(prev.pubDate || 0, item.pubDate || 0),
        image: (!prev.isRealImage && item.isRealImage) ? item.image : prev.image,
        isRealImage: (!prev.isRealImage && item.isRealImage) ? true : prev.isRealImage,
        sourcesList: merged,
        sourcesCount: merged.length,
        source: merged.length > 1 ? `${merged.slice(0, 3).join(' + ')} (${merged.length})` : prev.source
      });
    }
  }

  const news = Array.from(unique.values())
    .map(it => ({ ...it, ...computeSourceScore(it) }))
    .sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0))
    .slice(0, 60);

  await enrichOgImages(news, 12);

  if (news.length === 0 && rssCache?.news?.length) {
    return rssCache;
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
  res.setHeader('Cache-Control', 'public, max-age=60');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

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
      return res.status(200).json(hit.payload);
    }
    const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(target)}&hl=en-IN&gl=IN&ceid=IN:en`;
    let items = await fetchRssUrl(rssUrl, 4500);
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
    return res.status(200).json(payload);
  }

  const data = await getAllHomeNews(force);
  const hasGeo = Boolean((country && country.toLowerCase() !== 'all world' && country.toLowerCase() !== 'all') || state || district || taluka || village);
  if (!hasGeo) {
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
      const extra = await fetchRssUrl(localUrl, 4000);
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
}
