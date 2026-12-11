// Matching for the Stack Catalog search box. People type the template id
// ("it-tools"), the display name ("IT Tools"), an image ("corentinth/it-tools")
// or a partial of any of those, so spaces, dashes, dots, slashes and
// underscores are ignored when comparing.

const compact = value => String(value || '').toLowerCase().replace(/[\s\-_./:]+/g, '');

export function catalogSearchText(template, envKeys = []) {
  return [
    template?.id,
    template?.name,
    template?.description,
    template?.category,
    template?.subcategory,
    ...(template?.tags || []),
    template?.image,
    ...envKeys,
  ].filter(Boolean).join(' ');
}

export function matchesCatalogQuery(template, query, envKeys = []) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const text = catalogSearchText(template, envKeys);
  if (text.toLowerCase().includes(q)) return true;
  const words = q.split(/\s+/).filter(Boolean);
  const haystack = compact(text);
  return words.every(word => haystack.includes(compact(word))) || haystack.includes(compact(q));
}
