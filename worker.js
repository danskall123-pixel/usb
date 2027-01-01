/* =============================================================================
   worker.js — Cloudflare Worker backend для Rust Wipe Hub (rustforcevipe.com)
   - GET /api/live    -> онлайн Steam (AppID 252490) + свежие патчи Facepunch
   - GET /api/servers -> живые серверы Rustoria + Facepunch Official + популярные
                         EU/US/RU сети (с кэшем 60 сек; при желании поддерживает
                         env.BATTLEMETRICS_TOKEN)
   - Остальные пути   -> статика из env.ASSETS
============================================================================= */

const STEAM_PLAYERS_URL = "https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid=252490";
const FACEPUNCH_MANIFEST_URL = "https://api.facepunch.com/api/public/manifest/?public_key=j0VF6sNnzn9rwt9qTZtI02zTYK8PRdN1";
const RUSTORIA_SERVERS_URL = "https://api.rustoria.co/servers";

const CACHE_TTL_SEC = 60;
const ALLOWED_TYPES = new Set(["all", "official", "community", "modded"]);

// Проверенный каталог популярных сетей (EU / US / RU) на случай, если нужна быстрая ссылка
const CURATED_SERVERS = [
  { id: "rustafied-eu-main", name: "Rustafied.com - EU Main", region: "EU", type: "official", rates: "x1", limit: "Без лимита", wipe: "Еженедельный (чт)", connect: "", url: "https://www.rustafied.com/servers", badge: "Rustafied" },
  { id: "rustafied-eu-med", name: "Rustafied.com - EU Medium", region: "EU", type: "official", rates: "x1", limit: "Без лимита", wipe: "Раз в 2 нед", connect: "", url: "https://www.rustafied.com/servers", badge: "Rustafied" },
  { id: "rustafied-eu-long", name: "Rustafied.com - EU Long", region: "EU", type: "official", rates: "x1", limit: "Без лимита", wipe: "Месячный", connect: "", url: "https://www.rustafied.com/servers", badge: "Rustafied" },
  { id: "rustafied-eu-trio", name: "Rustafied.com - EU Trio", region: "EU", type: "official", rates: "x1", limit: "Trio (3)", wipe: "Еженедельный", connect: "", url: "https://www.rustafied.com/servers", badge: "Rustafied" },
  { id: "rustafied-us-main", name: "Rustafied.com - US Main", region: "US", type: "official", rates: "x1", limit: "Без лимита", wipe: "Еженедельный (чт)", connect: "", url: "https://www.rustafied.com/servers", badge: "Rustafied" },
  { id: "rusticated-eu-main", name: "Rusticated.com - EU Main", region: "EU", type: "official", rates: "x1", limit: "Без лимита", wipe: "Еженедельный", connect: "", url: "https://rusticated.com/", badge: "Rusticated" },
  { id: "rusticated-us-main", name: "Rusticated.com - US Main", region: "US", type: "official", rates: "x1", limit: "Без лимита", wipe: "Еженедельный", connect: "", url: "https://rusticated.com/", badge: "Rusticated" },
  { id: "moose-eu-main", name: "Rusty Moose | EU Main", region: "EU", type: "official", rates: "x1", limit: "Без лимита", wipe: "Еженедельный", connect: "", url: "https://www.rustymoose.gg/", badge: "Rusty Moose" },
  { id: "moose-us-main", name: "Rusty Moose | US Main", region: "US", type: "official", rates: "x1", limit: "Без лимита", wipe: "Еженедельный", connect: "", url: "https://www.rustymoose.gg/", badge: "Rusty Moose" },
  { id: "magicrust-ru", name: "MagicRust | RU x2 / x5", region: "RU", type: "modded", rates: "x2–x5", limit: "Solo/Duo/Trio", wipe: "Каждые 3–7 дн", connect: "", url: "https://magicrust.ru/", badge: "MagicRust" },
  { id: "grandrust-ru", name: "GrandRust | RU Main x2", region: "RU", type: "modded", rates: "x2", limit: "Max 3 / No limit", wipe: "Еженедельный", connect: "", url: "https://grandrust.ru/", badge: "GrandRust" },
];

function jsonResponse(payload, status = 200, cacheSeconds = 0) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "X-Content-Type-Options": "nosniff",
  };
  if (cacheSeconds > 0) {
    headers["Cache-Control"] = `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}`;
  } else {
    headers["Cache-Control"] = "no-store";
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function handleOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
    },
  });
}

