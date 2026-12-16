import { useState } from 'react';
import { api, ApiError, errorMessage } from '../api/client';
import type { Space } from '../api/types';
import { t } from '../i18n';
import { ConfirmDialog, PromptDialog } from '../components/Dialog';
import { useToast } from '../components/Toast';
import { refreshSpaces } from '../lib/data';
import { navigate, useRoute } from '../lib/router';

/** 知识库的新建、改名、删除，侧栏和知识库页共用。 */
export function useSpaceActions() {
  const toast = useToast();
  const route = useRoute();
  const [mode, setMode] = useState<null | { kind: 'create' } | { kind: 'rename'; space: Space } | { kind: 'delete'; space: Space }>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setMode(null);
    setError(null);
  };

  const create = async (name: string) => {
    setBusy(true);
    try {
      const s = await api.createSpace({ name });
      await refreshSpaces();
      close();
      navigate(`/space/${s.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const rename = async (name: string) => {
    if (mode?.kind !== 'rename') return;
    setBusy(true);
    try {
      await api.patchSpace(mode.space.id, { name });
      await refreshSpaces();
      close();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (mode?.kind !== 'delete') return;
    setBusy(true);
    try {
      await api.deleteSpace(mode.space.id);
      await refreshSpaces();
      if (route.parts[0] === 'space' && route.parts[1] === mode.space.id) navigate('/spaces');
      toast({ text: t('space.deleted', { name: mode.space.name }) });
      close();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? t('space.deleteNotEmpty') : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const dialogs = (
    <>
      <PromptDialog
        open={mode?.kind === 'create'}
        title={t('space.new')}
        label={t('space.nameLabel')}
        placeholder={t('space.create.placeholder')}
        confirmLabel={t('space.create.confirm')}
        busy={busy}
        error={error}
        onClose={close}
        onSubmit={(v) => void create(v)}
      />
      <PromptDialog
        open={mode?.kind === 'rename'}
        title={t('space.rename.title')}
        label={t('space.nameLabel')}
        initial={mode?.kind === 'rename' ? mode.space.name : ''}
        confirmLabel={t('common.save')}
        busy={busy}
        error={error}
        onClose={close}
        onSubmit={(v) => void rename(v)}
      />
      <ConfirmDialog
        open={mode?.kind === 'delete'}
        title={t('space.delete.title')}
        message={mode?.kind === 'delete' ? t('space.delete.message', { name: mode.space.name }) : ''}
        confirmLabel={t('space.delete')}
        danger
        busy={busy}
        error={error}
        onConfirm={() => void remove()}
        onClose={close}
      />
    </>
  );

  return {
    create: () => setMode({ kind: 'create' }),
    rename: (space: Space) => setMode({ kind: 'rename', space }),
    remove: (space: Space) => setMode({ kind: 'delete', space }),
    dialogs,
  };
}
