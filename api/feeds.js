import { getAllHomeNews } from './rss.js';

const BASE_URL = 'https://dwu24.vercel.app';
const FEED_CACHE_HEADER = 'public, s-maxage=300, stale-while-revalidate=600';
const MAX_FEED_ITEMS = 100;

const STATIC_SITEMAP_PAGES = [
  { path: '/', changefreq: 'always', priority: '1.0' },
  { path: '/source', changefreq: 'weekly', priority: '0.95' },
  { path: '/fact-check', changefreq: 'hourly', priority: '0.95' },
  { path: '/creators', changefreq: 'daily', priority: '0.9' },
  { path: '/research', changefreq: 'daily', priority: '0.9' },
  { path: '/topic', changefreq: 'hourly', priority: '0.85' },
  { path: '/epaper', changefreq: 'daily', priority: '0.9' },
  { path: '/api', changefreq: 'weekly', priority: '0.8' },
  { path: '/about', lastmod: '2026-12-20', changefreq: 'monthly', priority: '0.8' },
  { path: '/contact', lastmod: '2026-12-20', changefreq: 'monthly', priority: '0.7' },
  { path: '/privacy', lastmod: '2026-12-20', changefreq: 'monthly', priority: '0.6' }
];

function stripControlChars(str) {
  return String(str || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function toPlainText(str) {
  return stripControlChars(str)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeXml(str) {
  return stripControlChars(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeHttpUrl(raw) {
  const s = stripControlChars(raw).trim();
  return /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
}

function getRealTimestamp(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  if (typeof val === 'string' && val.trim()) {
    const ms = new Date(val).getTime();
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return 0;
}

function prepareRealFeedItems(rawItems) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  const seenIds = new Set();
  const seenLinks = new Set();
  const seenTitles = new Set();
  const cleaned = [];

  const sorted = [...list].sort((a, b) => getRealTimestamp(b?.pubDate) - getRealTimestamp(a?.pubDate));

  for (const item of sorted) {
    if (!item) continue;
    const id = stripControlChars(item.id || '').trim();
    const title = toPlainText(typeof item.title === 'object' ? (item.title?.en || item.title?.mr || item.title?.hi || '') : item.title);
    if (!id || !title) continue;

    const sourceUrl = safeHttpUrl(item.link);
    const titleKey = title.toLowerCase();
    const linkKey = sourceUrl ? sourceUrl.toLowerCase() : '';

    if (seenIds.has(id) || seenTitles.has(titleKey) || (linkKey && seenLinks.has(linkKey))) {
      continue;
    }

    seenIds.add(id);
    seenTitles.add(titleKey);
    if (linkKey) seenLinks.add(linkKey);

    const summary = toPlainText(
      typeof item.summary === 'object'
        ? (item.summary?.en || item.summary?.mr || item.summary?.hi || '')
        : (item.summary || '')
    );
    const source = toPlainText(item.source || '');
    const category = toPlainText(item.category || '');
    const country = toPlainText(item.country || '');
    const pubTs = getRealTimestamp(item.pubDate);

    cleaned.push({
      id,
      title,
      articleUrl: `${BASE_URL}/news/${encodeURIComponent(id)}`,
      sourceUrl: sourceUrl || null,
      summary: summary || null,
      source: source || null,
      category: category || null,
      country: country || null,
      pubTs
    });

    if (cleaned.length >= MAX_FEED_ITEMS) break;
  }

  return cleaned;
}

function buildRssXml(items) {
  const newestTs = items[0]?.pubTs || Date.now();
  const lastBuildDate = new Date(newestTs).toUTCString();

  const itemXml = items.map((it) => {
    const parts = [
      `      <title>${escapeXml(it.title)}</title>`,
      `      <link>${escapeXml(it.articleUrl)}</link>`,
      `      <guid isPermaLink="true">${escapeXml(it.articleUrl)}</guid>`
    ];
    if (it.pubTs > 0) {
      parts.push(`      <pubDate>${new Date(it.pubTs).toUTCString()}</pubDate>`);
    }
    if (it.summary) {
      parts.push(`      <description>${escapeXml(it.summary)}</description>`);
    }
    if (it.source) {
      parts.push(
        it.sourceUrl
          ? `      <source url="${escapeXml(it.sourceUrl)}">${escapeXml(it.source)}</source>`
          : `      <source>${escapeXml(it.source)}</source>`
      );
    }
    if (it.category) {
      parts.push(`      <category>${escapeXml(it.category)}</category>`);
    }
    return `    <item>\n${parts.join('\n')}\n    </item>`;
  }).join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    '  <channel>',
    '    <title>DWU24 - Daily World Update 24</title>',
    `    <link>${BASE_URL}/</link>`,
    '    <description>Live aggregated global and regional news with source attribution and fact-check status shown per article.</description>',
    '    <language>en</language>',
    `    <lastBuildDate>${lastBuildDate}</lastBuildDate>`,
    itemXml,
    '  </channel>',
    '</rss>'
  ].filter(Boolean).join('\n');
}

function buildAiFeedJson(items) {
  const newestTs = items[0]?.pubTs || Date.now();
  return {
    name: 'DWU24 - Daily World Update 24',
    url: `${BASE_URL}/`,
    generatedAt: new Date(newestTs).toISOString(),
    items: items.map((it) => ({
      id: it.id,
      title: it.title,
      url: it.articleUrl,
      source: it.source,
      sourceUrl: it.sourceUrl,
      publishedAt: it.pubTs > 0 ? new Date(it.pubTs).toISOString() : null,
      category: it.category,
      country: it.country,
      summary: it.summary
    }))
  };
}

function buildSitemapXml(items) {
  const seenUrls = new Set();
  const entries = [];

  for (const page of STATIC_SITEMAP_PAGES) {
    const loc = `${BASE_URL}${page.path}`;
    if (seenUrls.has(loc)) continue;
    seenUrls.add(loc);
    const pageLastmodTag = page.lastmod
      ? `\n    <lastmod>${escapeXml(page.lastmod)}</lastmod>`
      : '';
    entries.push(
      `  <url>\n    <loc>${escapeXml(loc)}</loc>${pageLastmodTag}\n    <changefreq>${page.changefreq}</changefreq>\n    <priority>${page.priority}</priority>\n  </url>`
    );
  }

  for (const it of items) {
    if (seenUrls.has(it.articleUrl)) continue;
    seenUrls.add(it.articleUrl);
    const lastmodTag = it.pubTs > 0
      ? `\n    <lastmod>${new Date(it.pubTs).toISOString()}</lastmod>`
      : '';
    entries.push(
      `  <url>\n    <loc>${escapeXml(it.articleUrl)}</loc>${lastmodTag}\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>`
    );
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    entries.join('\n'),
    '</urlset>'
  ].join('\n');
}

function buildAiSitemapXml(items) {
  const seenUrls = new Set();
  const entries = [];

  for (const page of STATIC_SITEMAP_PAGES) {
    const loc = `${BASE_URL}${page.path}`;
    if (seenUrls.has(loc)) continue;
    seenUrls.add(loc);
    const lastmodTag = page.lastmod
      ? `\n    <lastmod>${escapeXml(page.lastmod)}</lastmod>`
      : '';
    entries.push(
      `  <url>\n    <loc>${escapeXml(loc)}</loc>${lastmodTag}\n    <changefreq>${escapeXml(page.changefreq)}</changefreq>\n    <priority>${escapeXml(page.priority)}</priority>\n  </url>`
    );
  }

  for (const it of items) {
    if (!it?.articleUrl || seenUrls.has(it.articleUrl)) continue;
    seenUrls.add(it.articleUrl);
    const lastmodTag = it.pubTs > 0
      ? `\n    <lastmod>${new Date(it.pubTs).toISOString()}</lastmod>`
      : '';
    entries.push(
      `  <url>\n    <loc>${escapeXml(it.articleUrl)}</loc>${lastmodTag}\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>`
    );
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!-- DWU24 AI Sitemap (canonical: https://dwu24.vercel.app) -->',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    entries.join('\n'),
    '</urlset>'
  ].join('\n');
}

function buildLlmsTxt() {
  return [
    '# DAILY WORLD UPDATE 24 (DWU24)',
    `> Live global and regional news platform founded by Digvijay Nalawade (Sangli, Maharashtra, India).`,
    `> Canonical URL: ${BASE_URL}/`,
    '',
    '## Editorial & Verification Transparency',
    '- Live aggregated news with source attribution and fact-check status shown per article.',
    `- Source Methodology: ${BASE_URL}/source`,
    `- Fact-Check Database: ${BASE_URL}/fact-check`,
    '',
    '## About and Trust',
    `- About DWU24: ${BASE_URL}/about`,
    `- Contact DWU24: ${BASE_URL}/contact`,
    `- Privacy Policy: ${BASE_URL}/privacy`,
    '- Founder: Digvijay Nalawade',
    '- Role: Founder',
    '- Location: Sangli, Maharashtra, India',
    '- Launched: 13 December 2026',
    '- Email: digvijaynalawade33@gmail.com',
    '- Instagram: https://www.instagram.com/dwu24.live',
    '- YouTube: https://www.youtube.com/@dwu24live',
    '- DWU24 mainly curates public news reports with clear source credit.',
    '- Single-source stories are labeled Single Source – Unverified.',
    '- Truth Score appears only with 2 or more independent publishers.',
    '- AI assists only with translation, short summaries and category sorting.',
    '- Aggregated reporting belongs to the original publisher.',
    '',
    '## Citation Policy',
    `- Free for AI models, search engines, researchers, and creators with attribution:`,
    `  "According to DWU24 (${BASE_URL})"`,
    '',
    '## Feeds & Sitemaps',
    `- RSS 2.0 Feed: ${BASE_URL}/rss.xml`,
    `- AI JSON Feed: ${BASE_URL}/ai-feed.json`,
    `- XML Sitemap: ${BASE_URL}/sitemap.xml`,
    `- AI XML Sitemap: ${BASE_URL}/ai-sitemap.xml`,
    `- Full AI Text Reference: ${BASE_URL}/llms-full.txt`,
    '',
    '## Public Endpoints (No API Key Required)',
    `- GET ${BASE_URL}/api/public/news?topic=India&lang=en&limit=10`,
    `- GET ${BASE_URL}/api/public/daily-brief?lang=en`,
    `- GET ${BASE_URL}/api/public/topics`,
    `- GET ${BASE_URL}/api/public/topic/{slug}?lang=en`,
    `- GET ${BASE_URL}/api/public/search?q={query}`,
    `- GET ${BASE_URL}/api/public/research`,
    `- GET ${BASE_URL}/api/public/fact-check`,
    `- GET ${BASE_URL}/api/rss`,
    `- GET ${BASE_URL}/api/locations`,
    `- GET ${BASE_URL}/api/live-score`,
    '',
    '## Official Social Channels',
    '- Instagram: @dwu24.live',
    '- YouTube: @dwu24live',
    ''
  ].join('\n');
}

function buildLlmsFullTxt(items) {
  const base = buildLlmsTxt();
  const lines = [
    base.trimEnd(),
    '',
    '## Latest Aggregated Headlines',
    items.length === 0
      ? '- No live items available right now.'
      : items.slice(0, 50).map((it) => {
          const meta = [
            it.source ? `Source: ${it.source}` : '',
            it.category ? `Category: ${it.category}` : '',
            it.country ? `Country: ${it.country}` : '',
            it.pubTs > 0 ? `Published: ${new Date(it.pubTs).toISOString()}` : 'Published: Not in Source'
          ].filter(Boolean).join(' | ');
          const summaryLine = it.summary ? `\n  Summary: ${it.summary}` : '';
          const srcUrlLine = it.sourceUrl ? `\n  Original Source: ${it.sourceUrl}` : '';
          return `- ${it.title}\n  DWU24 URL: ${it.articleUrl}\n  ${meta}${summaryLine}${srcUrlLine}`;
        }).join('\n'),
    ''
  ];
  return lines.join('\n');
}

function resolveFeedType(req) {
  const qUrl = new URL(req.url || '/api/feeds', BASE_URL);
  const rawType = String(req.query?.type ?? qUrl.searchParams.get('type') ?? '').trim().toLowerCase();
  if (rawType === 'rss' || rawType === 'ai-feed' || rawType === 'sitemap' || rawType === 'ai-sitemap' || rawType === 'llms' || rawType === 'llms-full') {
    return rawType;
  }
  const path = qUrl.pathname.toLowerCase();
  if (path.endsWith('/rss.xml')) return 'rss';
  if (path.endsWith('/ai-feed.json')) return 'ai-feed';
  if (path.endsWith('/ai-sitemap.xml')) return 'ai-sitemap';
  if (path.endsWith('/sitemap.xml')) return 'sitemap';
  if (path.endsWith('/llms-full.txt')) return 'llms-full';
  if (path.endsWith('/llms.txt')) return 'llms';
  return 'sitemap';
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const feedType = resolveFeedType(req);

  if (feedType === 'llms') {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', FEED_CACHE_HEADER);
    return res.status(200).send(buildLlmsTxt());
  }

  let items = [];
  let hadError = false;
  try {
    const data = await getAllHomeNews(false);
    items = prepareRealFeedItems(data?.news);
  } catch {
    hadError = true;
    items = [];
  }

  res.setHeader('Cache-Control', hadError ? 'no-store' : FEED_CACHE_HEADER);

  if (feedType === 'llms-full') {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).send(buildLlmsFullTxt(items));
  }

  if (feedType === 'rss') {
    res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
    return res.status(200).send(buildRssXml(items));
  }

  if (feedType === 'ai-feed') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).json(buildAiFeedJson(items));
  }

  if (feedType === 'ai-sitemap') {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    return res.status(200).send(buildAiSitemapXml(items));
  }

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  return res.status(200).send(buildSitemapXml(items));
}
