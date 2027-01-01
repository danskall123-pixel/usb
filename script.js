/* =============================================================================
   script.js — логика сайта Rust Wipe Hub (обновление 2026)
   -----------------------------------------------------------------------------
     1) Навигация по вкладкам (SPA-стиль, #hash-роутинг, ARIA tablist)
     2) Счётчик до force wipe (первый четверг месяца, 19:00 UTC)
     3) Мета 2025–2026, биомы (вкл. Джунгли и Deep Sea), ресурсы, монументы + поиск
     4) Живой список серверов через Cloudflare Worker (/api/servers) + копирование IP
     5) Интерактивная 3D-карта по сиду (Three.js + OrbitControls, multi-CDN fallback)
     6) Точные калькуляторы рейда (со сравнением) и апкипа (шкалы + налог кланов 2026)
     7) Процедурный атмосферный звук (Web Audio API)
============================================================================= */

/* =============================================================================
   1. НАВИГАЦИЯ ПО ВКЛАДКАМ
============================================================================= */
const tabs = Array.from(document.querySelectorAll('.tab'));
const panels = Array.from(document.querySelectorAll('.panel'));
let mapInitialized = false;
let serversLoaded = false;

function activateTab(name, { focus = false, updateHash = true } = {}) {
  tabs.forEach((tab) => {
    const isActive = tab.dataset.tab === name;
    tab.setAttribute('aria-selected', String(isActive));
    tab.tabIndex = isActive ? 0 : -1;
    if (isActive && focus) tab.focus();
  });
  panels.forEach((panel) => {
    const isActive = panel.id === `panel-${name}`;
    panel.classList.toggle('is-active', isActive);
    panel.hidden = !isActive;
  });

  if (updateHash) history.replaceState(null, '', `#${name}`);

  if (name === 'map' && !mapInitialized) {
    mapInitialized = true;
    initMap();
  }

  if (name === 'servers' && !serversLoaded) {
    serversLoaded = true;
    loadLiveServers();
  }
}

tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => activateTab(tab.dataset.tab, { focus: false }));
  tab.addEventListener('keydown', (e) => {
    let newIndex = null;
    if (e.key === 'ArrowRight') newIndex = (index + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') newIndex = (index - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') newIndex = 0;
    else if (e.key === 'End') newIndex = tabs.length - 1;
    if (newIndex !== null) {
      e.preventDefault();
      activateTab(tabs[newIndex].dataset.tab, { focus: true });
    }
  });
});

/* =============================================================================
   2. СЧЁТЧИК ДО FORCE WIPE
============================================================================= */
const WIPE_HOUR_UTC = 19;

function firstThursdayUTC(year, month) {
  const firstDow = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const offset = (4 - firstDow + 7) % 7;
  return new Date(Date.UTC(year, month, 1 + offset, WIPE_HOUR_UTC, 0, 0));
}

function getUpcomingWipes(count) {
  const now = new Date();
  const result = [];
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth();

  while (result.length < count) {
    const wipe = firstThursdayUTC(year, month);
    if (wipe.getTime() > now.getTime()) result.push(wipe);
    month += 1;
    if (month > 11) { month = 0; year += 1; }
  }
  return result;
}

const localDateFmt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'long', year: 'numeric', weekday: 'short' });
const localTimeFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const utcFmt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const pad = (n) => String(n).padStart(2, '0');
const el = (id) => document.getElementById(id);

const hero = el('hero');
const cdDays = el('cd-days');
const cdHours = el('cd-hours');
const cdMins = el('cd-mins');
const cdSecs = el('cd-secs');

function humanizeLeft(ms) {
  if (ms <= 0) return 'идёт';
  const d = Math.floor(ms / 86400000);
  const h = Math.floor((ms % 86400000) / 3600000);
  if (d > 0) return `${d} д ${h} ч`;
  const m = Math.floor((ms % 3600000) / 60000);
  return `${h} ч ${m} мин`;
}

let currentTarget = null;

