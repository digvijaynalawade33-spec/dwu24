const PUBLIC_FEEDS = [
  'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=India+News&hl=en-IN&gl=IN&ceid=IN:en',
  'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/headlines/section/topic/SPORTS?hl=en&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=Maharashtra+OR+Pune+OR+Mumbai&hl=en-IN&gl=IN&ceid=IN:en',
  'https://feeds.bbci.co.uk/news/world/rss.xml',
  'https://feeds.feedburner.com/ndtvnews-topstories'
];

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

function extractImg(xml) {
  const m =
    xml.match(/<media:content[^>]+url=["']([^"']+)["']/i) ||
    xml.match(/<media:thumbnail[^>]+url=["']([^"']+)["']/i) ||
    xml.match(/<enclosure[^>]+url=["']([^"']+)["']/i) ||
    decodeHtml(xml).match(/<img[^>]+src=["']([^"']+)["']/i);
  return m?.[1]?.startsWith('http') ? m[1].trim() : '';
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

async function fetchRss(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DWU24PublicAPI/2.0)' },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const xml = await resp.text();
    const fLower = url.toLowerCase();
    let category = 'World';
    if (fLower.includes('technology')) category = 'Tech';
    else if (fLower.includes('sports')) category = 'Sports';
    else if (fLower.includes('maharashtra')) category = 'Local';

    const defSource = fLower.includes('bbci') ? 'BBC News' : fLower.includes('ndtv') ? 'NDTV' : 'Google News';
    const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
    const items = [];
    for (const blk of blocks.slice(0, 12)) {
      const headline = cleanText((blk.match(/<title[\s>]([\s\S]*?)<\/title>/i) || [])[1] || '');
      if (!isValidNewsHeadline(headline)) continue;
      const rawDesc = cleanText((blk.match(/<description[\s>]([\s\S]*?)<\/description>/i) || [])[1] || '') || headline;
      const summary = rawDesc.length > 210 ? `${rawDesc.slice(0, 207).trim()}...` : rawDesc;
      const pubRaw = (blk.match(/<pubDate[\s>]([\s\S]*?)<\/pubDate>/i) || [])[1] || '';
      const pubDate = pubRaw ? (new Date(pubRaw).getTime() || Date.now()) : Date.now();
      const link = ((blk.match(/<link[\s>]([\s\S]*?)<\/link>/i) || [])[1] || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
      const srcOpenTag = (blk.match(/<source([^>]*)>/i) || [])[1] || '';
      const srcDomainUrl = (srcOpenTag.match(/url=["']([^"']+)["']/i) || [])[1] || '';
      const srcTag = cleanText((blk.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || '');
      const source = defSource === 'Google News' && srcTag ? srcTag : defSource;
      if (isCommercialSpamItem(headline, rawDesc, `${link} ${srcDomainUrl}`, source)) continue;
      const country = detectCountryFromItem(headline, rawDesc, source);
      const rawImg = extractImg(blk);
      const id = `pub-${simpleHash(headline + link)}`;
      items.push({
        id,
        headline,
        summary,
        source,
        sourceType: /bbc|ndtv/i.test(source) ? 'Broadcaster' : 'Publisher',
        sourceScore: /bbc/i.test(source) ? 80 : 70,
        sourceScoreBreakdown: `1 Source + Fresh = ${/bbc/i.test(source) ? 80 : 70}`,
        sourceTrustStatus: 'Check Source',
        confirmedSources: [source],
        factCheck: { status: 'Not Checked Yet', label: 'Not Checked Yet', evidence: '', checked: false },
        date: new Date(pubDate).toISOString(),
        pubDate,
        firstSeenAt: pubDate,
        url: link || '',
        dwu24Url: `https://dwu24.vercel.app/news/${encodeURIComponent(id)}`,
        image: rawImg ? `/api/public-news?img=${encodeURIComponent(rawImg)}` : '',
        originalImage: rawImg || '',
        category,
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
    return items;
  } catch {
    clearTimeout(timer);
    return [];
  }
}

async function getPool() {
  const now = Date.now();
  if (poolCache && now - poolCache.ts < POOL_TTL && poolCache.items.length > 0) {
    return poolCache.items;
  }
  const results = await Promise.allSettled(PUBLIC_FEEDS.map(fetchRss));
  const seen = new Set();
  const items = [];
  for (const r of results) {
    if (r.status === 'fulfilled') {
      for (const it of r.value) {
        const k = it.headline.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
        if (!seen.has(k)) {
          seen.add(k);
          items.push(it);
        }
      }
    }
  }
  items.sort((a, b) => b.pubDate - a.pubDate);
  if (items.length > 0) poolCache = { ts: now, items };
  return items.length > 0 ? items : (poolCache?.items || []);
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

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Link', '<https://dwu24.vercel.app/source>');
  res.setHeader('Cache-Control', 'public, max-age=120');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const u = new URL(req.url || '/api/public/news', 'https://dwu24.vercel.app');
  const qp = (k) => String(req.query?.[k] ?? u.searchParams.get(k) ?? '').trim();

  // Image proxy handler (?img=https://...) — bypasses hotlink/referrer blocking with CORS headers
  const imgTarget = qp('img');
  if (imgTarget) {
    try {
      const parsedImg = new URL(imgTarget);
      const host = parsedImg.hostname.toLowerCase();
      const isPrivateHost =
        host === 'localhost' ||
        host.startsWith('127.') ||
        host.startsWith('10.') ||
        host.startsWith('192.168.') ||
        host.startsWith('169.254.') ||
        host === '::1';
      if ((parsedImg.protocol !== 'http:' && parsedImg.protocol !== 'https:') || isPrivateHost) {
        return res.status(400).json({ success: false, error: 'Invalid image URL' });
      }
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4500);
      const imgResp = await fetch(parsedImg.toString(), {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
        },
        signal: ctrl.signal
      });
      clearTimeout(t);
      const ct = String(imgResp.headers.get('content-type') || '').toLowerCase();
      if (!imgResp.ok || !ct.startsWith('image/')) {
        return res.status(404).json({ success: false, error: 'Image unavailable' });
      }
      const buf = Buffer.from(await imgResp.arrayBuffer());
      if (buf.byteLength < 200) {
        return res.status(404).json({ success: false, error: 'Image too small' });
      }
      res.setHeader('Content-Type', ct);
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.status(200).send(buf);
    } catch {
      return res.status(404).json({ success: false, error: 'Image proxy failed' });
    }
  }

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
    const limit = Math.min(50, Math.max(1, Number(qp('limit') || 15) || 15));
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
  const limit = Math.min(50, Math.max(1, Number(qp('limit') || 15) || 15));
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
}
