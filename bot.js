// Vinted -> Telegram: powiadomienia o nowych ogłoszeniach.
// Wymaga Node.js 20.6+. Start: node --env-file=.env bot.js
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { startPanel } from './panel.js';
import { apiPath } from './vinted-api.js';

const TOKEN = process.env.TELEGRAM_TOKEN;
if (!TOKEN) {
  console.error('Brak TELEGRAM_TOKEN w pliku .env');
  process.exit(1);
}
const INTERVAL_MS = Math.max(Number(process.env.INTERVAL_SECONDS) || 90, 60) * 1000;
const DATA_FILE = process.env.DATA_FILE || 'data.json';
const TG = process.env.TELEGRAM_API || 'https://api.telegram.org';
const ORIGIN_OVERRIDE = process.env.VINTED_ORIGIN; // tylko do testów
const VINTED_CSRF_TOKEN = process.env.VINTED_CSRF_TOKEN || '75f6c9fa-dc8e-4e52-a000-e09dd4084b3e';
const MAX_SEEN = 1000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;
const UA =
  process.env.USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------- stan ----------
const state = existsSync(DATA_FILE)
  ? JSON.parse(readFileSync(DATA_FILE, 'utf8'))
  : { chatId: null, nextId: 1, searches: [] };

function save() {
  writeFileSync(DATA_FILE + '.tmp', JSON.stringify(state, null, 2));
  renameSync(DATA_FILE + '.tmp', DATA_FILE);
}

