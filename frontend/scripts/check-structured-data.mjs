// Checks every page's schema.org JSON-LD (#167): renders each page in the a11y
// scan's list on the production server (with its mocked API, so loaders run and
// pages render as crawlers get them) and fails if a page's JSON-LD is missing,
// isn't valid JSON, lacks the site-wide items, or lacks its page type's items,
// or if the About page's FAQ markup doesn't match its visible questions.
// Teams, players and games must carry their page's URL as `@id` (#169), so the
// markup on different pages points at the same entities.
// It also checks /sitemap.xml, a sitemap index: every file it lists answers and is
// well formed; the pages file lists every player page with a real, past <lastmod>,
// retired players included, and leaves bad dates out (#171); each season's file
// lists its played games dated their day, and a past season's its team pages.
//
//   npm run build && npm run check-schema
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import {
  SITEMAP_LEFT_OUT,
  SITEMAP_OLD_GAME,
  SITEMAP_RETIRED,
  mockApi,
  pagesFor,
} from '../a11y/fixtures.mjs';

const PORT = 4183;
const API_PORT = 4184;
const SITE_WIDE = ['WebSite', 'Organization', 'WebPage'];
// Types each kind of page must have besides SITE_WIDE (first matching prefix)
const PAGE_TYPES = [
  ['/game/', ['SportsEvent', 'BreadcrumbList']],
  ['/player/', ['Person', 'BreadcrumbList']],
  ['/team/', ['SportsTeam', 'BreadcrumbList']],
  ['/teams', ['ItemList']],
  ['/leaders', ['ItemList']],
  ['/about', ['FAQPage']],
];
const NOINDEX = ['/admin', '/search'];
const SITE_URL = 'https://nhl.half-built.com';
// Escaped for use in a RegExp
const SITE_URL_PATTERN = SITE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pageUrl = (path) => SITE_URL + path;
// Player and game pages have names after the id (/player/8479318/auston-matthews)
const isEntityUrl = (id, kind) =>
  typeof id === 'string' && new RegExp(`^${SITE_URL_PATTERN}/${kind}/\\d+(/[a-z0-9-]+)?$`).test(id);

// The entity links (#169): each page's main entity has its URL as @id and
// links to the others by theirs
function checkEntities(path, graph, problems) {
  const find = (type) => graph.find((item) => item['@type'] === type);
  if (path.startsWith('/player/')) {
    const person = find('Person');
    if (person?.['@id'] !== pageUrl(path)) problems.push(`${path}: Person @id isn't the page URL`);
    // A player on no NHL roster (#170) is a member of no team; everyone else is of theirs
    if (path.startsWith(`/player/${SITEMAP_RETIRED.id}/`)) {
      if (person?.memberOf) problems.push(`${path}: Person on no roster has a memberOf`);
    } else if (!isEntityUrl(person?.memberOf?.['@id'], 'team'))
      problems.push(`${path}: Person has no memberOf SportsTeam with a team page @id`);
  } else if (path.startsWith('/team/')) {
    const team = find('SportsTeam');
    if (team?.['@id'] !== pageUrl(path))
      problems.push(`${path}: SportsTeam @id isn't the page URL`);
    const athletes = team?.athlete ?? [];
    if (!athletes.length) problems.push(`${path}: SportsTeam lists no athletes`);
    for (const a of athletes)
      if (a['@type'] !== 'Person' || !isEntityUrl(a['@id'], 'player'))
        problems.push(`${path}: athlete ${a.name} isn't a Person with a player page @id`);
  } else if (path.startsWith('/game/')) {
    const event = find('SportsEvent');
    if (event?.['@id'] !== pageUrl(path))
      problems.push(`${path}: SportsEvent @id isn't the page URL`);
    const competitors = (event?.competitor ?? []).map((c) => c['@id']);
    const teams = [event?.homeTeam?.['@id'], event?.awayTeam?.['@id']];
    if (
      competitors.length !== 2 ||
      !teams.every((t) => isEntityUrl(t, 'team') && competitors.includes(t))
    )
      problems.push(`${path}: SportsEvent competitors aren't its two teams by team page @id`);
    // Google won't show an event without a location
    const place = event?.location;
    if (place?.['@type'] !== 'Place' || !place.name || !place.address?.addressLocality)
      problems.push(
        `${path}: SportsEvent has no location (a Place with a name and addressLocality)`,
      );
    // Optional for Google, but known before puck drop, so always there
    const performers = (event?.performer ?? []).map((p) => p['@id']);
    if (performers.length !== 2 || !teams.every((t) => performers.includes(t)))
      problems.push(`${path}: SportsEvent performers aren't its two teams by team page @id`);
    // The card is named by the game id alone (/og/game/2026020098.png)
    if (event?.image !== pageUrl(`/og/game/${path.match(/^\/game\/(\d+)/)?.[1]}.png`))
      problems.push(`${path}: SportsEvent image isn't its link preview card`);
    if (event?.organizer?.name !== 'National Hockey League')
      problems.push(`${path}: SportsEvent organizer isn't the NHL`);
  }
}

