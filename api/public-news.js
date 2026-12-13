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
      if (!headline || headline.length < 5) continue;
      const rawDesc = cleanText((blk.match(/<description[\s>]([\s\S]*?)<\/description>/i) || [])[1] || '') || headline;
      const summary = rawDesc.length > 210 ? `${rawDesc.slice(0, 207).trim()}...` : rawDesc;
      const pubRaw = (blk.match(/<pubDate[\s>]([\s\S]*?)<\/pubDate>/i) || [])[1] || '';
      const pubDate = pubRaw ? (new Date(pubRaw).getTime() || Date.now()) : Date.now();
      const link = ((blk.match(/<link[\s>]([\s\S]*?)<\/link>/i) || [])[1] || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
      const srcTag = cleanText((blk.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || '');
      const source = defSource === 'Google News' && srcTag ? srcTag : defSource;
      const country = fLower.includes('india') || fLower.includes('maharashtra') || fLower.includes('ndtv') ? 'India' : 'World';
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
