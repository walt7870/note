import { useEffect, useState } from 'react';
import type { FilesUsage } from '../api/types';
import { t } from '../i18n';
import { getBaseUrl, getUser } from '../lib/settings';

export function locationName(id: string, name?: string | null) {
  if (id === 's3') return t('storage.cloud');
  if (id === 'local') return t('storage.local');
  return name || id;
}

export function useStorageLocation(usage?: FilesUsage) {
  const key = 'note.storage.' + getBaseUrl() + '.' + getUser()?.id;
  const read = () => {
    try { return localStorage.getItem(key) || undefined; } catch { return undefined; }
  };
  const [choice, setChoice] = useState(read);
  useEffect(() => {
    const sync = () => setChoice(read());
    window.addEventListener('note:storage', sync);
    return () => window.removeEventListener('note:storage', sync);
  }, [key]);
  const destinations: NonNullable<FilesUsage['destinations']> = usage?.destinations ?? (usage ? [{ id: usage.backend }] : []);
  const node = choice ?? destinations[0]?.id;
  const unavailable = !!choice && !!usage && !destinations.some(d => d.id === choice);
  const select = (id: string) => {
    setChoice(id);
    try {
      localStorage.setItem(key, id);
      window.dispatchEvent(new Event('note:storage'));
    } catch { /* Private browsing can disable persistence. */ }
  };
  const picker = usage && (destinations.length > 1 || unavailable) ? (
    <label className="storage-location">
      {t('storage.location')}
      <select className="input input-sm" value={node} onChange={e => select(e.target.value)}>
        {unavailable && <option disabled value={choice}>{t('storage.unavailable')}</option>}
        {destinations.map(d =>
          <option key={d.id} value={d.id}>{locationName(d.id, d.name)}</option>)}
      </select>
    </label>
  ) : null;
  return { node, picker, destinations, ready: !!usage && !unavailable };
}
