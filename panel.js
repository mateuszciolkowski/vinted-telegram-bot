// Panel WWW: ustawianie filtrów i zarządzanie wyszukiwaniami.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';

const HTML = readFileSync(new URL('./panel.html', import.meta.url));
const CACHE_OK_MS = 6 * 60 * 60 * 1000;
const CACHE_ERR_MS = 5 * 60 * 1000; // po błędzie nie odpytuj Vinted od razu znowu
const hash = (s) => createHash('sha256').update(s).digest();

class BadRequest extends Error {}

// Ujednolica opcje filtra; Vinted czasem zagnieżdża je w grupach (np. rozmiary).
function cleanOptions(options) {
  if (!Array.isArray(options)) return [];
  return options
    .filter((o) => o && (o.id != null || o.options?.length))
    .map((o) => ({
      id: o.id == null ? null : String(o.id),
      title: String(o.title ?? o.id ?? ''),
      group: o.type === 'group',
      options: cleanOptions(o.options),
    }));
}

export function startPanel({ port, host, password, domain, state, save, parseSearch, vintedJson, fetchItems, log }) {
  const secret = hash(password);
  const cache = new Map();

  async function cached(path) {
    const hit = cache.get(path);
    if (hit && hit.until > Date.now()) {
      if (hit.error) throw hit.error;
      return hit.value;
    }
    if (cache.size > 500) cache.clear();
    try {
      const value = await vintedJson(`https://${domain}`, path);
      cache.set(path, { value, until: Date.now() + CACHE_OK_MS });
      return value;
    } catch (error) {
      cache.set(path, { error, until: Date.now() + CACHE_ERR_MS });
      throw error;
    }
  }

  const authorized = (req) => {
    const [type, value] = (req.headers.authorization ?? '').split(' ');
    if (type !== 'Basic' || !value) return false;
    const pass = Buffer.from(value, 'base64').toString('utf8').split(':').slice(1).join(':');
    return timingSafeEqual(hash(pass), secret);
  };

  async function readBody(req) {
    // Wymóg JSON-a blokuje też formularze wysyłane z obcych stron (CSRF).
    if (!req.headers['content-type']?.startsWith('application/json')) throw new BadRequest('Oczekiwano JSON');
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 100_000) throw new BadRequest('Za duże zapytanie');
    }
    try {
      return JSON.parse(raw);
    } catch {
      throw new BadRequest('Niepoprawny JSON');
    }
  }

  function toSearch(body) {
    const parsed = parseSearch(String(body?.url ?? ''));
    if (!parsed) throw new BadRequest('To nie jest link do katalogu Vinted');
    const name = String(body.name ?? '').trim().slice(0, 80);
    const labels = body.labels && typeof body.labels === 'object' ? body.labels : {};
    return { name: name || new URL(parsed.url).searchParams.get('search_text') || 'Bez nazwy', url: parsed.url, labels };
  }

  const view = (s) => ({ id: s.id, name: s.name, url: s.url, labels: s.labels ?? {}, paused: !!s.paused });

  async function route(req, url) {
    const { pathname, searchParams: q } = url;
    const id = Number(pathname.match(/^\/api\/searches\/(\d+)$/)?.[1]);

    if (req.method === 'GET' && pathname === '/api/state') {
      return { domain, telegram: state.chatId !== null, searches: state.searches.map(view) };
    }
    if (req.method === 'GET' && pathname === '/api/filters') {
      const params = new URLSearchParams();
      if (/^\d+$/.test(q.get('catalog') ?? '')) params.set('attribute_ids[catalog]', q.get('catalog'));
      const base = params.toString();
      const data = await cached(`/svc-filters/filters${base ? `?${base}` : ''}`);
      if (!Array.isArray(data.filters)) throw new Error('Vinted zwrócił nieznany format filtrów');
      return {
        filters: await Promise.all(data.filters
          .filter((f) => /^[a-z_]+$/.test(f?.code ?? '') && !['price', 'sort', 'sort_by'].includes(f.code))
          .map(async (f) => {
            let options = f.options;
            if (f.is_lazy || !Array.isArray(options) || !options.length) {
              const facetParams = new URLSearchParams(params);
              facetParams.set('filter_code', f.code);
              try { options = (await cached(`/svc-filters/filters/facets?${facetParams}`)).options; }
              catch { options = Array.isArray(options) ? options : []; }
            }
            return { code: f.code, title: String(f.title ?? f.code), options: cleanOptions(options) };
          })),
      };
    }
    if (req.method === 'GET' && pathname === '/api/options') {
      const params = new URLSearchParams({
        filter_search_code: q.get('code') ?? '',
        filter_search_text: (q.get('text') ?? '').trim().toLowerCase().slice(0, 60),
      });
      if (/^\d+$/.test(q.get('catalog') ?? '')) params.set('attribute_ids[catalog]', q.get('catalog'));
      const data = await cached(`/svc-filters/filters/search?${params}`);
      return { options: cleanOptions(data.options) };
    }
    if (req.method === 'POST' && pathname === '/api/preview') {
      const items = await fetchItems(toSearch(await readBody(req)));
      return {
        items: items.slice(0, 12).map((i) => ({
          title: i.title,
          price: typeof i.price === 'object' ? `${i.price?.amount} ${i.price?.currency_code ?? ''}` : i.price,
          brand: i.brand_title,
          size: i.size_title,
          photo: i.photo?.url,
          url: `https://${domain}/items/${Number(i.id)}`,
        })),
      };
    }
    if (req.method === 'POST' && pathname === '/api/searches') {
      const search = { ...toSearch(await readBody(req)), baseline: null, seen: [] };
      search.id = state.nextId++;
      state.searches.push(search);
      save();
      return view(search);
    }
    if (id) {
      const body = req.method === 'PUT' ? await readBody(req) : null;
      const i = state.searches.findIndex((s) => s.id === id);
      if (i < 0) throw new BadRequest('Nie ma takiego wyszukiwania');
      if (req.method === 'DELETE') {
        state.searches.splice(i, 1);
        save();
        return {};
      }
      if (body) {
        // Nowy obiekt przerywa sprawdzanie, które może właśnie trwać na starych filtrach.
        const old = state.searches[i];
        const next =
          'paused' in body
            ? { ...old, paused: !!body.paused, baseline: null, seen: [] }
            : { ...old, ...toSearch(body), baseline: null, seen: [] };
        state.searches[i] = next;
        save();
        return view(next);
      }
    }
    return null;
  }

  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      if (!authorized(req)) {
        await new Promise((r) => setTimeout(r, 500)); // spowalnia zgadywanie hasła
        res.writeHead(401, { 'www-authenticate': 'Basic realm="Vinted bot", charset="UTF-8"' });
        return res.end('Podaj hasło');
      }
      const url = new URL(req.url, 'http://panel');
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'x-frame-options': 'DENY',
          'referrer-policy': 'no-referrer',
        });
        return res.end(HTML);
      }
      const result = await route(req, url);
      return result ? send(200, result) : send(404, { error: 'Nie ma takiej strony' });
    } catch (e) {
      if (e instanceof BadRequest) return send(400, { error: e.message });
      log('Błąd panelu:', e.message);
      return send(502, { error: e.message });
    }
  });
  server.listen(port, host, () => log(`Panel: http://${host}:${port}`));
  return server;
}