function renderWipeMeta() {
  const upcoming = getUpcomingWipes(6);
  currentTarget = upcoming[0];

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'локальный';
  el('tz-name').textContent = `(${tz})`;
  el('wipe-local').textContent = `${localDateFmt.format(currentTarget)}, ${localTimeFmt.format(currentTarget)}`;
  el('wipe-utc').textContent = `${utcFmt.format(currentTarget)} UTC`;

  const tbody = el('wipe-table');
  tbody.innerHTML = '';
  upcoming.forEach((wipe, i) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="tabular">${i + 1}</td>
      <td>${localDateFmt.format(wipe)}</td>
      <td class="tabular">${localTimeFmt.format(wipe)}</td>
      <td class="tabular">${utcFmt.format(wipe)}</td>
      <td class="tabular">${humanizeLeft(wipe.getTime() - Date.now())}</td>`;
    tbody.appendChild(tr);
  });
}

function tickCountdown() {
  if (!currentTarget) return;
  const diff = currentTarget.getTime() - Date.now();
  if (diff <= 0) {
    hero.classList.add('is-live');
    if (diff < -2 * 60 * 1000) {
      hero.classList.remove('is-live');
      renderWipeMeta();
    }
    return;
  }

  hero.classList.remove('is-live');
  cdDays.textContent = pad(Math.floor(diff / 86400000));
  cdHours.textContent = pad(Math.floor((diff % 86400000) / 3600000));
  cdMins.textContent = pad(Math.floor((diff % 3600000) / 60000));
  cdSecs.textContent = pad(Math.floor((diff % 60000) / 1000));
}

/* =============================================================================
   3. РЕНДЕР ДАННЫХ (мета 2026, биомы, ресурсы, монументы + поиск)
============================================================================= */
const svgWrap = (inner) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
const BIOME_ICONS = {
  temperate: '<path d="M12 22v-4"/><path d="M12 18l-5-4h3l-4-4h3L9 3h6l-3 7h3l-4 4h3z"/>',
  arid: '<path d="M10 22V6a2 2 0 1 1 4 0v10"/><path d="M10 13H7a2 2 0 0 1-2-2V9"/><path d="M14 11h3a2 2 0 0 1 2 2v2"/><path d="M7 22h10"/>',
  arctic: '<path d="M12 2v20M3 7l18 10M21 7L3 17"/><path d="M9 4l3 2 3-2M9 20l3-2 3 2"/>',
  tundra: '<path d="M2 20l6-11 4 6 3-4 7 9z"/>',
  jungle: '<path d="M12 22V9"/><path d="M12 10c-4 0-7-2-8-6 4 0 7 2 8 6z"/><path d="M12 10c4 0 7-2 8-6-4 0-7 2-8 6z"/><path d="M12 15c-3 0-6-1.5-7-4.5 3.5 0 6 1.5 7 4.5z"/><path d="M12 15c3 0 6-1.5 7-4.5-3.5 0-6 1.5-7 4.5z"/>',
  'deep-sea': '<path d="M2 16c2 2 4 2 6 0s4-2 6 0 4 2 6 0"/><path d="M2 20c2 2 4 2 6 0s4-2 6 0 4 2 6 0"/><path d="M4 12l8-8 5 8z"/>',
};
const RES_ICONS = {
  wood: '<ellipse cx="5" cy="12" rx="2" ry="4"/><path d="M5 8h11a4 4 0 0 1 0 8H5"/>',
  stone: '<path d="M6 20l-3-8 5-6 8 2 3 7-6 5z"/>',
  'metal-ore': '<path d="M12 3l8 4v10l-8 4-8-4V7z"/><path d="M12 3v18M4 7l8 4 8-4"/>',
  'sulfur-ore': '<path d="M9 3h6M10 3v6l-5 9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1l-5-9V3"/>',
  cloth: '<rect x="6" y="4" width="12" height="16" rx="1"/><path d="M6 9h12M6 15h12"/>',
  leather: '<path d="M5 4c4-2 10-2 14 0-1 5-1 11-4 16-2 2-4 2-6 0C6 15 6 9 5 4z"/>',
  lowgrade: '<path d="M12 3s6 6 6 11a6 6 0 0 1-12 0c0-5 6-11 6-11z"/>',
  crude: '<path d="M12 3s6 7 6 11a6 6 0 1 1-12 0c0-4 6-11 6-11z"/>',
  scrap: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  components: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  hqm: '<path d="M12 2l8 4-8 4-8-4z"/><path d="M4 12l8 4 8-4M4 17l8 4 8-4"/>',
};
const FALLBACK_ICON = '<rect x="4" y="4" width="16" height="16" rx="2"/>';
const biomeIcon = (id) => svgWrap(BIOME_ICONS[id] || FALLBACK_ICON);
const resIcon = (id) => svgWrap(RES_ICONS[id] || FALLBACK_ICON);

const TONE_CLS = { green: 'badge--green', blue: 'badge--blue', red: 'badge--red', safe: 'badge--safe' };

function renderMetaUpdates() {
  const grid = el('meta-updates-grid');
  if (!grid || typeof META_UPDATES_2026 === 'undefined') return;
  grid.innerHTML = META_UPDATES_2026.map((item) => `
    <article class="card meta-card">
      <div class="meta-card__head">
        <h3>${item.title}</h3>
        <span class="badge ${TONE_CLS[item.tone] || 'badge--safe'}"><span class="dot" aria-hidden="true"></span>${item.badge}</span>
      </div>
      <p>${item.desc}</p>
    </article>`).join('');
}

function renderBiomes() {
  const grid = el('biomes-grid');
  if (!grid || typeof BIOMES === 'undefined') return;
  grid.innerHTML = BIOMES.map((b) => `
    <article class="card">
      <div class="biome-head">
        <span class="biome-ic">${biomeIcon(b.id)}</span>
        <div>
          <h3 style="color:var(--color-primary); font-size:1.1rem; margin:0">${b.nameRu}</h3>
          <p style="color:var(--color-fg-muted); margin:0; font-size:0.82rem">${b.name}</p>
        </div>
      </div>
      <p><strong>Климат:</strong> ${b.climate}</p>
      <p><strong>Ресурсы:</strong> ${b.resources}</p>
      <p><strong>Живность:</strong> ${b.animals}</p>
      <p style="color:var(--color-fg-muted)"><strong style="color:var(--color-secondary)">Совет:</strong> ${b.tips}</p>
    </article>`).join('');
}

function renderResources() {
  const tbody = el('resources-table');
  if (!tbody || typeof RESOURCES === 'undefined') return;
  tbody.innerHTML = RESOURCES.map((r) => `
    <tr>
      <td><div class="res-name">${resIcon(r.id)}<span><strong>${r.nameRu}</strong><br><span style="color:var(--color-fg-muted); font-size:0.78rem">${r.name}</span></span></div></td>
      <td>${r.source}</td>
      <td>${r.where}</td>
      <td style="color:var(--color-fg-muted)">${r.tip}</td>
    </tr>`).join('');
}

const TIER_META = {
  0: { label: 'Сейф-зона', cls: 'badge--safe' },
  1: { label: 'Tier 1', cls: 'badge--green' },
  2: { label: 'Tier 2', cls: 'badge--blue' },
  3: { label: 'Tier 3', cls: 'badge--red' },
};
const CARD_META = {
  none:  { label: 'Без карты', cls: 'badge--safe' },
  green: { label: 'Зелёная карта', cls: 'badge--green' },
  blue:  { label: 'Синяя карта', cls: 'badge--blue' },
  red:   { label: 'Красная карта', cls: 'badge--red' },
};
const RAD_META = {
  none:   { label: 'Без радиации', cls: 'badge--safe' },
  low:    { label: 'Радиация: низкая', cls: 'badge--green' },
  medium: { label: 'Радиация: средняя', cls: 'badge--blue' },
  high:   { label: 'Радиация: высокая', cls: 'badge--red' },
};

function badge(meta) {
  return `<span class="badge ${meta.cls}"><span class="dot" aria-hidden="true"></span>${meta.label}</span>`;
}

let activeMonumentTier = 'all';

function renderMonuments(tierFilter = activeMonumentTier) {
  activeMonumentTier = tierFilter;
  const grid = el('monuments-grid');
  if (!grid || typeof MONUMENTS === 'undefined') return;

  const query = (el('monument-search')?.value || '').trim().toLowerCase();
  const list = MONUMENTS.filter((m) => {
    const matchTier = tierFilter === 'all' || String(m.tier) === String(tierFilter);
    const matchQuery = !query || `${m.nameRu} ${m.name} ${m.loot} ${m.notes}`.toLowerCase().includes(query);
    return matchTier && matchQuery;
  });

  if (list.length === 0) {
    grid.innerHTML = `<p style="color:var(--color-fg-muted)">Нет монументов под выбранный фильтр или поиск.</p>`;
    return;
  }

  grid.innerHTML = list.map((m) => `
    <article class="card">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:var(--space-sm)">
        <div>
          <h3 style="color:var(--color-fg); font-size:1.05rem; margin-bottom:2px">${m.nameRu}</h3>
          <p style="color:var(--color-fg-muted); margin:0; font-size:0.78rem">${m.name}</p>
        </div>
        ${badge(TIER_META[m.tier] || TIER_META[0])}
      </div>

      <div style="display:flex; flex-wrap:wrap; gap:6px; margin:var(--space-md) 0">
        ${badge(CARD_META[m.card] || CARD_META.none)}
        ${badge(RAD_META[m.radiation] || RAD_META.none)}
        ${m.safe ? badge({ label: 'Новичку ок', cls: 'badge--green' }) : badge({ label: 'Опасно новичку', cls: 'badge--red' })}
      </div>

      <dl style="margin:0; display:grid; grid-template-columns:auto 1fr; gap:4px var(--space-sm); font-size:0.85rem">
        <dt style="color:var(--color-fg-muted)">Учёные:</dt><dd style="margin:0">${m.scientists}</dd>
        <dt style="color:var(--color-fg-muted)">Предохранители:</dt><dd style="margin:0">${m.fuses}</dd>
        <dt style="color:var(--color-fg-muted)">Рециклер:</dt><dd style="margin:0">${m.recycler ? 'есть' : 'нет'}</dd>
        <dt style="color:var(--color-fg-muted)">Награда:</dt><dd style="margin:0">${m.reward}</dd>
      </dl>

      <p style="margin:var(--space-md) 0 var(--space-xs)"><strong>Лут:</strong> ${m.loot}</p>
      <p style="color:var(--color-fg-muted); font-size:0.85rem; margin:0">${m.notes}</p>
    </article>`).join('');
}

document.querySelectorAll('.filter [data-tier]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter [data-tier]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    btn.setAttribute('aria-pressed', 'true');
    renderMonuments(btn.dataset.tier);
  });
});

el('monument-search')?.addEventListener('input', () => renderMonuments(activeMonumentTier));

const SERVER_GROUPS = [
  { key: 'type',  title: 'Тип сервера' },
  { key: 'mode',  title: 'Режим геймплея' },
  { key: 'limit', title: 'Лимит группы' },
  { key: 'wipe',  title: 'Частота вайпа' },
];

function renderServers() {
  const root = el('servers-root');
  if (!root || typeof SERVERS === 'undefined') return;

  root.innerHTML = SERVER_GROUPS.map((g) => {
    const items = SERVERS.filter((s) => s.group === g.key);
    if (items.length === 0) return '';
    const cards = items.map((s) => `
      <article class="card">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:var(--space-sm)">
          <div>
            <h3 style="color:var(--color-fg); font-size:1.05rem; margin-bottom:2px">${s.nameRu}</h3>
            <p style="color:var(--color-fg-muted); margin:0; font-size:0.78rem">${s.name}</p>
          </div>
          <span class="badge ${TONE_CLS[s.tone] || 'badge--safe'}"><span class="dot" aria-hidden="true"></span>${s.tag}</span>
        </div>
        <p style="margin:var(--space-md) 0 var(--space-xs)">${s.desc}</p>
        <p style="color:var(--color-fg-muted); font-size:0.85rem; margin:0"><strong style="color:var(--color-secondary)">Кому:</strong> ${s.tip}</p>
      </article>`).join('');
    return `
      <h3 style="margin:var(--space-2xl) 0 var(--space-md); color:var(--color-primary)">${g.title}</h3>
      <div class="grid grid--auto">${cards}</div>`;
  }).join('');
}

/* =============================================================================
   4. ЖИВОЙ СПИСОК СЕРВЕРОВ (через Cloudflare Worker /api/servers)
============================================================================= */
const BM_TYPE_META = {
  official:  { label: 'Официальный', cls: 'badge--green' },
  community: { label: 'Комьюнити',   cls: 'badge--blue' },
  modded:    { label: 'Модовый',     cls: 'badge--red' },
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function wipeAgo(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return '—';
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  const date = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit' }).format(d);
  if (days <= 0) return `${date} (сегодня)`;
  if (days === 1) return `${date} (вчера)`;
  return `${date} (${days} дн назад)`;
}

async function copyConnectCommand(text, btn) {
  const original = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Скопировано!';
    btn.classList.add('is-copied');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    btn.textContent = 'Скопировано!';
    btn.classList.add('is-copied');
  }
  setTimeout(() => {
    btn.textContent = original;
    btn.classList.remove('is-copied');
  }, 1600);
}

async function loadLiveServers() {
  const status = el('sv-status');
  const tbody = el('sv-tbody');
  if (!status || !tbody) return;

  const search = el('sv-search').value.trim();
  const country = el('sv-region').value;
  const type = el('sv-type').value;
  const sort = el('sv-sort').value;

  status.textContent = 'Загрузка серверов…';
  tbody.setAttribute('aria-busy', 'true');
  tbody.innerHTML = Array.from({ length: 6 }).map(() =>
    `<tr>${'<td><div class="sk-line"></div></td>'.repeat(6)}</tr>`).join('');

  const apiUrl = new URL('/api/servers', location.origin);
  apiUrl.searchParams.set('sort', sort);
  apiUrl.searchParams.set('type', type);
  if (search) apiUrl.searchParams.set('search', search);
  if (country) apiUrl.searchParams.set('country', country);

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const res = await fetch(apiUrl.toString(), { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    clearTimeout(timer);

    const json = await res.json();
    if (!res.ok || !json.ok) {
      throw new Error(json.error || `HTTP ${res.status}`);
    }

    const list = Array.isArray(json.servers) ? json.servers : [];
    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="color:var(--color-fg-muted)">Ничего не найдено. Смягчите фильтры и попробуйте снова.</td></tr>`;
      status.textContent = 'Серверы не найдены.';
      tbody.removeAttribute('aria-busy');
      return;
    }

    tbody.innerHTML = list.map((s, idx) => {
      const t = BM_TYPE_META[s.type] || { label: s.type || '—', cls: 'badge--safe' };
      const subParts = [s.badge, s.wipe].filter(Boolean).map(escapeHtml);
      const subLine = subParts.length ? `<div class="sv-sub">${subParts.join(' · ')}</div>` : '';
      const connectCmd = s.connect ? `client.connect ${s.connect}` : '';
      const actionHtml = connectCmd
        ? `<button type="button" class="copy-ip-btn" data-connect="${escapeHtml(connectCmd)}" title="${escapeHtml(connectCmd)}">Копировать IP</button>`
        : `<a class="copy-ip-btn" href="${escapeHtml(s.url)}" target="_blank" rel="noopener">Открыть ↗</a>`;
      return `
        <tr>
          <td class="tabular">${idx + 1}</td>
          <td>
            <a class="sv-name" href="${escapeHtml(s.url)}" target="_blank" rel="noopener">${escapeHtml(s.name)}</a>
            ${subLine}
          </td>
          <td><strong>${escapeHtml(s.rates || 'x1')}</strong><div class="sv-sub">${escapeHtml(s.limit || '—')}</div></td>
          <td>${escapeHtml(s.region || '—')}</td>
          <td><span class="badge ${t.cls}"><span class="dot" aria-hidden="true"></span>${t.label}</span></td>
          <td>${actionHtml}</td>
        </tr>`;
    }).join('');

    tbody.querySelectorAll('button.copy-ip-btn').forEach((btn) => {
      btn.addEventListener('click', () => copyConnectCommand(btn.dataset.connect, btn));
    });

    const now = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date());
    const onlinePart = Number.isFinite(json.steamOnline)
      ? ` · онлайн Rust в Steam: ${json.steamOnline.toLocaleString('ru-RU')}`
      : '';
    status.textContent = `Показано ${list.length} серверов${onlinePart} · обновлено в ${now}`;
    tbody.removeAttribute('aria-busy');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" style="color:var(--color-fg-muted)">Не удалось загрузить список (${escapeHtml(err.message)}). Попробуйте позже.</td></tr>`;
    status.textContent = 'Ошибка загрузки серверов.';
    tbody.removeAttribute('aria-busy');
  }
}

