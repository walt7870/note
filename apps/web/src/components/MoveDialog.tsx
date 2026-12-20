import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { Dialog } from './Dialog';
import { LocationPicker, type Location } from './LocationPicker';

interface Props {
  open: boolean;
  title: string;
  initial?: Location;
  excludeId?: string;
  confirmLabel?: string;
  busy?: boolean;
  error?: string | null;
  progress?: string | null;
  onSubmit: (loc: Location) => void;
  onClose: () => void;
}

export function MoveDialog({ open, title, initial, excludeId, confirmLabel = t('common.ok'), busy, error, progress, onSubmit, onClose }: Props) {
  const [loc, setLoc] = useState<Location>(initial ?? { space_id: null, parent_id: null });
  useEffect(() => {
    if (open) setLoc(initial ?? { space_id: null, parent_id: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <Dialog
      open={open}
      title={title}
      required={busy}
      onClose={onClose}
      footer={
        <>
          <button className="btn" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-primary" disabled={busy || !loc.space_id} onClick={() => onSubmit(loc)}>
            {busy ? progress || t('note.move.busy') : confirmLabel}
          </button>
        </>
      }
    >
      <LocationPicker value={loc} onChange={setLoc} excludeId={excludeId} />
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