// ---------- Telegram ----------
async function tg(method, body, retried = false) {
  const res = await fetch(`${TG}/bot${TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const json = await res.json();
  if (json.ok) return json.result;
  if (json.error_code === 429 && !retried) {
    await sleep((json.parameters?.retry_after ?? 5) * 1000);
    return tg(method, body, true);
  }
  throw new Error(`Telegram ${method}: ${json.description}`);
}

const say = (text) =>
  tg('sendMessage', {
    chat_id: state.chatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });

function price(p) {
  if (p == null) return null;
  return typeof p === 'object' ? `${p.amount} ${p.currency_code ?? ''}`.trim() : String(p);
}

async function sendItem(item, search) {
  const url = new URL(item.url ?? `/items/${item.id}`, search.url).href;
  const base = price(item.price);
  const total = price(item.total_item_price);
  const caption = [
    `<a href="${esc(url)}"><b>${esc(item.title)}</b></a>`,
    `💰 ${esc(base ?? '?')}${total && total !== base ? ` (z ochroną: ${esc(total)})` : ''}`,
    [item.brand_title, item.size_title, item.status].filter(Boolean).map(esc).join(' · '),
    `🔎 ${esc(search.name)}`,
  ].filter(Boolean).join('\n');
  const common = {
    chat_id: state.chatId,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[{ text: 'Otwórz w Vinted', url }]] },
  };
  const photo = item.photo?.full_size_url ?? item.photo?.url;
  if (photo) {
    try {
      return await tg('sendPhoto', { ...common, photo, caption });
    } catch (e) {
      log('Zdjęcie nie poszło, wysyłam sam tekst:', e.message);
    }
  }
  return tg('sendMessage', { ...common, text: caption });
}

// ---------- Vinted ----------
const cookies = new Map(); // origin -> cookies sesji anonimowej

async function getCookies(origin) {
  const res = await fetch(origin + '/', {
    method: 'HEAD',
    headers: { 'user-agent': UA, accept: 'text/html', 'accept-language': 'pl-PL,pl;q=0.9' },
    signal: AbortSignal.timeout(30_000),
  });
  await res.arrayBuffer();
  if (!res.ok) throw Object.assign(new Error(`Vinted sesja HTTP ${res.status}`), { status: res.status });
  const pairs = res.headers.getSetCookie().map((c) => c.split(';')[0]).filter(Boolean);
  const values = Object.fromEntries(pairs.map((pair) => {
    const i = pair.indexOf('=');
    return [pair.slice(0, i), pair.slice(i + 1)];
  }));
  const session = { cookie: pairs.join('; '), token: values.access_token_web, anonId: values.anon_id };
  cookies.set(origin, session);
  return session;
}

async function vintedJson(siteOrigin, path) {
  const webOrigin = ORIGIN_OVERRIDE || siteOrigin;
  const webUrl = new URL(webOrigin);
  const edgeOrigin = ORIGIN_OVERRIDE || `${webUrl.protocol}//api.${webUrl.hostname.replace(/^www\./, '')}`;
  const request = async (session) =>
    fetch(edgeOrigin + path, {
      headers: {
        'user-agent': UA,
        accept: 'application/json, text/plain, */*, image/webp',
        'accept-language': 'pl-PL,pl;q=0.9',
        locale: 'pl-PL',
        platform: 'web',
        'x-next-app': 'marketplace-web',
        'x-csrf-token': VINTED_CSRF_TOKEN,
        origin: webOrigin,
        referer: webOrigin + '/catalog',
        cookie: session.cookie,
        ...(session.token ? { authorization: `Bearer ${session.token}` } : {}),
        ...(session.anonId ? { 'x-anon-id': session.anonId } : {}),
      },
      signal: AbortSignal.timeout(30_000),
    });
  let session = cookies.get(webOrigin) ?? (await getCookies(webOrigin));
  let res = await request(session);
  if (res.status === 401) {
    cookies.delete(webOrigin);
    session = await getCookies(webOrigin);
    res = await request(session);
  }
  if (!res.ok) {
    cookies.delete(webOrigin);
    const type = (res.headers.get('content-type') ?? '').split(';')[0] || 'brak content-type';
    const blocked = type.includes('text/html') ? ', strona antybotowa' : '';
    throw Object.assign(new Error(`Vinted HTTP ${res.status} (${type}${blocked})`), { status: res.status });
  }
  try { return await res.json(); }
  catch { throw new Error('Vinted zwrócił niepoprawne JSON.'); }
}

async function fetchItems(search) {
  const { items } = await vintedJson(new URL(search.url).origin, apiPath(search.url));
  if (!Array.isArray(items)) throw new Error('Vinted zwrócił nieznany format odpowiedzi');
  return items;
}

async function check(search) {
  const items = await fetchItems(search);
  if (search.baseline == null) {
    // Pierwsze sprawdzenie: zapamiętaj stan, nie zasypuj starymi ofertami.
    search.baseline = Math.max(0, ...items.map((i) => Number(i.id)));
    search.seen = items.map((i) => i.id);
    save();
    return;
  }
  // ID rosną, więc starsze oferty wskakujące na listę po sprzedaży innych odpadają.
  const seen = new Set(search.seen);
  const fresh = items
    .filter((i) => !seen.has(i.id) && Number(i.id) > search.baseline)
    .sort((a, b) => a.id - b.id);
  for (const item of fresh) {
    if (!state.searches.includes(search)) return; // usunięte w trakcie
    await sendItem(item, search);
    search.seen = [...search.seen, item.id].slice(-MAX_SEEN);
    save();
    await sleep(1100); // limit Telegrama: ok. 1 wiadomość/s na czat
  }
  if (fresh.length) log(`${search.name}: ${fresh.length} nowych`);
}

async function vintedLoop() {
  let failures = 0;
  for (;;) {
    let error = null;
    for (const search of [...state.searches]) {
      if (!state.chatId || search.paused || !state.searches.includes(search)) continue;
      try {
        await check(search);
      } catch (e) {
        error = e;
        log(`Błąd (${search.name}):`, e.message);
        if (e.status === 403 || e.status === 429) break; // nie dobijaj się dalej
      }
      await sleep(2000 + Math.random() * 3000);
    }
    failures = error ? failures + 1 : 0;
    if (failures === 3) {
      await say(`⚠️ Trzeci błąd z rzędu: ${esc(error.message)}. Sprawdzam teraz rzadziej i próbuję dalej.`).catch(() => {});
    }
    await sleep(Math.min(INTERVAL_MS * 2 ** Math.min(failures, 6), Math.max(MAX_BACKOFF_MS, INTERVAL_MS)));
  }
}

// ---------- komendy ----------
const HELP = [
  '<b>Komendy</b>',
  'Wklej link z wyszukiwania Vinted, a dodam go do obserwowanych.',
  '/dodaj Nazwa LINK: to samo, ale z własną nazwą',
  '/lista: obserwowane wyszukiwania',
  '/usun NUMER: usuwa wyszukiwanie',
].join('\n');

function parseSearch(text) {
  const link = text.match(/https?:\/\/\S+/)?.[0];
  if (!link || !URL.canParse(link)) return null;
  const u = new URL(link);
  if (!/^(www\.)?vinted\.[a-z]{2,3}(\.[a-z]{2})?$/.test(u.hostname) || !u.pathname.startsWith('/catalog')) return null;
  const name = text.replace(link, '').replace(/^\/dodaj\S*/, '').trim();
  return { url: u.href, name };
}

async function handle(msg) {
  const text = msg.text?.trim();
  if (!text || msg.chat.type !== 'private') return;
  if (state.chatId === null && text.startsWith('/start')) {
    state.chatId = msg.chat.id; // właścicielem zostaje pierwsza osoba, która da /start
    save();
    log('Właściciel bota:', state.chatId);
  }
  if (msg.chat.id !== state.chatId) return;

  if (text.startsWith('/lista')) {
    return say(
      state.searches.length
        ? state.searches.map((s) => `${s.id}. <a href="${esc(s.url)}">${esc(s.name)}</a>${s.paused ? ' (wstrzymane)' : ''}`).join('\n')
        : 'Nic jeszcze nie obserwujesz. Wklej link z Vinted.',
    );
  }
  if (text.startsWith('/usun')) {
    const id = Number(text.split(/\s+/)[1]);
    const i = state.searches.findIndex((s) => s.id === id);
    if (i < 0) return say('Nie ma takiego numeru. Sprawdź /lista');
    const [gone] = state.searches.splice(i, 1);
    save();
    return say(`🗑 Usunięte: ${esc(gone.name)}`);
  }
  const parsed = parseSearch(text);
  if (parsed) {
    const id = state.nextId++;
    const name = parsed.name || new URL(parsed.url).searchParams.get('search_text') || `Wyszukiwanie ${id}`;
    state.searches.push({ id, name, url: parsed.url, baseline: null, seen: [] });
    save();
    return say(`✅ Obserwuję: ${esc(name)}\nDam znać, gdy wpadnie coś nowego.`);
  }
  if (/https?:\/\//.test(text)) return say('To nie wygląda na link z katalogu Vinted (vinted.pl/catalog?...).');
  return say(HELP);
}

async function telegramLoop() {
  let offset = 0;
  for (;;) {
    try {
      const updates = await tg('getUpdates', { offset, timeout: 30, allowed_updates: ['message'] });
      for (const u of updates) {
        offset = u.update_id + 1;
        if (u.message) await handle(u.message).catch((e) => log('Błąd komendy:', e.message));
      }
    } catch (e) {
      log('Błąd Telegrama:', e.message);
      await sleep(5000);
    }
  }
}

log(`Bot działa. Sprawdzam co ${INTERVAL_MS / 1000} s.`);
telegramLoop();
vintedLoop();

if (process.env.PANEL_PASSWORD) {
  startPanel({
    port: Number(process.env.PANEL_PORT) || 8080,
    host: process.env.PANEL_HOST || '127.0.0.1',
    password: process.env.PANEL_PASSWORD,
    domain: process.env.VINTED_DOMAIN || 'www.vinted.pl',
    state, save, parseSearch, vintedJson, fetchItems, log,
  });
} else {
  log('Panel wyłączony: ustaw PANEL_PASSWORD w .env');
}