async function loadLiveTelemetry() {
  const pill = el('live-online');
  const pillText = el('live-online-text');
  const newsGrid = el('live-news-grid');

  try {
    const res = await fetch('/api/live', { headers: { Accept: 'application/json' } });
    if (!res.ok) return;
    const json = await res.json();
    if (!json.ok) return;

    if (pill && pillText && Number.isFinite(json.steamOnline)) {
      const extra = Number.isFinite(json.officialServersCount)
        ? ` · ${json.officialServersCount} офиц. серверов`
        : '';
      pillText.textContent = `${json.steamOnline.toLocaleString('ru-RU')} игроков онлайн в Rust${extra}`;
      pill.hidden = false;
    }

    if (newsGrid && Array.isArray(json.blogs) && json.blogs.length > 0) {
      newsGrid.innerHTML = json.blogs.map((b) => {
        let dateStr = '';
        if (b.date) {
          const d = new Date(b.date);
          if (!isNaN(d)) {
            dateStr = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'short', year: 'numeric' }).format(d);
          }
        }
        return `
          <article class="card meta-card">
            <div class="meta-card__head">
              <h3><a class="sv-name" href="${escapeHtml(b.url)}" target="_blank" rel="noopener">${escapeHtml(b.title)}</a></h3>
              ${dateStr ? `<span class="badge badge--blue"><span class="dot" aria-hidden="true"></span>${escapeHtml(dateStr)}</span>` : ''}
            </div>
            <p>${escapeHtml(b.summary || 'Официальный девблог Facepunch Studios.')}</p>
            <a href="${escapeHtml(b.url)}" target="_blank" rel="noopener" style="font-size:0.82rem">Читать на facepunch.com ↗</a>
          </article>`;
      }).join('');
    }
  } catch {
    // Телеметрия опциональна — не ломаем основной сайт при сбое сети
  }
}