function stripHtml(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function mapRegion(raw) {
  const r = String(raw || "").trim().toLowerCase();
  if (r === "na" || r === "us") return "US";
  if (r === "eu") return "EU";
  if (r === "au" || r === "oce") return "AU";
  if (r === "sea" || r === "as" || r === "asia") return "AS";
  if (r === "ru") return "RU";
  if (r === "sa") return "SA";
  return r ? r.toUpperCase() : "EU";
}

async function fetchJson(url, headers = {}, timeoutMs = 8000) {
  const res = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": "RustWipeHub/2026 (+https://rustforcevipe.com)",
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

async function handleLive(request, ctx) {
  if (request.method === "OPTIONS") return handleOptions();
  if (request.method !== "GET") {
    return jsonResponse({ ok: false, error: "Метод не поддерживается" }, 405);
  }

  const reqUrl = new URL(request.url);
  const cacheKey = new Request(`${reqUrl.origin}/api/live`, { method: "GET" });
  const cache = caches.default;
  try {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  } catch (err) {
    console.warn(JSON.stringify({ event: "live_cache_match_error", message: String(err) }));
  }

  const [steamRes, fpRes] = await Promise.allSettled([
    fetchJson(STEAM_PLAYERS_URL),
    fetchJson(FACEPUNCH_MANIFEST_URL),
  ]);

  let steamOnline = null;
  if (steamRes.status === "fulfilled") {
    const cnt = steamRes.value?.response?.player_count;
    if (Number.isFinite(cnt)) steamOnline = cnt;
  } else {
    console.error(JSON.stringify({ event: "steam_players_error", message: String(steamRes.reason) }));
  }

  let officialServersCount = null;
  let blogs = [];
  if (fpRes.status === "fulfilled") {
    const official = fpRes.value?.Servers?.Official;
    if (Array.isArray(official)) officialServersCount = official.length;
    const rawBlogs = fpRes.value?.News?.Blogs;
    if (Array.isArray(rawBlogs)) {
      blogs = rawBlogs.slice(0, 4).map((b) => {
        const clean = stripHtml(b.SummaryHtml || b.Summary || "");
        const summary = clean.length > 165 ? clean.slice(0, 162).trimEnd() + "…" : clean;
        return {
          date: b.Date || "",
          title: b.Title || b.ShortName || "Обновление Rust",
          url: b.Url || (b.ShortName ? `https://rust.facepunch.com/blog/${b.ShortName}/` : "https://rust.facepunch.com/news"),
          summary,
        };
      });
    }
  } else {
    console.error(JSON.stringify({ event: "facepunch_manifest_error", message: String(fpRes.reason) }));
  }

  const response = jsonResponse(
    {
      ok: true,
      updatedAt: new Date().toISOString(),
      steamOnline,
      officialServersCount,
      blogs,
    },
    200,
    CACHE_TTL_SEC
  );

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(
      cache.put(cacheKey, response.clone()).catch((err) => {
        console.warn(JSON.stringify({ event: "live_cache_put_error", message: String(err) }));
      })
    );
  }
  return response;
}

function matchesCountry(serverRegion, filterCountry) {
  if (!filterCountry) return true;
  if (filterCountry === "DE" || filterCountry === "GB" || filterCountry === "FR") {
    return serverRegion === "EU" || serverRegion === filterCountry;
  }
  return serverRegion === filterCountry;
}

async function handleServers(request, env, ctx) {
  if (request.method === "OPTIONS") return handleOptions();
  if (request.method !== "GET") {
    return jsonResponse({ ok: false, error: "Метод не поддерживается" }, 405);
  }

  const reqUrl = new URL(request.url);
  const rawSearch = (reqUrl.searchParams.get("search") || "").trim().slice(0, 80);
  const rawCountry = (reqUrl.searchParams.get("country") || "").trim().toUpperCase();
  const country = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : "";
  const rawType = (reqUrl.searchParams.get("type") || "all").trim().toLowerCase();
  const type = ALLOWED_TYPES.has(rawType) ? rawType : "all";
  const sort = (reqUrl.searchParams.get("sort") || "name").trim();

  const cacheUrl = new URL(`${reqUrl.origin}/api/servers`);
  cacheUrl.searchParams.set("sort", sort);
  cacheUrl.searchParams.set("type", type);
  if (country) cacheUrl.searchParams.set("country", country);
  if (rawSearch) cacheUrl.searchParams.set("search", rawSearch.toLowerCase());
  const cacheKey = new Request(cacheUrl.toString(), { method: "GET" });

  const cache = caches.default;
  try {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  } catch (err) {
    console.warn(JSON.stringify({ event: "servers_cache_match_error", message: String(err) }));
  }

  // Необязательный режим: если когда-нибудь добавят BATTLEMETRICS_TOKEN в секреты Worker
  if (env && env.BATTLEMETRICS_TOKEN) {
    try {
      const bmUrl = new URL("https://api.battlemetrics.com/servers");
      bmUrl.searchParams.set("filter[game]", "rust");
      bmUrl.searchParams.set("filter[status]", "online");
      bmUrl.searchParams.set("page[size]", "50");
      bmUrl.searchParams.set("sort", sort === "rank" ? "rank" : "-players");
      if (rawSearch) bmUrl.searchParams.set("filter[search]", rawSearch);
      if (country && country !== "EU") bmUrl.searchParams.append("filter[countries][]", country);
      const bmData = await fetchJson(bmUrl.toString(), {
        Authorization: `Bearer ${env.BATTLEMETRICS_TOKEN}`,
      });
      const list = (bmData?.data || []).map((s) => {
        const a = s?.attributes || {};
        const d = a?.details || {};
        return {
          id: String(s?.id || ""),
          name: a.name || "—",
          region: a.country || "EU",
          type: d.rust_type || "community",
          rates: "x1",
          limit: d.rust_queued_players ? `Онлайн ${a.players}/${a.maxPlayers} (+${d.rust_queued_players})` : `Онлайн ${a.players}/${a.maxPlayers}`,
          wipe: d.rust_last_wipe || "",
          connect: a.ip && a.port ? `${a.ip}:${a.port}` : "",
          url: d.rust_url || `https://www.battlemetrics.com/servers/rust/${s?.id || ""}`,
          badge: "BattleMetrics",
        };
      });
      return jsonResponse({
        ok: true,
        source: "battlemetrics",
        steamOnline: null,
        updatedAt: new Date().toISOString(),
        count: list.length,
        servers: type === "all" ? list : list.filter((s) => s.type === type),
      }, 200, CACHE_TTL_SEC);
    } catch (err) {
      console.warn(JSON.stringify({ event: "bm_token_fallback", message: String(err) }));
    }
  }

  // Основной бесплатный источник без ключей: Rustoria API + Facepunch Official + Steam Online
  const [rustoriaRes, steamRes, fpRes] = await Promise.allSettled([
    fetchJson(RUSTORIA_SERVERS_URL),
    fetchJson(STEAM_PLAYERS_URL),
    fetchJson(FACEPUNCH_MANIFEST_URL),
  ]);

  let steamOnline = null;
  if (steamRes.status === "fulfilled" && Number.isFinite(steamRes.value?.response?.player_count)) {
    steamOnline = steamRes.value.response.player_count;
  }

  const combined = [];

  // 1) Живой список Rustoria API (27 серверов)
  if (rustoriaRes.status === "fulfilled" && Array.isArray(rustoriaRes.value)) {
    for (const r of rustoriaRes.value) {
      const sTypeRaw = String(r.serverType || "vanilla").toLowerCase();
      const sType = sTypeRaw === "vanilla" ? "official" : "modded";
      const gather = r.gatherRate ? `x${r.gatherRate}` : "x1";
      const limit = r.groupLimit ? `Max ${r.groupLimit}` : "Без лимита";
      combined.push({
        id: `rustoria-${r.id || r.name}`,
        name: `Rustoria.co - ${r.name}`,
        region: mapRegion(r.region),
        type: sType,
        rates: gather,
        limit,
        wipe: sType === "official" ? "По расписанию Rustoria" : "Регулярный",
        connect: "",
        url: "https://rustoria.co/servers",
        badge: "Rustoria Live",
      });
    }
  } else if (rustoriaRes.status === "rejected") {
    console.warn(JSON.stringify({ event: "rustoria_error", message: String(rustoriaRes.reason) }));
  }

  // 2) Проверенные популярные сети (EU / US / RU)
  for (const s of CURATED_SERVERS) {
    combined.push(s);
  }

  // 3) Реальные IP:Port официальных серверов из Facepunch Official Manifest
  if (fpRes.status === "fulfilled" && Array.isArray(fpRes.value?.Servers?.Official)) {
    const officials = fpRes.value.Servers.Official.slice(0, 18);
    officials.forEach((srv, idx) => {
      if (!srv || !srv.Address) return;
      const addr = `${srv.Address}:${srv.Port || 28015}`;
      combined.push({
        id: `fp-official-${idx + 1}`,
        name: `Facepunch Official #${idx + 1}`,
        region: idx < 6 ? "EU" : idx < 12 ? "US" : "AU",
        type: "official",
        rates: "x1",
        limit: "Без лимита",
        wipe: "Force Wipe (мес.)",
        connect: addr,
        url: "https://rust.facepunch.com/",
        badge: "Facepunch",
      });
    });
  } else if (fpRes.status === "rejected") {
    console.warn(JSON.stringify({ event: "facepunch_servers_error", message: String(fpRes.reason) }));
  }

  const q = rawSearch.toLowerCase();
  let filtered = combined.filter((s) => {
    const okType = type === "all" || s.type === type;
    const okCountry = matchesCountry(s.region, country);
    const okSearch = !q || `${s.name} ${s.badge} ${s.limit} ${s.rates} ${s.region} ${s.connect}`.toLowerCase().includes(q);
    return okType && okCountry && okSearch;
  });

  if (sort === "name" || sort === "rank") {
    filtered.sort((a, b) => a.name.localeCompare(b.name, "ru"));
  }
  filtered = filtered.slice(0, 60);

  const response = jsonResponse(
    {
      ok: true,
      source: "rustoria+facepunch+steam",
      steamOnline,
      updatedAt: new Date().toISOString(),
      count: filtered.length,
      servers: filtered,
    },
    200,
    CACHE_TTL_SEC
  );

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(
      cache.put(cacheKey, response.clone()).catch((err) => {
        console.warn(JSON.stringify({ event: "servers_cache_put_error", message: String(err) }));
      })
    );
  }
  return response;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/live") {
      return handleLive(request, ctx);
    }
    if (url.pathname === "/api/servers") {
      return handleServers(request, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
