import { useEffect, useRef, useState } from 'preact/hooks';

/** The user's notes, kept in the same file as the question. */
export function Notes({ text, onSave }: { text: string; onSave: (text: string) => void }) {
  const [draft, setDraft] = useState(text);
  const timer = useRef<number | undefined>(undefined);
  const unsaved = useRef<string | undefined>(undefined);
  const flush = () => {
    window.clearTimeout(timer.current);
    if (unsaved.current !== undefined) onSave(unsaved.current);
    unsaved.current = undefined;
  };
  useEffect(() => flush, []);
  // The file may be edited too. What is being typed here wins. A saved text comes back
  // without the space at its end, which is no reason to move the cursor.
  useEffect(() => {
    if (unsaved.current === undefined && text.trim() !== draft.trim()) setDraft(text);
  }, [text]);
  return (
    <section class="notes">
      <label for="notes">Notes</label>
      <textarea
        id="notes"
        value={draft}
        onBlur={flush}
        onKeyDown={e => (e.ctrlKey || e.metaKey) && flush()}
        onInput={e => {
          setDraft((unsaved.current = e.currentTarget.value));
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(flush, 500);
        }}
      />
    </section>
  );
}