(function wireServerFilters() {
  const refresh = el('sv-refresh');
  if (!refresh) return;
  refresh.addEventListener('click', loadLiveServers);
  ['sv-region', 'sv-type', 'sv-sort'].forEach((id) => {
    const node = el(id);
    if (node) node.addEventListener('change', loadLiveServers);
  });
  const searchInput = el('sv-search');
  if (searchInput) {
    let deb;
    searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadLiveServers(); } });
    searchInput.addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(loadLiveServers, 550); });
  }
})();

/* =============================================================================
   5. ИНТЕРАКТИВНАЯ 3D-КАРТА ОСТРОВА ПО СИДУ (Three.js + OrbitControls)
   Загрузка с multi-CDN fallback (esm.sh -> jsDelivr/+esm) — без importmap.
============================================================================= */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNoise2D(seed) {
  const rng = mulberry32(seed);
  const gridSize = 64;
  const grid = new Float32Array(gridSize * gridSize);
  for (let i = 0; i < grid.length; i++) grid[i] = rng();

  const at = (ix, iy) => {
    const x = ((ix % gridSize) + gridSize) % gridSize;
    const y = ((iy % gridSize) + gridSize) % gridSize;
    return grid[y * gridSize + x];
  };
  const smooth = (t) => t * t * (3 - 2 * t);

  return (x, y) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = smooth(x - ix);
    const fy = smooth(y - iy);
    const v00 = at(ix, iy);
    const v10 = at(ix + 1, iy);
    const v01 = at(ix, iy + 1);
    const v11 = at(ix + 1, iy + 1);
    const nx0 = v00 + (v10 - v00) * fx;
    const nx1 = v01 + (v11 - v01) * fx;
    return nx0 + (nx1 - nx0) * fy;
  };
}

