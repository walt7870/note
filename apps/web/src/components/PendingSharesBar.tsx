import { ChevronRight, Share2 } from 'lucide-react';
import { useShares } from '../lib/bridge';
import { t } from '../i18n';

/** 有没处理完的分享时，在列表顶部常驻一行入口；不再每次打开应用都强制跳到保存页。 */
export function PendingSharesBar() {
  const shares = useShares();
  if (!shares.length) return null;
  return (
    <a className="pending-shares" href="#/share" role="status">
      <Share2 size={16} aria-hidden />
      <span className="pending-shares-text">{t('share.pendingBar', { count: shares.length })}</span>
      <span className="pending-shares-go">{t('share.pendingGo')}</span>
      <ChevronRight size={16} aria-hidden />
    </a>
  );
}
