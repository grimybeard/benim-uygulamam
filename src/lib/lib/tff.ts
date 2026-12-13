import { foldKey, sortKey, trUpper } from "@/lib/turkish";

export type TffRosterPlayer = {
  name: string;
  club: string;
  contractStart: string;
  contractEnd: string;
  source: "player-search" | "match-sheet";
};

type TffCandidate = {
  word: string;
  upper: string;
  freq: number;
  tdk: boolean;
  wins: number;
  displayName: string;
  source: TffRosterPlayer["source"];
  matchMode: "exact" | "fold";
};

export type TffSolveResult = {
  letters: string;
  mode: "exact" | "fold" | "none";
  count: number;
  best: TffCandidate | null;
  candidates: TffCandidate[];
  source: string;
  cached: boolean;
  stale?: boolean;
  rosterCount: number;
};

type CacheResult = {
  players: TffRosterPlayer[];
  cached: boolean;
  stale: boolean;
};

type CacheEntry = {
  players: TffRosterPlayer[];
  expiresAt: number;
  staleUntil: number;
};

type MatchSearchResult = {
  id: string;
  teams: string[];
  competition: string;
};

const TFF_ORIGIN = "https://www.tff.org";
const TFF_PLAYER_SEARCH_URL = `${TFF_ORIGIN}/Default.aspx?pageID=518`;
const TFF_MATCH_SEARCH_URL = `${TFF_ORIGIN}/Default.aspx?pageID=322`;
const PLAYER_FORM_PREFIX = "ctl00$MPane$m_518_2807_ctnr$m_518_2807$";
const MATCH_FORM_PREFIX = "ctl00$MPane$m_322_1480_ctnr$m_322_1480$";
const PLAYER_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const HISTORICAL_PLAYER_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MATCH_CACHE_TTL_MS = 60 * 60 * 1000;
const HISTORICAL_MATCH_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const EMPTY_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 80;
const MAX_MATCH_SEARCH_PAGES = 10;
const MAX_MATCH_SHEETS = 40;
const MATCH_SHEET_CONCURRENCY = 6;
const REQUEST_TIMEOUT_MS = 8000;

const WINDOWS_1254: Record<string, number> = {
  Ç: 0xc7,
  ç: 0xe7,
  Ğ: 0xd0,
  ğ: 0xf0,
  İ: 0xdd,
  ı: 0xfd,
  Ö: 0xd6,
  ö: 0xf6,
  Ş: 0xde,
  ş: 0xfe,
  Ü: 0xdc,
  ü: 0xfc,
};

const globals = globalThis as typeof globalThis & {
  __tffPlayersCache?: Map<string, CacheEntry>;
  __tffPlayersPending?: Map<string, Promise<TffRosterPlayer[]>>;
};

const playersCache = globals.__tffPlayersCache ?? new Map<string, CacheEntry>();
const pendingLookups = globals.__tffPlayersPending ?? new Map<string, Promise<TffRosterPlayer[]>>();
globals.__tffPlayersCache = playersCache;
globals.__tffPlayersPending = pendingLookups;

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_match, number: string) => {
      const code = Number(number);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, number: string) => {
      const code = Number.parseInt(number, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    });
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

function stripHtml(fragment: string): string {
  return decodeEntities(
    fragment
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " "),
  ).trim();
}

function readFormFields(page: string): URLSearchParams {
  const fields = new URLSearchParams();
  for (const match of page.matchAll(/<input\b[^>]*>/gi)) {
    const attrs = parseAttributes(match[0]);
    const type = (attrs.type || "text").toLowerCase();
    if (!attrs.name || !["hidden", "text", "search"].includes(type)) continue;
    fields.set(attrs.name, attrs.value ?? "");
  }
  return fields;
}

function encodeWindows1254Component(value: string): string {
  const encoded: string[] = [];
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0x3f;
    const byte = WINDOWS_1254[character] ?? (code <= 0xff ? code : 0x3f);
    if (byte === 0x20) {
      encoded.push("+");
    } else if (
      (byte >= 0x30 && byte <= 0x39) ||
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      [0x2a, 0x2d, 0x2e, 0x5f].includes(byte)
    ) {
      encoded.push(String.fromCharCode(byte));
    } else {
      encoded.push(`%${byte.toString(16).padStart(2, "0").toUpperCase()}`);
    }
  }
  return encoded.join("");
}