async function loadThreeModules() {
  const withTimeout = (promise, ms) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]);
  const cdns = [
    ['https://esm.sh/three@0.170.0', 'https://esm.sh/three@0.170.0/examples/jsm/controls/OrbitControls.js'],
    ['https://cdn.jsdelivr.net/npm/three@0.170.0/+esm', 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/controls/OrbitControls.js/+esm'],
  ];

  let lastErr;
  for (const [threeUrl, controlsUrl] of cdns) {
    try {
      const THREE = await withTimeout(import(threeUrl), 9000);
      const { OrbitControls } = await withTimeout(import(controlsUrl), 9000);
      return { THREE, OrbitControls };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Three.js CDN unavailable');
}

async function initMap() {
  const stage = el('map-stage');
  const hint = el('map-hint');
  const fallback = el('map-fallback');

  try {
    const testCanvas = document.createElement('canvas');
    const gl = testCanvas.getContext('webgl') || testCanvas.getContext('experimental-webgl');
    if (!gl) throw new Error('no webgl');
  } catch {
    stage.classList.add('is-fallback');
    hint.style.display = 'none';
    return;
  }

  let THREE, OrbitControls;
  try {
    ({ THREE, OrbitControls } = await loadThreeModules());
  } catch {
    stage.classList.add('is-fallback');
    hint.style.display = 'none';
    if (fallback) {
      fallback.innerHTML = '<div><p><strong>Не удалось загрузить 3D-движок.</strong></p>'
        + '<p>Проверьте интернет-соединение или блокировщики CDN и обновите страницу.</p></div>';
    }
    return;
  }

  const width = Math.max(320, stage.clientWidth);
  const height = Math.max(300, stage.clientHeight);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x161412);
  scene.fog = new THREE.Fog(0x161412, 75, 195);

  const camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 1000);
  const defaultCamPos = new THREE.Vector3(0, 56, 78);
  camera.position.copy(defaultCamPos);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(width, height);
  stage.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 30;
  controls.maxDistance = 155;
  controls.maxPolarAngle = Math.PI / 2.12;

  const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  controls.autoRotate = !prefersReduced;
  controls.autoRotateSpeed = 0.65;

  const rotateBtn = el('map-rotate');
  if (rotateBtn) {
    rotateBtn.setAttribute('aria-pressed', String(controls.autoRotate));
    rotateBtn.addEventListener('click', () => {
      controls.autoRotate = !controls.autoRotate;
      rotateBtn.setAttribute('aria-pressed', String(controls.autoRotate));
    });
  }

  el('map-reset')?.addEventListener('click', () => {
    camera.position.copy(defaultCamPos);
    controls.target.set(0, 0, 0);
    controls.update();
  });

  // Свет
  scene.add(new THREE.HemisphereLight(0xffedd5, 0x1c1917, 0.7));
  const sun = new THREE.DirectionalLight(0xf97316, 1.35);
  sun.position.set(-48, 65, 36);
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0x60a5fa, 0.45);
  rim.position.set(50, 28, -45);
  scene.add(rim);

  const SIZE = 104;
  const SEG = 112;
  const SEA_LEVEL = 1.6;
  let landMesh = null;
  let markersGroup = new THREE.Group();
  scene.add(markersGroup);

  const seaGeo = new THREE.PlaneGeometry(SIZE * 2.4, SIZE * 2.4, 32, 32);
  seaGeo.rotateX(-Math.PI / 2);
  const seaMat = new THREE.MeshStandardMaterial({
    color: 0x0c2233,
    transparent: true,
    opacity: 0.78,
    roughness: 0.25,
    metalness: 0.35,
  });
  const sea = new THREE.Mesh(seaGeo, seaMat);
  sea.position.y = SEA_LEVEL;
  scene.add(sea);

  function buildIsland(seedNum) {
    const seed = Math.max(1, Math.floor(Number(seedNum) || 2026));
    const noise = makeNoise2D(seed);
    const moistureNoise = makeNoise2D(seed + 1337);
    const rng = mulberry32(seed + 9001);

    if (landMesh) {
      scene.remove(landMesh);
      landMesh.geometry.dispose();
    }
    while (markersGroup.children.length > 0) {
      const ch = markersGroup.children.pop();
      if (ch.geometry) ch.geometry.dispose();
    }

    const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const half = SIZE / 2;
    const c = new THREE.Color();

    const heightAt = (x, z) => {
      const dist = Math.sqrt(x * x + z * z) / half;
      const coastWarp = (noise(x * 0.04 + 10, z * 0.04 + 10) - 0.5) * 0.35;
      const mask = Math.max(0, 1 - Math.pow(dist + coastWarp, 1.85));
      const fbm =
        noise(x * 0.045, z * 0.045) * 0.55 +
        noise(x * 0.1 + 31, z * 0.1 + 17) * 0.3 +
        noise(x * 0.22 + 7, z * 0.22 + 53) * 0.15;
      const ridges = Math.pow(fbm, 1.25) * 24;
      return mask * (2.5 + ridges);
    };

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = heightAt(x, z);
      pos.setY(i, h);

      // Биомы по высоте, широте (z) и влажности
      const lat = z / half; // -1 север (снег) .. +1 юг (джунгли/пустыня)
      const moist = moistureNoise(x * 0.035 + 5, z * 0.035 + 9);

      if (h < SEA_LEVEL + 0.7) {
        c.setHex(0xb4955a); // пляж
      } else if (h > 10.5 || (lat < -0.25 && h > 5.2)) {
        c.setHex(h > 12.2 ? 0xf3f4f6 : 0xd1d5db); // снег
      } else if (h > 7.8) {
        c.setHex(0x6b645e); // скалы / тундра
      } else if (lat > 0.2 && moist > 0.52) {
        c.setHex(0x166534); // Джунгли (2025)
      } else if (lat > 0.15 && moist <= 0.52) {
        c.setHex(0xc2932b); // Пустыня
      } else if (lat < -0.22) {
        c.setHex(0x78716c); // Тундра
      } else {
        c.setHex(moist > 0.5 ? 0x3f6212 : 0x4d7c0f); // Умеренный лес
      }

      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const landMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.92,
      metalness: 0.04,
    });
    landMesh = new THREE.Mesh(geo, landMat);
    scene.add(landMesh);

    // Маяки монументов (8 точек на суше)
    const beaconMat = new THREE.MeshStandardMaterial({
      color: 0xea580c,
      emissive: 0xea580c,
      emissiveIntensity: 0.85,
      roughness: 0.3,
    });
    let placed = 0;
    let tries = 0;
    while (placed < 8 && tries < 200) {
      tries++;
      const angle = rng() * Math.PI * 2;
      const rad = 10 + rng() * (half * 0.62);
      const mx = Math.cos(angle) * rad;
      const mz = Math.sin(angle) * rad;
      const mh = heightAt(mx, mz);
      if (mh < SEA_LEVEL + 1.5 || mh > 11) continue;

      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.75, 7, 8), beaconMat);
      pillar.position.set(mx, mh + 3.5, mz);
      const cap = new THREE.Mesh(new THREE.OctahedronGeometry(1.15), beaconMat);
      cap.position.set(mx, mh + 7.8, mz);
      markersGroup.add(pillar, cap);
      placed++;
    }

    hint.textContent = `Сид #${seed} · ЛКМ — вращать · колесо — зум · ${placed} маяков монументов`;
  }

  const seedInput = el('map-seed');
  buildIsland(seedInput?.value || 2026);

  el('map-gen')?.addEventListener('click', () => buildIsland(seedInput?.value || 2026));
  seedInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      buildIsland(seedInput.value || 2026);
    }
  });
  el('map-random')?.addEventListener('click', () => {
    const nextSeed = Math.floor(1000 + Math.random() * 999000);
    if (seedInput) seedInput.value = String(nextSeed);
    buildIsland(nextSeed);
  });

  function onResize() {
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (w <= 0 || h <= 0) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }
  window.addEventListener('resize', onResize);

  const seaBase = sea.position.y;
  function animate(t) {
    requestAnimationFrame(animate);
    sea.position.y = seaBase + Math.sin(t * 0.0012) * 0.12;
    controls.update();
    renderer.render(scene, camera);
  }
  animate(0);
}