const decode = (s) =>
  s
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`http://localhost:${PORT}/healthz`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('server.mjs did not start; did you run `npm run build`?');
}

async function checkPage(path, problems) {
  const html = await (await fetch(`http://localhost:${PORT}${path}`)).text();
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  if (NOINDEX.includes(path.split('?')[0])) {
    if (blocks.length) problems.push(`${path}: noindex page has JSON-LD`);
    return;
  }
  if (blocks.length !== 1) {
    problems.push(`${path}: expected 1 JSON-LD block, found ${blocks.length}`);
    return;
  }
  let data;
  try {
    data = JSON.parse(blocks[0][1]);
  } catch (e) {
    problems.push(`${path}: JSON-LD is not valid JSON (${e.message})`);
    return;
  }
  const graph = data['@graph'] ?? [];
  const types = graph.map((item) => item['@type']);
  if (data['@context'] !== 'https://schema.org')
    problems.push(`${path}: @context is not https://schema.org`);
  const required = [...SITE_WIDE, ...(PAGE_TYPES.find(([p]) => path.startsWith(p))?.[1] ?? [])];
  for (const t of required) if (!types.includes(t)) problems.push(`${path}: no ${t} in JSON-LD`);
  if (graph.some((item) => !item['@type'])) problems.push(`${path}: a JSON-LD item has no @type`);
  checkEntities(path, graph, problems);

  const faq = graph.find((item) => item['@type'] === 'FAQPage');
  if (faq) {
    const page = decode(html);
    const visible = new Set([...html.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map((m) => decode(m[1])));
    for (const q of faq.mainEntity) {
      if (!visible.has(q.name))
        problems.push(`${path}: FAQ question "${q.name}" isn't on the page`);
      if (!page.includes(q.acceptedAnswer.text))
        problems.push(`${path}: FAQ answer to "${q.name}" isn't on the page`);
    }
  }
  console.log(`${path}: ${types.join(', ')}`);
}

// One sitemap file holds 50,000 URLs and 50 MB (see SITEMAP_URL_LIMIT in utils/sitemap.ts)
const SITEMAP_MAX_URLS = 50_000;
const SITEMAP_MAX_BYTES = 50 * 1024 * 1024;
// A day of slack: lastmod is a Central-time day, and this is UTC's
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const realDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && !Number.isNaN(Date.parse(d));
const local = (loc) => loc.replace(SITE_URL, `http://localhost:${PORT}`);

/** One sitemap file's <url> entries, after the checks every file gets */
async function sitemapFile(name, problems) {
  const res = await fetch(local(`${SITE_URL}${name}`));
  const xml = await res.text();
  if (!res.ok) {
    problems.push(`${name}: HTTP ${res.status}`);
    return [];
  }
  const entries = [
    ...xml.matchAll(/<url><loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?<\/url>/g),
  ].map(([, loc, lastmod]) => ({ loc: loc.replace(/&amp;/g, '&'), lastmod }));
  const urlCount = (xml.match(/<url>/g) ?? []).length;
  if (entries.length !== urlCount)
    problems.push(`${name}: ${urlCount - entries.length} <url> entries didn't parse`);
  if (urlCount > SITEMAP_MAX_URLS)
    problems.push(`${name}: ${urlCount} URLs, over ${SITEMAP_MAX_URLS}`);
  if (Buffer.byteLength(xml) > SITEMAP_MAX_BYTES) problems.push(`${name}: over 50 MB`);
  if (/<changefreq>|<priority>/.test(xml)) problems.push(`${name}: has changefreq or priority`);
  for (const { loc, lastmod } of entries) {
    if (lastmod === undefined) continue;
    if (!realDay(lastmod)) problems.push(`${name}: ${loc} has a bad <lastmod> (${lastmod})`);
    else if (lastmod > tomorrow())
      problems.push(`${name}: ${loc} <lastmod> ${lastmod} is in the future`);
  }
  console.log(`${name}: ${urlCount} URLs`);
  return entries;
}

function checkPlayers(name, entries, problems) {
  const players = entries.filter((e) => e.loc.startsWith(`${SITE_URL}/player/`));
  for (const { loc, lastmod } of players) {
    if (!/\/player\/\d+\/[a-z0-9-]+$/.test(loc))
      problems.push(`${name}: ${loc} has no name in its URL`);
    if (!realDay(lastmod)) problems.push(`${name}: ${loc} has no real <lastmod> (${lastmod})`);
  }
  const listed = new Map(
    players.map((e) => [Number(e.loc.match(/\/player\/(\d+)/)?.[1]), e.lastmod]),
  );
  const expected =
    mockApi('http://localhost/api/Player/GetSitemapPlayers').length - SITEMAP_LEFT_OUT.length;
  if (listed.size !== expected)
    problems.push(`${name}: ${listed.size} player pages, expected ${expected}`);
  if (listed.get(SITEMAP_RETIRED.id) !== SITEMAP_RETIRED.lastmod)
    problems.push(
      `${name}: retired player ${SITEMAP_RETIRED.id} isn't dated ${SITEMAP_RETIRED.lastmod}`,
    );
  for (const id of SITEMAP_LEFT_OUT)
    if (listed.has(id)) problems.push(`${name}: player ${id} (future or bad date) is listed`);
}

// Game files: named URLs, played games dated, games weeks away left out; a past season's
// file also lists its teams' pages for that season
function checkGames(name, entries, problems) {
  const games = entries.filter((e) => e.loc.startsWith(`${SITE_URL}/game/`));
  if (games.length === 0) problems.push(`${name}: no game pages`);
  for (const { loc } of games)
    if (!/\/game\/\d+\/[a-z0-9-]+-\d{4}-\d{2}-\d{2}$/.test(loc))
      problems.push(`${name}: ${loc} has no matchup and day in its URL`);
  const byId = new Map(games.map((e) => [Number(e.loc.match(/\/game\/(\d+)/)[1]), e]));
  for (const g of mockApi('http://localhost/api/GameOdds/GetSitemapGames')) {
    if (!name.endsWith(`games=${g.seasonStartYear}`)) continue;
    const entry = byId.get(g.id);
    const day = g.gameDate.slice(0, 10);
    const weeksAway = Date.parse(g.gameDate) - Date.now() > 14 * 86_400_000;
    if (g.hasBeenPlayed && entry?.lastmod !== day)
      problems.push(`${name}: played game ${g.id} isn't listed dated ${day} (${entry?.lastmod})`);
    if (weeksAway && entry) problems.push(`${name}: game ${g.id}, weeks away, is listed`);
  }
}

async function checkSitemap(problems) {
  const res = await fetch(`http://localhost:${PORT}/sitemap.xml`);
  const xml = await res.text();
  if (!res.ok || !xml.includes('<sitemapindex')) {
    problems.push(`/sitemap.xml: HTTP ${res.status}, not a sitemap index`);
    return;
  }
  const files = [...xml.matchAll(/<sitemap><loc>([^<]+)<\/loc>/g)].map(([, loc]) =>
    loc.replace(/&amp;/g, '&').replace(SITE_URL, ''),
  );
  const expected = [
    '/sitemap.xml?part=pages',
    '/sitemap.xml?games=2026',
    '/sitemap.xml?games=2013',
  ];
  for (const f of expected)
    if (!files.includes(f)) problems.push(`/sitemap.xml: doesn't list ${f}`);
  for (const name of files) {
    const entries = await sitemapFile(name, problems);
    if (name === '/sitemap.xml?part=pages') checkPlayers(name, entries, problems);
    else checkGames(name, entries, problems);
  }
  const old = await sitemapFile(`/sitemap.xml?games=${SITEMAP_OLD_GAME.seasonStartYear}`, problems);
  for (const id of [SITEMAP_OLD_GAME.awayTeamId, SITEMAP_OLD_GAME.homeTeamId]) {
    const loc = `${SITE_URL}/team/${id}?season=${SITEMAP_OLD_GAME.seasonStartYear}`;
    const entry = old.find((e) => e.loc === loc);
    if (entry?.lastmod !== SITEMAP_OLD_GAME.gameDate.slice(0, 10))
      problems.push(`/sitemap.xml?games=2013: ${loc} isn't listed dated its last game`);
  }
  if ((await fetch(`http://localhost:${PORT}/sitemap.xml?games=1999`)).status !== 404)
    problems.push('/sitemap.xml?games=1999: not a 404');
}

const api = createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(mockApi(`http://localhost${req.url}`)));
}).listen(API_PORT);
const server = spawn(process.execPath, ['server.mjs'], {
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env, PORT: String(PORT), API_URL: `http://127.0.0.1:${API_PORT}` },
});

try {
  await waitForServer();
  const problems = [];
  for (const path of pagesFor()) await checkPage(path, problems);
  await checkSitemap(problems);
  for (const p of problems) console.error(`FAIL: ${p}`);
  process.exitCode = problems.length ? 1 : 0;
} finally {
  server.kill();
  api.close();
}