function encodeWindows1254Form(fields: URLSearchParams): string {
  return [...fields.entries()]
    .map(([key, value]) => `${encodeWindows1254Component(key)}=${encodeWindows1254Component(value)}`)
    .join("&");
}

function rememberCookies(response: Response, jar: Map<string, string>): void {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const lines = headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
  for (const line of lines) {
    const pair = line.split(";")[0]?.trim();
    const separator = pair?.indexOf("=") ?? -1;
    if (separator > 0) jar.set(pair!.slice(0, separator), pair!.slice(separator + 1));
  }
}

async function requestTff(
  url: string,
  jar: Map<string, string>,
  method: "GET" | "POST" = "GET",
  body?: URLSearchParams,
  referer = TFF_PLAYER_SEARCH_URL,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const headers = new Headers({
    accept: "text/html,application/xhtml+xml",
    "user-agent": "Mozilla/5.0 (compatible; KelimeRainTffLookup/2.5)",
    referer,
  });
  if (jar.size) headers.set("cookie", [...jar].map(([key, value]) => `${key}=${value}`).join("; "));
  if (body) {
    headers.set("origin", TFF_ORIGIN);
    headers.set("content-type", "application/x-www-form-urlencoded; charset=windows-1254");
  }

  try {
    const response = await fetch(url, {
      method,
      headers,
      body: body ? encodeWindows1254Form(body) : undefined,
      cache: "no-store",
      redirect: "follow",
      signal: controller.signal,
    });
    rememberCookies(response, jar);
    if (!response.ok) throw new Error(`TFF HTTP ${response.status}`);
    return new TextDecoder("windows-1254").decode(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

function foldAsciiUpper(value: string): string {
  return trUpper(String(value ?? "").normalize("NFC"))
    .replace(/Ø/g, "O")
    .replace(/ø/g, "O")
    .replace(/Ł/g, "L")
    .replace(/ł/g, "L")
    .replace(/Đ/g, "D")
    .replace(/đ/g, "D")
    .replace(/Æ/g, "AE")
    .replace(/æ/g, "AE")
    .replace(/Œ/g, "OE")
    .replace(/œ/g, "OE")
    .replace(/ß/g, "SS")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]/g, "");
}

function clubKey(value: string): string {
  return foldAsciiUpper(value)
    .replace(/(?:SPOR)?KULUBU$/, "")
    .replace(/(?:SPOR|FK|SK|FC|SC|AC|CF|AS)$/, "")
    .replace(/^ISTANBUL(?=[A-Z0-9]{3,})/, "");
}

function parseAnchors(fragment: string): Array<{ attrs: Record<string, string>; inner: string }> {
  return [...fragment.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map((match) => ({
    attrs: parseAttributes(`<a ${match[1]}>`),
    inner: match[2],
  }));
}

function parsePlayerRows(page: string): TffRosterPlayer[] {
  const players: TffRosterPlayer[] = [];
  for (const rowMatch of page.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...rowMatch[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      .map((cell) => stripHtml(cell[1]));
    if (cells.length < 8 || !/^\d+$/.test(cells[0])) continue;
    const name = cells[1];
    const club = cells[4];
    if (!name || !club || /^(?:name-surname|oyuncu)$/i.test(name)) continue;
    players.push({
      name,
      club,
      contractStart: cells[6] ?? "",
      contractEnd: cells[7] ?? "",
      source: "player-search",
    });
  }
  return players;
}

function currentSeason(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "numeric",
  }).formatToParts(new Date());
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const startYear = month >= 7 ? year : year - 1;
  return `${startYear}-${String(startYear + 1).slice(-2)}`;
}

function normalizeSeason(value: string | undefined): string {
  const match = String(value ?? "").match(/\b(20\d{2})\s*[-–/]\s*(\d{2}|20\d{2})\b/);
  if (!match) return currentSeason();
  const start = Number(match[1]);
  const rawEnd = Number(match[2]);
  const end = rawEnd < 100 ? Math.floor(start / 100) * 100 + rawEnd : rawEnd;
  if (end < start || end > start + 2 || start < 1981 || start > 2100) return currentSeason();
  return `${start}-${String(end).slice(-2)}`;
}

function fullSeasonLabel(season: string): string {
  const start = Number(season.split("-")[0]);
  return `${start}-${start + 1}`;
}

function parseTffDate(value: string): number | null {
  const match = String(value ?? "").match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!match) return null;
  const [, day, month, year] = match;
  return Date.UTC(Number(year), Number(month) - 1, Number(day));
}

