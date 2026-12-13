const SPORT_ICONS = {
  cricket: '🏏',
  football: '⚽',
  tennis: '🎾',
  volleyball: '🏐',
  basketball: '🏀',
  kabaddi: '🤼',
  hockey: '🏒'
};

let liveScoreCache = null;
const LIVE_SCORE_TTL = 30 * 1000;

function simpleHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return hash.toString(36);
}

function decodeBasicXml(s) {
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

async function fetchJsonWithTimeout(url, timeoutMs = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'DWU24-LiveScore/1.0', Accept: 'application/json,text/xml,*/*' },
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

async function fetchTextWithTimeout(url, timeoutMs = 3000) {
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

function parseCricinfoLiveRss(xmlText, nowTs) {
  if (!xmlText || !xmlText.includes('<item>')) return [];
  const items = [];
  const blocks = xmlText.match(/<item>[\s\S]*?<\/item>/g) || [];
  for (const blk of blocks) {
    const rawTitle = decodeBasicXml((blk.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
    const rawLink = decodeBasicXml((blk.match(/<link>([\s\S]*?)<\/link>/i) || [])[1] || '');
    if (!rawTitle) continue;

    const parts = rawTitle.split(/\s+v(?:s)?\s+/i);
    const sideA = (parts[0] || rawTitle).trim();
    const sideB = (parts[1] || '').trim();
    const splitSide = (s) => {
      if (!s) return { team: '', score: '' };
      const m = s.match(/^(.*?)\s+(\d+\/\d[\d/&*\s().ov-]*|\d+\s*(?:\*|ov).*|\d{2,3}\s*&.*)$/i) ||
        s.match(/^(.*?)\s+(\d+[\d/&*\s().]*)$/);
      if (m && m[1].trim()) return { team: m[1].trim(), score: m[2].trim() };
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
    if (!hasLiveAsterisk && !hasScoreDigits) continue;

    const idMatch = rawLink.match(/\/(\d+)\.html/);
    const matchId = `cricinfo-${idMatch ? idMatch[1] : simpleHash(teamA + teamB)}`;
    const statusDetail = hasLiveAsterisk ? 'Live In Play' : 'In Progress';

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
      timeline: [{ time: new Date(nowTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), text: rawTitle }],
      moments: []
    });
  }
  return items;
}

function parseEspnScoreboard(json, sport, defaultLeague, nowTs) {
  const live = [];
  const upcoming = [];
  const completed = [];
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
        timeline: [{ time: shortDetail || 'LIVE', text: scoreLine }],
        moments: []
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

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'public, max-age=30');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const nowTs = Date.now();
  const qUrl = new URL(req.url || '/api/live-score', 'https://dwu24.vercel.app');
  const sportFilter = String(req.query?.sport ?? qUrl.searchParams.get('sport') ?? 'all').toLowerCase();

  if (liveScoreCache && nowTs - liveScoreCache.updatedAt < LIVE_SCORE_TTL) {
    const filtered = sportFilter === 'all' || !sportFilter
      ? liveScoreCache.liveMatches
      : liveScoreCache.liveMatches.filter(m => m.sport === sportFilter);
    return res.status(200).json({ ...liveScoreCache, sport: sportFilter, liveMatches: filtered });
  }

  const [
    cricinfoXml,
    espnIpl,
    espnCricketInt,
    espnPl,
    espnLaLiga,
    espnUcl,
    espnIsl,
    espnNba,
    espnAtp,
    espnWta,
    espnNhl
  ] = await Promise.all([
    fetchTextWithTimeout('https://static.cricinfo.com/rss/livescores.xml', 3000),
    fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/cricket/8048/scoreboard', 2800),
    fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/cricket/8676/scoreboard', 2800),
    fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard', 2800),
    fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/soccer/esp.1/scoreboard', 2800),
    fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/soccer/uefa.champions/scoreboard', 2800),
    fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/soccer/ind.1/scoreboard', 2800),
    fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard', 2800),
    fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/tennis/atp/scoreboard', 2800),
    fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/tennis/wta/scoreboard', 2800),
    fetchJsonWithTimeout('https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard', 2800)
  ]);

  const rawLive = [...parseCricinfoLiveRss(cricinfoXml, nowTs)];
  const upcomingPool = [];
  const completedPool = [];

  for (const [obj, sp, label] of [
    [espnIpl, 'cricket', 'IPL'],
    [espnCricketInt, 'cricket', 'International Cricket'],
    [espnPl, 'football', 'Premier League'],
    [espnLaLiga, 'football', 'La Liga'],
    [espnUcl, 'football', 'Champions League'],
    [espnIsl, 'football', 'ISL'],
    [espnNba, 'basketball', 'NBA'],
    [espnAtp, 'tennis', 'ATP Tour'],
    [espnWta, 'tennis', 'WTA Tour'],
    [espnNhl, 'hockey', 'NHL']
  ]) {
    const parsed = parseEspnScoreboard(obj, sp, label, nowTs);
    rawLive.push(...parsed.live);
    upcomingPool.push(...parsed.upcoming);
    completedPool.push(...parsed.completed);
  }

  const seenKeys = new Set();
  const dedupedLive = [];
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
    success: true,
    sport: 'all',
    liveMatches: dedupedLive,
    totalLiveCount: dedupedLive.length,
    nextMatch,
    lastResult,
    availableSports,
    updatedAt: nowTs,
    signature,
    updating: false,
    statusMessage: dedupedLive.length > 0 ? 'LIVE' : 'No Live Match Now'
  };

  const filtered = sportFilter === 'all' || !sportFilter
    ? dedupedLive
    : dedupedLive.filter(m => m.sport === sportFilter);

  return res.status(200).json({
    ...liveScoreCache,
    sport: sportFilter,
    liveMatches: filtered
  });
}
