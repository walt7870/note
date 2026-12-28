export const startPages = ['home', 'apps', 'recent', 'memo', 'spaces', 'search', 'settings'] as const;
const key = 'note.startPage';
// 旧版本的启动页：收件箱并进了「笔记 → 待整理」
const renamed: Record<string, string> = { inbox: 'recent' };

export function startPage() {
  const raw = localStorage.getItem(key) ?? '';
  const saved = renamed[raw] ?? raw;
  return startPages.find(page => page === saved) ?? '';
}

export function saveStartPage(page: string) {
  if (page) localStorage.setItem(key, page);
  else localStorage.removeItem(key);
}

export function startPath(_phone?: boolean) {
  return '/' + (startPage() || 'home');
}