/* =============================================================================
   6. ТОЧНЫЕ КАЛЬКУЛЯТОРЫ (META 2026)
============================================================================= */
const RAID_DATA = {
  tools: {
    c4:           { label: 'C4 (таймерка)', sulfur: 2200, charcoal: 3000 },
    rocket:       { label: 'Ракета', sulfur: 1400, charcoal: 1950 },
    satchel:      { label: 'Сатчел', sulfur: 480, charcoal: 720 },
    'explo-ammo': { label: 'Explo 5.56 (разрывные)', sulfur: 25, charcoal: 30 },
    'hv-rocket':  { label: 'HV Ракета', sulfur: 200, charcoal: 300 },
    molotov:      { label: 'Молотов (50 LGF)', sulfur: 0, charcoal: 0, lgf: 50 },
  },
  targets: {
    'wood-wall':      { label: 'Деревянная стена', hp: 250,
                        costs: { c4: 1, rocket: 2, satchel: 3, 'explo-ammo': 49, molotov: 4 } },
    'stone-wall':     { label: 'Каменная стена', hp: 500,
                        costs: { c4: 2, rocket: 4, satchel: 10, 'explo-ammo': 185 } },
    'sheet-wall':     { label: 'Металлическая стена', hp: 1000,
                        costs: { c4: 4, rocket: 8, satchel: 23, 'explo-ammo': 400 } },
    'armored-wall':   { label: 'HQM (бронь) стена', hp: 2000,
                        costs: { c4: 8, rocket: 15, satchel: 46, 'explo-ammo': 799 } },
    'wood-door':      { label: 'Деревянная дверь', hp: 200,
                        costs: { c4: 1, rocket: 1, satchel: 2, 'explo-ammo': 19, molotov: 2 } },
    'sheet-door':     { label: 'Металлическая дверь', hp: 250,
                        costs: { c4: 1, rocket: 2, satchel: 4, 'explo-ammo': 63 } },
    'garage-door':    { label: 'Гаражная дверь', hp: 600,
                        costs: { c4: 2, rocket: 3, satchel: 9, 'explo-ammo': 150 } },
    'armored-door':   { label: 'Бронированная дверь', hp: 800,
                        costs: { c4: 3, rocket: 5, satchel: 15, 'explo-ammo': 250 } },
    'high-wood':      { label: 'Высокий деревянный забор', hp: 500,
                        costs: { c4: 2, rocket: 3, satchel: 6, 'explo-ammo': 98, molotov: 7 } },
    'high-stone':     { label: 'Высокий каменный забор', hp: 500,
                        costs: { c4: 2, rocket: 4, satchel: 10, 'explo-ammo': 185 } },
    'glass-window':   { label: 'Укреплённое стекло (окно)', hp: 500,
                        costs: { c4: 2, rocket: 3, satchel: 9, 'explo-ammo': 140 } },
    'armored-window': { label: 'Бронированная решётка (HQM)', hp: 750,
                        costs: { c4: 2, rocket: 4, satchel: 12, 'explo-ammo': 200 } },
  },
};

