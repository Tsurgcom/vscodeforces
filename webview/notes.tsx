import { useEffect, useRef, useState } from 'preact/hooks';

/** The user's notes, kept in the same file as the question. */
export function Notes({ text, onSave }: { text: string; onSave: (text: string, base: string) => void }) {
  const [draft, setDraft] = useState(text);
  const timer = useRef<number | undefined>(undefined);
  const unsaved = useRef<string | undefined>(undefined);
  /** What the draft was made from, so that changes made elsewhere meanwhile are not lost. */
  const base = useRef(text);
  /** Saved, but not back yet. */
  const sent = useRef<string[]>([]);
  const flush = () => {
    window.clearTimeout(timer.current);
    if (unsaved.current === undefined) return;
    onSave(unsaved.current, base.current);
    sent.current.push((base.current = unsaved.current));
    unsaved.current = undefined;
  };
  useEffect(() => flush, []);
  // The file may be edited too. What is being typed here wins. A saved text comes back
  // without the space at its end, which is no reason to move the cursor.
  useEffect(() => {
    const own = sent.current.findIndex(other => other.trim() === text.trim());
    if (own >= 0) return void sent.current.splice(0, own + 1);
    if (unsaved.current !== undefined) return;
    base.current = text;
    sent.current = [];
    if (text.trim() !== draft.trim()) setDraft(text);
  }, [text]);
  return (
    <section class="notes" data-vscode-context='{"webviewSection":"notes"}'>
      <label for="notes">Notes</label>
      <textarea
        id="notes"
        value={draft}
        onBlur={flush}
        // VS Code may be about to close.
        onKeyDown={e => (e.ctrlKey || e.metaKey || e.altKey) && flush()}
        onInput={e => {
          setDraft((unsaved.current = e.currentTarget.value));
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(flush, 500);
        }}
      />
    </section>
  );
}