function seasonWindow(season: string): { start: number; end: number } {
  const startYear = Number(season.split("-")[0]);
  return {
    start: Date.UTC(startYear, 6, 1),
    end: Date.UTC(startYear + 1, 5, 30, 23, 59, 59, 999),
  };
}

function overlapsSeason(player: TffRosterPlayer, season: string): boolean {
  const range = seasonWindow(season);
  const start = parseTffDate(player.contractStart);
  const end = parseTffDate(player.contractEnd);
  if (start !== null && start > range.end) return false;
  if (end !== null && end < range.start) return false;
  return true;
}

function filterPlayersForClubAndSeason(
  players: TffRosterPlayer[],
  club: string,
  season: string,
): TffRosterPlayer[] {
  const target = clubKey(club);
  if (target.length < 3) return [];
  const seen = new Set<string>();
  return players.filter((player) => {
    const normalizedClub = clubKey(player.club);
    if (!normalizedClub.includes(target) || !overlapsSeason(player, season)) return false;
    const key = `${clubKey(player.name)}|${normalizedClub}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function searchPlayerClubOnce(query: string, season: string): Promise<TffRosterPlayer[]> {
  const jar = new Map<string, string>();
  let page = await requestTff(TFF_PLAYER_SEARCH_URL, jar);
  const switchTab = readFormFields(page);
  switchTab.set("__EVENTTARGET", `${PLAYER_FORM_PREFIX}tabArama`);
  switchTab.set("__EVENTARGUMENT", `${PLAYER_FORM_PREFIX}tabArama$Tab3`);
  page = await requestTff(TFF_PLAYER_SEARCH_URL, jar, "POST", switchTab);

  const search = readFormFields(page);
  const active = season === currentSeason();
  search.set(`${PLAYER_FORM_PREFIX}txtKulupAdi`, query);
  search.set(`${PLAYER_FORM_PREFIX}f2_Input`, active ? "Active" : "All");
  search.set(`${PLAYER_FORM_PREFIX}f2_text`, active ? "Active" : "All");
  search.set(`${PLAYER_FORM_PREFIX}f2_value`, active ? "1" : "0");
  search.set(`${PLAYER_FORM_PREFIX}f2_index`, active ? "1" : "0");
  search.set(`${PLAYER_FORM_PREFIX}ks_Input`, "Professional");
  search.set(`${PLAYER_FORM_PREFIX}ks_text`, "Professional");
  search.set(`${PLAYER_FORM_PREFIX}ks_value`, "P");
  search.set(`${PLAYER_FORM_PREFIX}ks_index`, "1");
  search.set(`${PLAYER_FORM_PREFIX}btnSearch2`, "Search");
  page = await requestTff(TFF_PLAYER_SEARCH_URL, jar, "POST", search);
  if (/<h1>\s*Hata!/i.test(page)) throw new Error("TFF oyuncu arama formu yanıt vermedi");

  const players: TffRosterPlayer[] = [];
  for (let pageNumber = 1; pageNumber <= MAX_MATCH_SEARCH_PAGES; pageNumber++) {
    players.push(...parsePlayerRows(page));
    const nextPage = parseNextGridPage(page);
    if (!nextPage || pageNumber === MAX_MATCH_SEARCH_PAGES) break;
    const nextForm = readFormFields(page);
    nextForm.set("__EVENTTARGET", nextPage.target);
    nextForm.set("__EVENTARGUMENT", nextPage.argument);
    page = await requestTff(TFF_PLAYER_SEARCH_URL, jar, "POST", nextForm);
  }
  const unique = new Map<string, TffRosterPlayer>();
  for (const player of players) unique.set(`${clubKey(player.name)}|${clubKey(player.club)}`, player);
  return [...unique.values()];
}

async function fetchTffPlayerRoster(club: string, season: string): Promise<TffRosterPlayer[]> {
  let players = await searchPlayerClubOnce(club, season);
  let filtered = filterPlayersForClubAndSeason(players, club, season);
  if (filtered.length) return filtered;

  // TFF bazı kulüp adlarında yalnızca şehir adıyla sonuç döndürebiliyor.
  const firstToken = club.trim().split(/\s+/)[0] ?? "";
  if (firstToken && clubKey(firstToken) !== clubKey(club)) {
    players = await searchPlayerClubOnce(firstToken, season);
    filtered = filterPlayersForClubAndSeason(players, club, season);
  }
  return filtered;
}

function parseMatchSearchRows(page: string, club: string): MatchSearchResult[] {
  const tableStart = page.search(/<table\b[^>]*id="[^"]*grdSonuc_ctl01"/i);
  if (tableStart < 0) return [];
  const tableEnd = page.indexOf("</table>", tableStart);
  const table = tableEnd >= 0 ? page.slice(tableStart, tableEnd + 8) : page.slice(tableStart);
  const target = clubKey(club);
  const matches: MatchSearchResult[] = [];

  for (const rowMatch of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = rowMatch[1];
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => stripHtml(cell[1]));
    if (!cells.length) continue;

    let id = "";
    const teams: string[] = [];
    for (const anchor of parseAnchors(row)) {
      const href = anchor.attrs.href ?? "";
      if (!id && /(?:pageId|pageID)=29/i.test(href)) {
        try {
          id = new URL(href, TFF_ORIGIN).searchParams.get("macId") ?? "";
        } catch {
          id = href.match(/[?&]macId=(\d+)/i)?.[1] ?? "";
        }
      }
      if (/kulupId=/i.test(href)) {
        const name = stripHtml(anchor.inner);
        if (name) teams.push(name);
      }
    }
    if (!id || !teams.length) continue;
    if (!teams.some((team) => clubKey(team).includes(target))) continue;

    const competition = cells.at(-1) ?? "";
    if (!isProfessionalCompetition(competition)) continue;
    matches.push({ id, teams, competition });
  }
  return matches;
}

function isProfessionalCompetition(value: string): boolean {
  const key = foldAsciiUpper(value);
  if (!key || /(U\d{1,2}|KADIN|GELISIM|AMATOR|BOLGESEL|PAF|ELIT)/.test(key)) return false;
  return /(SUPERLIG|[123]LIG|TURKIYEKUPASI|SUPERKUPA|PROFESYONEL)/.test(key);
}

function parseNextGridPage(page: string): { target: string; argument: string } | null {
  const footer = page.match(/<tfoot\b[\s\S]*?<\/tfoot>/i)?.[0];
  if (!footer) return null;
  const footerText = stripHtml(footer);
  const pageMatch = footerText.match(/\|\s*(\d+)\s*\/\s*(\d+)/) ??
    footerText.match(/Displaying\s+page\s+(\d+)\s+of\s+(\d+)/i);
  if (!pageMatch) return null;
  const currentPage = Number(pageMatch[1]);
  const lastPage = Number(pageMatch[2]);
  if (!Number.isFinite(currentPage) || currentPage >= lastPage) return null;

  for (const anchor of parseAnchors(footer)) {
    if (stripHtml(anchor.inner) !== String(currentPage + 1)) continue;
    const postback = (anchor.attrs.href ?? "").match(
      /__doPostBack\(\s*'([^']*)'\s*,\s*'([^']*)'\s*\)/i,
    );
    if (postback) return { target: postback[1], argument: postback[2] };
  }
  return null;
}

async function searchTffMatches(club: string, season: string): Promise<{ matches: MatchSearchResult[]; jar: Map<string, string> }> {
  const startYear = Number(season.split("-")[0]);
  const currentStartYear = Number(currentSeason().split("-")[0]);
  if (startYear < 1981 || startYear > currentStartYear) return { matches: [], jar: new Map() };

  const jar = new Map<string, string>();
  let page = await requestTff(TFF_MATCH_SEARCH_URL, jar, "GET", undefined, TFF_MATCH_SEARCH_URL);
  const form = readFormFields(page);
  const label = fullSeasonLabel(season);
  const seasonValue = String(startYear % 100);
  const seasonIndex = String(currentStartYear - startYear);
  form.set(`${MATCH_FORM_PREFIX}txtKulupAdi`, club);
  form.set(`${MATCH_FORM_PREFIX}SezonSelector3$combo_Input`, label);
  form.set(`${MATCH_FORM_PREFIX}SezonSelector3$combo_text`, label);
  form.set(`${MATCH_FORM_PREFIX}SezonSelector3$combo_value`, seasonValue);
  form.set(`${MATCH_FORM_PREFIX}SezonSelector3$combo_index`, seasonIndex);
  form.set(`${MATCH_FORM_PREFIX}durum_Input`, "Oynadığı..");
  form.set(`${MATCH_FORM_PREFIX}durum_text`, "Oynadığı..");
  form.set(`${MATCH_FORM_PREFIX}durum_value`, "P");
  form.set(`${MATCH_FORM_PREFIX}durum_index`, "1");
  form.set(`${MATCH_FORM_PREFIX}btnSave`, "Ara");
  page = await requestTff(TFF_MATCH_SEARCH_URL, jar, "POST", form, TFF_MATCH_SEARCH_URL);
  if (/<h1>\s*Hata!/i.test(page)) throw new Error("TFF maç arama formu yanıt vermedi");

  const matches: MatchSearchResult[] = [];
  for (let pageNumber = 1; pageNumber <= MAX_MATCH_SEARCH_PAGES; pageNumber++) {
    matches.push(...parseMatchSearchRows(page, club));
    const nextPage = parseNextGridPage(page);
    if (!nextPage || pageNumber === MAX_MATCH_SEARCH_PAGES) break;
    const nextForm = readFormFields(page);
    nextForm.set("__EVENTTARGET", nextPage.target);
    nextForm.set("__EVENTARGUMENT", nextPage.argument);
    page = await requestTff(TFF_MATCH_SEARCH_URL, jar, "POST", nextForm, TFF_MATCH_SEARCH_URL);
  }

  const unique = new Map<string, MatchSearchResult>();
  for (const match of matches) unique.set(match.id, match);
  return { matches: [...unique.values()].slice(0, MAX_MATCH_SHEETS), jar };
}

function getMatchTeamName(page: string, side: 1 | 2): string {
  for (const anchor of parseAnchors(page)) {
    if ((anchor.attrs.id ?? "").endsWith(`lnkTakim${side}`)) return stripHtml(anchor.inner);
  }
  return "";
}

function parseMatchSheetPlayers(page: string, club: string): TffRosterPlayer[] {
  const target = clubKey(club);
  const team1 = getMatchTeamName(page, 1);
  const team2 = getMatchTeamName(page, 2);
  const score = (name: string) => {
    const key = clubKey(name);
    if (!key || !target) return 0;
    if (key === target) return 100;
    if (key.includes(target)) return 80;
    if (target.includes(key)) return 50;
    return 0;
  };
  const score1 = score(team1);
  const score2 = score(team2);
  if (Math.max(score1, score2) < 50 || score1 === score2) return [];
  const side = score1 > score2 ? 1 : 2;
  const team = side === 1 ? team1 : team2;
  const players: TffRosterPlayer[] = [];
  const playerId = new RegExp(`grdTakim${side}_rpt(?:Kadrolar|Yedekler)_ctl\\d+_lnkOyuncu`, "i");

  for (const anchor of parseAnchors(page)) {
    if (!playerId.test(anchor.attrs.id ?? "")) continue;
    const name = stripHtml(anchor.inner);
    if (!name) continue;
    players.push({ name, club: team, contractStart: "", contractEnd: "", source: "match-sheet" });
  }
  return players;
}

async function mapLimit<T, R>(items: T[], limit: number, mapper: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (true) {
        const index = next++;
        if (index >= items.length) return;
        results[index] = await mapper(items[index]);
      }
    }),
  );
  return results;
}

async function fetchTffMatchRoster(club: string, season: string): Promise<TffRosterPlayer[]> {
  const { matches, jar } = await searchTffMatches(club, season);
  if (!matches.length) return [];
  const playersByMatch = await mapLimit(matches, MATCH_SHEET_CONCURRENCY, async (match) => {
    try {
      const url = `${TFF_ORIGIN}/Default.aspx?pageId=29&macId=${encodeURIComponent(match.id)}`;
      const page = await requestTff(url, jar, "GET", undefined, TFF_MATCH_SEARCH_URL);
      return parseMatchSheetPlayers(page, club);
    } catch {
      return [];
    }
  });
  const unique = new Map<string, TffRosterPlayer>();
  for (const player of playersByMatch.flat()) {
    const key = `${clubKey(player.name)}|${clubKey(player.club)}`;
    if (!unique.has(key)) unique.set(key, player);
  }
  return [...unique.values()];
}

function cacheKey(club: string, season: string, kind: "players" | "matches"): string {
  return `${kind}:${clubKey(club)}:${season}`;
}

function trimCache(): void {
  while (playersCache.size > MAX_CACHE_ENTRIES) {
    const first = playersCache.keys().next().value;
    if (first === undefined) return;
    playersCache.delete(first);
  }
}

async function cachedPlayers(
  key: string,
  ttlMs: number,
  staleMs: number,
  fetcher: () => Promise<TffRosterPlayer[]>,
): Promise<CacheResult> {
  const now = Date.now();
  const existing = playersCache.get(key);
  if (existing && existing.expiresAt > now) {
    playersCache.delete(key);
    playersCache.set(key, existing);
    return { players: existing.players, cached: true, stale: false };
  }

  const pending = pendingLookups.get(key);
  const shared = pending ?? (async () => {
    const players = await fetcher();
    const fetchedAt = Date.now();
    const effectiveTtl = players.length ? ttlMs : Math.min(ttlMs, EMPTY_CACHE_TTL_MS);
    playersCache.set(key, {
      players,
      expiresAt: fetchedAt + effectiveTtl,
      staleUntil: fetchedAt + Math.max(effectiveTtl, staleMs),
    });
    trimCache();
    return players;
  })();
  if (!pending) pendingLookups.set(key, shared);

  try {
    const players = await shared;
    return { players, cached: Boolean(pending), stale: false };
  } catch (err) {
    const staleEntry = playersCache.get(key);
    if (staleEntry && staleEntry.staleUntil > Date.now()) {
      return { players: staleEntry.players, cached: true, stale: true };
    }
    throw err;
  } finally {
    if (!pending && pendingLookups.get(key) === shared) pendingLookups.delete(key);
  }
}

function lettersOnly(value: string): string {
  return trUpper(value.normalize("NFC")).replace(/[^A-ZÇĞİIÖŞÜ]/g, "");
}

function nameVariants(name: string, isFullName: boolean): string[] {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return [];
  const variants = isFullName
    ? [parts.join(""), parts.at(-1) ?? ""]
    : [parts.at(-1) ?? "", parts.slice(-2).join(""), parts.join("")];
  return [...new Set(variants.filter(Boolean))];
}

function matchPlayers(
  players: TffRosterPlayer[],
  letters: string,
  isFullName: boolean,
): { mode: "exact" | "fold" | "none"; candidates: TffCandidate[] } {
  const exactTarget = sortKey(letters);
  const foldedTarget = foldKey(letters);
  const byAnswer = new Map<string, { candidate: TffCandidate; rank: number; priority: number }>();

  for (const player of players) {
    for (const variant of nameVariants(player.name, isFullName)) {
      const normalized = lettersOnly(variant);
      if (!normalized || normalized.length !== letters.length) continue;
      const exact = sortKey(normalized) === exactTarget;
      const folded = !exact && foldKey(normalized) === foldedTarget;
      if (!exact && !folded) continue;
      const upper = foldAsciiUpper(normalized);
      if (!upper) continue;
      const rank = exact ? 2 : 1;
      const priority = player.source === "player-search" ? 1 : 0;
      const current = byAnswer.get(upper);
      if (current && (current.rank > rank || (current.rank === rank && current.priority >= priority))) continue;
      byAnswer.set(upper, {
        rank,
        priority,
        candidate: {
          word: upper.toLowerCase(),
          upper,
          freq: rank * 1000 + priority * 10,
          tdk: false,
          wins: 0,
          displayName: player.name,
          source: player.source,
          matchMode: exact ? "exact" : "fold",
        },
      });
    }
  }

  const all = [...byAnswer.values()].sort(
    (a, b) => b.rank - a.rank || b.priority - a.priority || a.candidate.upper.localeCompare(b.candidate.upper, "tr-TR"),
  );
  const exact = all.filter((entry) => entry.rank === 2).map((entry) => entry.candidate);
  const folded = all.filter((entry) => entry.rank === 1).map((entry) => entry.candidate);
  if (exact.length) return { mode: "exact", candidates: exact };
  if (folded.length) return { mode: "fold", candidates: folded };
  return { mode: "none", candidates: [] };
}

function mergePlayers(...groups: TffRosterPlayer[][]): TffRosterPlayer[] {
  const byPlayer = new Map<string, TffRosterPlayer>();
  for (const player of groups.flat()) {
    const key = `${clubKey(player.name)}|${clubKey(player.club)}`;
    const previous = byPlayer.get(key);
    if (!previous || (player.source === "player-search" && previous.source !== "player-search")) {
      byPlayer.set(key, player);
    }
  }
  return [...byPlayer.values()];
}

export async function solveTffFootballer(input: {
  letters: string;
  club: string;
  season?: string;
  isFullName?: boolean;
}): Promise<TffSolveResult> {
  const letters = lettersOnly(input.letters);
  const club = String(input.club ?? "").trim();
  const season = normalizeSeason(input.season);
  if (club.length < 3 || club.length > 100) throw new Error("Geçersiz kulüp adı.");
  if (letters.length < 3 || letters.length > 20) throw new Error("Harf uzunluğu 3-20 arasında olmalı.");

  const current = season === currentSeason();
  const playerTtl = current ? PLAYER_CACHE_TTL_MS : HISTORICAL_PLAYER_CACHE_TTL_MS;
  const playerStale = current ? 48 * 60 * 60 * 1000 : 90 * 24 * 60 * 60 * 1000;
  let playerCache: CacheResult | null = null;
  let playerSearchError: unknown = null;

  try {
    playerCache = await cachedPlayers(
      cacheKey(club, season, "players"),
      playerTtl,
      playerStale,
      () => fetchTffPlayerRoster(club, season),
    );
  } catch (err) {
    playerSearchError = err;
  }

  const rosterPlayers = playerCache?.players ?? [];
  const rosterMatch = matchPlayers(rosterPlayers, letters, Boolean(input.isFullName));
  if (rosterMatch.candidates.length) {
    return {
      letters,
      mode: rosterMatch.mode,
      count: rosterMatch.candidates.length,
      best: rosterMatch.candidates[0] ?? null,
      candidates: rosterMatch.candidates,
      source: `TFF player search (${club})`,
      cached: Boolean(playerCache?.cached),
      ...(playerCache?.stale ? { stale: true } : {}),
      rosterCount: rosterPlayers.length,
    };
  }

  const matchTtl = current ? MATCH_CACHE_TTL_MS : HISTORICAL_MATCH_CACHE_TTL_MS;
  const matchStale = current ? 7 * 24 * 60 * 60 * 1000 : 180 * 24 * 60 * 60 * 1000;
  let matchCache: CacheResult | null = null;
  let matchSearchError: unknown = null;
  try {
    matchCache = await cachedPlayers(
      cacheKey(club, season, "matches"),
      matchTtl,
      matchStale,
      () => fetchTffMatchRoster(club, season),
    );
  } catch (err) {
    matchSearchError = err;
  }

  const allPlayers = mergePlayers(rosterPlayers, matchCache?.players ?? []);
  const match = matchPlayers(allPlayers, letters, Boolean(input.isFullName));
  if (!match.candidates.length && playerSearchError && matchSearchError) {
    throw new Error("TFF oyuncu ve maç kadrosu aramaları geçici olarak başarısız.");
  }
  const sources = new Set(match.candidates.map((candidate) => candidate.source));
  const sourceLabel = sources.has("match-sheet")
    ? `TFF match sheets (${club})`
    : `TFF player search (${club})`;

  return {
    letters,
    mode: match.mode,
    count: match.candidates.length,
    best: match.candidates[0] ?? null,
    candidates: match.candidates,
    source: sourceLabel,
    cached: Boolean(playerCache?.cached || matchCache?.cached),
    ...(playerCache?.stale || matchCache?.stale ? { stale: true } : {}),
    rosterCount: allPlayers.length,
  };
}