const UPKEEP_DATA = {
  twig:  { label: 'Солома (twig)', res: null, buildCost: 0 },
  wood:  { label: 'Дерево', res: 'wood', buildCost: 200 },
  stone: { label: 'Камень', res: 'stone', buildCost: 300 },
  metal: { label: 'Металл (sheet)', res: 'metal', buildCost: 200 },
  hqm:   { label: 'HQM (бронь)', res: 'hqm', buildCost: 25 },
};
const RES_LABELS = { wood: 'Дерево', stone: 'Камень', metal: 'Металл', hqm: 'HQM' };

// Реальные прогрессивные пороги TC upkeep в Rust
const UPKEEP_BRACKETS = [
  { max: 15, rate: 0.10 },
  { max: 50, rate: 0.15 },
  { max: 125, rate: 0.20 },
  { max: Infinity, rate: 0.333 },
];

function fillSelect(select, entries) {
  select.innerHTML = entries.map(([val, label]) => `<option value="${val}">${label}</option>`).join('');
}

const raidTargetSel = el('raid-target');
const raidToolSel = el('raid-tool');
const raidCountInput = el('raid-count');
const raidResult = el('raid-result');
const raidCompare = el('raid-compare');

fillSelect(raidTargetSel, Object.entries(RAID_DATA.targets).map(([k, v]) => [k, v.label]));
fillSelect(raidToolSel, Object.entries(RAID_DATA.tools).map(([k, v]) => [k, v.label]));
raidTargetSel.value = 'stone-wall';
raidToolSel.value = 'rocket';

function calcRaid() {
  const targetKey = raidTargetSel.value;
  const toolKey = raidToolSel.value;
  const count = Math.max(1, Math.min(500, parseInt(raidCountInput.value, 10) || 1));

  const target = RAID_DATA.targets[targetKey];
  const tool = RAID_DATA.tools[toolKey];
  const perOne = target.costs[toolKey];

  el('raid-hp').textContent = `Прочность: ${target.hp.toLocaleString('ru-RU')} HP`;

  if (!perOne) {
    raidResult.innerHTML = `<div class="row"><span>Этот инструмент неэффективен против «${target.label}». Выберите другой способ ниже.</span></div>`;
  } else {
    const total = perOne * count;
    const sulfurTotal = total * tool.sulfur;
    const charcoalTotal = total * tool.charcoal;
    const lgfTotal = total * (tool.lgf || 0);
    const extraRow = lgfTotal > 0
      ? `<div class="row"><span>Топливо (LGF)</span><span class="num tabular">${lgfTotal.toLocaleString('ru-RU')}</span></div>`
      : `<div class="row"><span>Уголь (для пороха)</span><span class="num tabular">${charcoalTotal.toLocaleString('ru-RU')}</span></div>`;

    raidResult.innerHTML = `
      <div class="row"><span>На 1 шт. (${tool.label})</span><span class="num tabular">${perOne}</span></div>
      <div class="row"><span>Всего на ${count} шт.</span><span class="num tabular">${total.toLocaleString('ru-RU')}</span></div>
      <div class="row"><span>Сера</span><span class="num tabular">${sulfurTotal.toLocaleString('ru-RU')}</span></div>
      ${extraRow}`;
  }

  // Сравнительная таблица всех способов для выбранной цели
  const options = Object.entries(target.costs).map(([k, qtyOne]) => {
    const t = RAID_DATA.tools[k];
    const totalQty = qtyOne * count;
    const sulfur = totalQty * t.sulfur;
    return { key: k, label: t.label, qty: totalQty, sulfur, lgf: totalQty * (t.lgf || 0) };
  });
  const sulfurOptions = options.filter((o) => o.sulfur > 0);
  const minSulfur = sulfurOptions.length ? Math.min(...sulfurOptions.map((o) => o.sulfur)) : null;

  raidCompare.innerHTML = options
    .sort((a, b) => a.sulfur - b.sulfur)
    .map((o) => {
      const isBest = o.sulfur === 0 || (minSulfur !== null && o.sulfur === minSulfur);
      const costText = o.sulfur > 0
        ? `${o.sulfur.toLocaleString('ru-RU')}`
        : `${o.lgf.toLocaleString('ru-RU')} LGF`;
      return `
        <tr class="${isBest ? 'is-best' : ''}">
          <td>${o.label}${isBest ? '<span class="best-pill">Выгодно</span>' : ''}</td>
          <td class="tabular">${o.qty.toLocaleString('ru-RU')}</td>
          <td class="tabular">${costText}</td>
        </tr>`;
    }).join('');
}

[raidTargetSel, raidToolSel, raidCountInput].forEach((n) => {
  n.addEventListener('input', calcRaid);
  n.addEventListener('change', calcRaid);
});

const upMaterialSel = el('up-material');
const upBlocksInput = el('up-blocks');
const upTeamInput = el('up-team');
const upTeamVal = el('up-team-val');
const upResult = el('up-result');

fillSelect(upMaterialSel, Object.entries(UPKEEP_DATA).map(([k, v]) => [k, v.label]));
upMaterialSel.value = 'stone';

function calcBracketedUpkeep(blocks, buildCost) {
  let remaining = blocks;
  let prevMax = 0;
  let total = 0;
  for (const br of UPKEEP_BRACKETS) {
    if (remaining <= 0) break;
    const span = br.max === Infinity ? remaining : Math.min(remaining, br.max - prevMax);
    total += span * buildCost * br.rate;
    remaining -= span;
    prevMax = br.max;
  }
  return Math.ceil(total);
}

function teamTaxMultiplier(teamSize) {
  if (teamSize <= 4) return 1.0;
  return Math.min(3.0, 1.0 + (teamSize - 4) * (2.0 / 12));
}

