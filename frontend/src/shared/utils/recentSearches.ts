type SearchArea = 'mail' | 'calendar';
const LIMIT = 10;
const key = (area: SearchArea) => `courrier.recent-searches.${area}`;

export function readRecentSearches(area: SearchArea): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key(area)) ?? '[]');
    return Array.isArray(data)
      ? data.filter((q): q is string => typeof q === 'string' && !!q.trim()).slice(0, LIMIT)
      : [];
  } catch {
    return [];
  }
}

export function rememberSearch(area: SearchArea, value: string) {
  const query = value.trim();
  if (!query) return;
  const previous = readRecentSearches(area).filter(q => q !== query);
  try {
    localStorage.setItem(key(area), JSON.stringify([query, ...previous].slice(0, LIMIT)));
  } catch {
    // Searching still works if local storage is unavailable.
  }
}
