import { NoteView } from '../components/NoteView';
import type { Route } from '../lib/router';

/** 单独打开一条笔记（速记列表、提示里的链接）。 */
export function NotePage({ route }: { route: Route }) {
  const id = route.parts[1];
  return (
    <div className="single-page note-page">
      <NoteView id={id} onBack={() => (window.history.length > 1 ? window.history.back() : (window.location.hash = '#/inbox'))} />
    </div>
  );
}