function pluralPlayers(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} игрок`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return `${n} игрока`;
  return `${n} игроков`;
}

function calcUpkeep() {
  const mat = UPKEEP_DATA[upMaterialSel.value];
  const blocks = Math.max(1, Math.min(2000, parseInt(upBlocksInput.value, 10) || 1));
  const team = Math.max(1, Math.min(16, parseInt(upTeamInput?.value, 10) || 1));

  if (upTeamVal) upTeamVal.textContent = pluralPlayers(team);

  if (!mat.res || mat.buildCost <= 0) {
    upResult.innerHTML = `<div class="row"><span>Солома (twig) не требует апкипа.</span></div>`;
    return;
  }

  const baseDaily = calcBracketedUpkeep(blocks, mat.buildCost);
  const mult = teamTaxMultiplier(team);
  const taxPct = Math.round(mult * 100);
  const finalDaily = Math.ceil(baseDaily * mult);
  const reserve3d = finalDaily * 3;
  const label = RES_LABELS[mat.res];

  upResult.innerHTML = `
    <div class="row"><span>Базовый апкип / сутки</span><span class="num tabular">${baseDaily.toLocaleString('ru-RU')} ${label}</span></div>
    <div class="row"><span>Множитель команды (${team} чел.)</span><span class="num tabular">${taxPct}%</span></div>
    <div class="row"><span>Итоговый апкип / сутки</span><span class="num tabular">${finalDaily.toLocaleString('ru-RU')} ${label}</span></div>
    <div class="row"><span>Запас в TC на 3 дня</span><span class="num tabular">${reserve3d.toLocaleString('ru-RU')} ${label}</span></div>`;
}

[upMaterialSel, upBlocksInput, upTeamInput].filter(Boolean).forEach((n) => {
  n.addEventListener('input', calcUpkeep);
  n.addEventListener('change', calcUpkeep);
});

/* =============================================================================
   7. АТМОСФЕРНЫЙ ЗВУК (Web Audio API)
============================================================================= */
let audioCtx = null, ambientMaster = null, crackleTimer = null, ambientOn = false;

function buildNoiseBuffer(ctx) {
  const size = 2 * ctx.sampleRate;
  const buf = ctx.createBuffer(1, size, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < size; i++) {
    const white = Math.random() * 2 - 1;
    last = (last + 0.02 * white) / 1.02;
    data[i] = last * 3.2;
  }
  return buf;
}

function spawnCrackle() {
  if (!audioCtx || !ambientOn) return;
  const t = audioCtx.currentTime;
  const src = audioCtx.createBufferSource();
  const b = audioCtx.createBuffer(1, audioCtx.sampleRate * 0.12, audioCtx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
  src.buffer = b;
  const bp = audioCtx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 1400 + Math.random() * 1600;
  bp.Q.value = 0.8;
  const g = audioCtx.createGain();
  g.gain.value = 0.0;
  g.gain.setValueAtTime(0.12, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
  src.connect(bp).connect(g).connect(ambientMaster);
  src.start(t);
}

function startAmbient() {
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  ambientMaster = audioCtx.createGain();
  ambientMaster.gain.value = 0.0001;
  ambientMaster.connect(audioCtx.destination);

  const noise = audioCtx.createBufferSource();
  noise.buffer = buildNoiseBuffer(audioCtx);
  noise.loop = true;
  const windLP = audioCtx.createBiquadFilter();
  windLP.type = 'lowpass';
  windLP.frequency.value = 480;
  const windGain = audioCtx.createGain();
  windGain.gain.value = 0.5;
  noise.connect(windLP).connect(windGain).connect(ambientMaster);

  const lfo = audioCtx.createOscillator();
  lfo.frequency.value = 0.07;
  const lfoGain = audioCtx.createGain();
  lfoGain.gain.value = 0.35;
  lfo.connect(lfoGain).connect(windGain.gain);

  const droneBus = audioCtx.createGain();
  droneBus.gain.value = 0.05;
  droneBus.connect(ambientMaster);
  [55, 55.5, 82.4].forEach((f) => {
    const o = audioCtx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 200;
    const g = audioCtx.createGain();
    g.gain.value = 0.3;
    o.connect(lp).connect(g).connect(droneBus);
    o.start();
  });

  noise.start();
  lfo.start();
  ambientMaster.gain.exponentialRampToValueAtTime(0.16, audioCtx.currentTime + 2.5);
  crackleTimer = setInterval(() => { if (Math.random() < 0.6) spawnCrackle(); }, 850);
}

function stopAmbient() {
  if (!audioCtx) return;
  clearInterval(crackleTimer);
  crackleTimer = null;
  const t = audioCtx.currentTime;
  ambientMaster.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
  const ctx = audioCtx;
  audioCtx = null;
  setTimeout(() => ctx.close(), 800);
}

(function wireAmbient() {
  const btn = el('ambient-toggle');
  if (!btn) return;
  btn.addEventListener('click', () => {
    ambientOn = !ambientOn;
    btn.setAttribute('aria-pressed', String(ambientOn));
    btn.setAttribute('aria-label', ambientOn ? 'Выключить атмосферный звук' : 'Включить атмосферный звук');
    if (ambientOn) startAmbient(); else stopAmbient();
  });
})();

/* =============================================================================
   ИНИЦИАЛИЗАЦИЯ
============================================================================= */
function init() {
  renderMetaUpdates();
  renderBiomes();
  renderResources();
  renderMonuments('all');
  renderServers();

  renderWipeMeta();
  tickCountdown();
  setInterval(tickCountdown, 1000);
  setInterval(renderWipeMeta, 60 * 1000);

  loadLiveTelemetry();
  calcRaid();
  calcUpkeep();

  const initial = (location.hash || '#home').slice(1);
  const known = tabs.some((t) => t.dataset.tab === initial);
  activateTab(known ? initial : 'home', { updateHash: false });
}

window.addEventListener('hashchange', () => {
  const name = (location.hash || '#home').slice(1);
  if (tabs.some((t) => t.dataset.tab === name)) activateTab(name, { updateHash: false });
});

init();
