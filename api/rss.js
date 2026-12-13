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
    const srcTag = cleanXmlText((itemXml.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || '');
    const title = cleanXmlText(rawTitle);
    const cleanDesc = cleanXmlText(rawDesc) || title;
    const summary = cleanDesc.length > 210 ? `${cleanDesc.slice(0, 207).trim()}...` : cleanDesc;
    const link = rawLink.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() || '#';
    const pubDate = rawPub ? (new Date(rawPub).getTime() || Date.now()) : Date.now();
    const imgInfo = extractImage(itemXml);
    const source = (defaultSource === 'Google News' && srcTag) ? srcTag : defaultSource;
    const country = isLocal || fLower.includes('india') || fLower.includes('ndtv') || fLower.includes('timesofindia') ? 'India' : 'World';

    if (title && title.length > 4) {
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
        flagEmoji: country === 'India' ? '🇮🇳' : '🌍',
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

async function getAllHomeNews(force = false) {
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
    let matchedPlace = target;
    let fallbackToState = false;

    if (items.length === 0) {
      const home = await getAllHomeNews(false);
      items = home.news.filter(n => itemMatchesPlace(n, target));
      if (items.length === 0) {
        items = home.news.filter(n => itemMatchesPlace(n, 'Maharashtra') || itemMatchesPlace(n, 'India')).slice(0, 20);
        matchedPlace = 'India';
        fallbackToState = true;
      }
    }
    items = items.map(it => ({ ...it, isLocal: true, ...computeSourceScore(it) }));
    const payload = {
      success: true,
      place: target,
      matchedPlace,
      fallbackToState,
      localNote: fallbackToState ? `No News for ${target} Yet - Showing ${matchedPlace} News` : '',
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
