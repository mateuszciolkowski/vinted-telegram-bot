// Zamienia publiczny link wyszukiwania na parametry endpointu katalogu Vinted.
export function apiPath(searchUrl) {
  const src = new URL(searchUrl);
  const out = new URLSearchParams();
  const lists = {};
  for (const [key, value] of src.searchParams) {
    if (['page', 'time', 'order', 'per_page', 'search_id'].includes(key) || !value) continue;
    if (key.endsWith('[]')) {
      const code = key === 'catalog[]' ? 'catalog' : key.slice(0, -2).replace(/_ids$/, '');
      (lists[`attribute_ids[${code}]`] ??= []).push(value);
    } else if (/_ids$/.test(key)) {
      const code = key === 'catalog_ids' ? 'catalog' : key.slice(0, -4);
      (lists[`attribute_ids[${code}]`] ??= []).push(value);
    } else {
      out.set(key, value);
    }
  }
  const cat = src.pathname.match(/^\/catalog\/(\d+)/);
  if (cat && !lists['attribute_ids[catalog]']) lists['attribute_ids[catalog]'] = [cat[1]];
  for (const [name, values] of Object.entries(lists)) out.set(name, values.join(','));
  out.set('order', 'newest_first');
  out.set('page', '1');
  out.set('per_page', '96');
  return `/svc-catalogue/items?${out}`;
}
