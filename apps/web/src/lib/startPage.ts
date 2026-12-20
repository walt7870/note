export const startPages = ['inbox', 'memo', 'recent', 'spaces', 'search', 'settings'] as const;
const key = 'note.startPage';

export function startPage() {
  const saved = localStorage.getItem(key);
  return startPages.find(page => page === saved) ?? '';
}

export function saveStartPage(page: string) {
  if (page) localStorage.setItem(key, page);
  else localStorage.removeItem(key);
}

export function startPath(phone: boolean) {
  return '/' + (startPage() || (phone ? 'memo' : 'inbox'));
}
