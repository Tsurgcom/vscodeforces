import { type ComponentChildren, render } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { CatalogData, CatalogRow, FilterChange, PickedProblems, ProblemsMessage, ProblemsState, ProgressStatus } from '../src/messages';
import { parseProblemRef, problemId } from '../src/model';
import { CheckBox, Count, ProblemTools, useChoosing } from './operations';
import { isPlain, isRemoval, offerMenu, openMenu, press, type } from './picking';
import { type Selection, follow, move, rowsOf, startWith, targets } from './selection';
import { Icon, IconButton, Rating, Star, vscode } from './shared';
import './problems.css';

const send = (message: ProblemsMessage) => vscode.postMessage(message);

const LOW = 800;
const HIGH = 3500;
const RATINGS = Array.from({ length: (HIGH - LOW) / 100 + 1 }, (_, i) => LOW + i * 100);
/** The height of a row in VS Code's own lists. */
const ROW = 22;

type Progress = 'all' | 'unsolved' | 'tried' | 'solved' | 'saved';
type Sort = 'newest' | 'popular' | 'easiest' | 'hardest';

interface Filters {
  text: string;
  from: number;
  to: number;
  tags: string[];
  progress: Progress;
  sort: Sort;
}

const DEFAULTS: Filters = { text: '', from: LOW, to: HIGH, tags: [], progress: 'all', sort: 'newest' };

const SORTS: Record<Sort, ((a: CatalogRow, b: CatalogRow) => number) | undefined> = {
  newest: undefined,
  popular: (a, b) => b[4] - a[4],
  easiest: (a, b) => (a[2] || 9999) - (b[2] || 9999) || b[4] - a[4],
  hardest: (a, b) => b[2] - a[2] || a[4] - b[4],
};

type SectionId = 'started' | 'suggested' | 'saved' | 'abandoned' | 'solved' | 'all';

interface SectionRow {
  section: SectionId;
  title: string;
  detail?: string;
  open: boolean;
}

interface ProblemRow {
  /** The section it is listed in. A problem can be in several. */
  within?: SectionId;
  id: string;
  name: string;
  rating?: number;
  /** Follows the number, such as the first line of the user's notes. */
  detail?: string;
  tooltip?: string;
  /** Left out where the section already says it. */
  status?: ProgressStatus;
  /** It is not there because of files of the user, and need not be. */
  dismissable?: boolean;
}

type Row = SectionRow | ProblemRow;

const keyOf = (row: Row) => ('section' in row ? row.section : `${row.within ?? ''}/${row.id}`);

const firstLine = (notes?: string) => notes?.trim().split('\n')[0].slice(0, 200);
const fromCatalog = ([id, name, rating, , solvedCount]: CatalogRow, state: ProblemsState): ProblemRow => ({
  id,
  name,
  rating,
  status: state.progress[id],
  tooltip: `Solved by ${solvedCount.toLocaleString()}`,
});

function sections(catalog: CatalogData, state: ProblemsState, closed: SectionId[]): Row[] {
  const byId = new Map(catalog.rows.map(row => [row[0], row]));
  const mine = (group: string) =>
    state.mine
      .filter(item => item.group === group)
      .map(
        (item): ProblemRow => ({
          id: item.id,
          name: item.name,
          rating: item.rating,
          detail: firstLine(item.notes),
          tooltip: item.reason,
          status: group === 'saved' ? state.progress[item.id] : undefined,
          dismissable: group === 'started' && !item.local,
        }),
      );
  const started = mine('started');
  const suggested = state.suggested.flatMap(({ id, reason }): ProblemRow[] => {
    const row = started.some(item => item.id === id) ? undefined : byId.get(id);
    return row ? [{ ...fromCatalog(row, state), tooltip: reason, dismissable: true }] : [];
  });
  const all: [SectionId, string, () => ProblemRow[], number, string?][] = [
    ['started', 'In Progress', () => started, started.length],
    ['suggested', 'Suggested', () => suggested, catalog.rows.length, `rated around ${state.level}`],
    ['saved', 'Saved', () => mine('saved'), mine('saved').length],
    ['abandoned', 'Abandoned', () => mine('abandoned'), mine('abandoned').length],
    ['solved', 'Solved', () => mine('solved'), mine('solved').length],
    ['all', 'All Problems', () => catalog.rows.map(row => fromCatalog(row, state)), catalog.rows.length],
  ];
  return all
    .filter(([, , , size]) => size > 0)
    .flatMap(([section, title, rows, , detail]) => {
      const open = !closed.includes(section);
      return [{ section, title, detail, open }, ...(open ? rows().map(row => ({ ...row, within: section })) : [])];
    });
}

function search(catalog: CatalogData, state: ProblemsState, filters: Filters): ProblemRow[] {
  // A number or an address names one problem. It goes first, or alone if nothing else matches.
  const ref = parseProblemRef(filters.text);
  const exact = ref && problemId(ref);
  const words = filters.text.toLowerCase().split(/\s+/).filter(Boolean);
  const wanted = filters.tags.map(tag => catalog.tags.indexOf(tag));
  const anyRating = filters.from === LOW && filters.to === HIGH;
  const saved = new Set(state.saved);
  const mine = new Map(state.mine.map(item => [item.id, item]));
  const allowed = (id: string) => {
    const status = state.progress[id];
    if (filters.progress === 'all') return true;
    if (filters.progress === 'saved') return saved.has(id);
    return filters.progress === 'unsolved' ? status !== 'solved' : status === filters.progress;
  };
  // Gym problems and very new ones are not in the problemset, but may be in the user's folder.
  const listed = new Set(catalog.rows.map(row => row[0]));
  const unlisted = state.mine.filter(item => !listed.has(item.id)).map((item): CatalogRow => [item.id, item.name, item.rating ?? 0, [], 0]);
  const rows = [...unlisted, ...catalog.rows].filter(([id, name, rating, tags]) => {
    if (wanted.some(tag => !tags.includes(tag)) || !allowed(id)) return false;
    if (!anyRating && (rating < filters.from || rating > filters.to)) return false;
    const text = `${id} ${name} ${mine.get(id)?.notes ?? ''}`.toLowerCase();
    return words.every(word => text.includes(word)) || id === exact;
  });
  const compare = SORTS[filters.sort];
  if (compare) rows.sort(compare);
  const found = rows.findIndex(([id]) => id === exact);
  if (found > 0) rows.unshift(...rows.splice(found, 1));
  return rows.map(row => ({ ...fromCatalog(row, state), detail: firstLine(mine.get(row[0])?.notes) }));
}

function App({ catalog, state }: { catalog: CatalogData; state: ProblemsState }) {
  const [filters, setFilters] = useState<Filters>({ ...DEFAULTS, ...vscode.getState()?.filters });
  const [closed, setClosed] = useState<SectionId[]>(vscode.getState()?.closed ?? ['abandoned']);
  const [showFilters, setShowFilters] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);

  const change = (part: Partial<Filters>) => {
    const next = { ...filters, ...part };
    vscode.setState({ ...vscode.getState(), filters: next });
    setFilters(next);
  };
  filterBy = ({ tag, on }) => {
    const others = filters.tags.filter(other => other !== tag);
    change({ tags: on ? [...others, tag] : others });
  };
  useEffect(() => send({ type: 'tags', tags: filters.tags }), [filters.tags]);
  const toggle = (section: SectionId) => {
    const next = closed.includes(section) ? closed.filter(id => id !== section) : [...closed, section];
    vscode.setState({ ...vscode.getState(), closed: next });
    setClosed(next);
  };

  const { text, tags, ...rest } = filters;
  const filtered = tags.length > 0 || Object.entries(rest).some(([key, value]) => DEFAULTS[key as keyof Filters] !== value);
  const searching = filtered || text.trim() !== '';
  const rows = useMemo(
    () => (searching ? search(catalog, state, filters) : sections(catalog, state, closed)),
    [catalog, state, filters, closed, searching],
  );
  const [chosen, setChosen] = useState<Chosen>();
  const openRandom = () => {
    const problems = rows as ProblemRow[];
    const unsolved = problems.filter(row => row.status !== 'solved');
    const pool = unsolved.length ? unsolved : problems;
    send({ type: 'open', id: pool[Math.floor(Math.random() * pool.length)].id });
  };

  return (
    <>
      <div class={`search${chosen ? ' choosing' : ''}`}>
        {chosen && (
          <div class="choice">
            <Count count={chosen.picked.problems.length} onClear={chosen.clear} />
            <ProblemTools picked={chosen.picked} send={send} onMenu={button => openMenu(list.current!, chosen.picked, button)} />
          </div>
        )}
        <input
          ref={box}
          type="text"
          aria-label="Search problems"
          placeholder="Search problems"
          value={text}
          onInput={e => change({ text: e.currentTarget.value })}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') list.current?.focus();
            else if (e.key === 'Escape') change({ text: '' });
            else if (e.key === 'Enter' && searching && rows[0]) send({ type: 'open', id: (rows[0] as ProblemRow).id });
            else return;
            e.preventDefault();
          }}
        />
        <div class="in-box">
          {text && (
            <IconButton
              icon="close"
              label="Clear"
              onClick={() => {
                change({ text: '' });
                box.current?.focus();
              }}
            />
          )}
          <IconButton icon={filtered ? 'filter-filled' : 'filter'} label="Filter" pressed={showFilters} onClick={() => setShowFilters(!showFilters)} />
        </div>
      </div>
      {showFilters && <FilterForm filters={filters} tags={catalog.tags} onChange={change} />}
      {state.error && <p class="error" role="alert">{state.error}</p>}
      {searching && (
        <div class="results">
          <span role="status">
            {rows.length.toLocaleString()} {rows.length === 1 ? 'problem' : 'problems'}
          </span>
          <div>
            {rows.length > 1 && <button class="link" onClick={openRandom}>Open random</button>}
            {filtered && (
              <button
                class="link"
                onClick={() => {
                  change({ ...DEFAULTS, text });
                  // The button is gone now, and would take the keyboard with it.
                  box.current?.focus();
                }}
              >
                Clear filters
              </button>
            )}
          </div>
        </div>
      )}
      {!catalog.rows.length && !state.error && <p class="empty">{state.loading ? 'Loading problems…' : 'No problems loaded.'}</p>}
      <List key={String(searching)} element={list} rows={rows} state={state} filters={filters} onToggle={toggle} onChoose={setChosen} />
    </>
  );
}

interface FilterFormProps {
  filters: Filters;
  tags: string[];
  onChange: (part: Partial<Filters>) => void;
}

function FilterForm({ filters, tags, onChange }: FilterFormProps) {
  const ratings = (from: number, to: number) => RATINGS.filter(r => r >= from && r <= to).map(r => <option value={r}>{r}</option>);
  return (
    <div class="filters">
      <label for="from">Rating</label>
      <div class="between">
        <select id="from" aria-label="Lowest rating" value={filters.from} onChange={e => onChange({ from: Number(e.currentTarget.value) })}>
          {ratings(LOW, filters.to)}
        </select>
        to
        <select aria-label="Highest rating" value={filters.to} onChange={e => onChange({ to: Number(e.currentTarget.value) })}>
          {ratings(filters.from, HIGH)}
        </select>
      </div>
      <label for="tags">Tags</label>
      <div>
        <select
          id="tags"
          value=""
          onChange={e => {
            onChange({ tags: [...filters.tags, e.currentTarget.value] });
            e.currentTarget.value = '';
          }}
        >
          <option value="">{filters.tags.length ? 'Add another' : 'Any'}</option>
          {tags.filter(tag => !filters.tags.includes(tag)).map(tag => <option value={tag}>{tag}</option>)}
        </select>
        {filters.tags.map(tag => (
          <button
            class="tag"
            key={tag}
            aria-label={`Remove tag ${tag}`}
            onClick={() => {
              onChange({ tags: filters.tags.filter(t => t !== tag) });
              document.getElementById('tags')!.focus();
            }}
          >
            {tag}
            <Icon name="close" />
          </button>
        ))}
      </div>
      <label for="status">Status</label>
      <select id="status" value={filters.progress} onChange={e => onChange({ progress: e.currentTarget.value as Progress })}>
        <option value="all">Any</option>
        <option value="unsolved">Not solved</option>
        <option value="tried">Tried</option>
        <option value="solved">Solved</option>
        <option value="saved">Saved</option>
      </select>
      <label for="sort">Sort by</label>
      <select id="sort" value={filters.sort} onChange={e => onChange({ sort: e.currentTarget.value as Sort })}>
        <option value="newest">Newest</option>
        <option value="popular">Most solved</option>
        <option value="easiest">Easiest</option>
        <option value="hardest">Hardest</option>
      </select>
    </div>
  );
}

interface ListProps {
  element: { current: HTMLDivElement | null };
  rows: Row[];
  state: ProblemsState;
  filters: Filters;
  onToggle: (section: SectionId) => void;
  onChoose: (chosen?: Chosen) => void;
}

/** The problems that the user is picking. */
interface Chosen {
  picked: PickedProblems;
  clear: () => void;
}

/** Works like VS Code's own trees. Draws only the rows in view, since there are over ten thousand. */
function List({ element, rows, state, filters, onToggle, onChoose }: ListProps) {
  const [view, setView] = useState({ top: 0, height: 600 });
  const keys = useMemo(() => rowsOf(rows.map(keyOf), rows.filter(row => 'section' in row).map(keyOf)), [rows]);
  const [before, setList] = useState<Selection>(() => startWith(keys));
  const list = useMemo(() => follow(before, keys), [before, keys]);
  const current = list.current === undefined ? -1 : keys.places.get(list.current)!;
  const saved = useMemo(() => new Set(state.saved), [state.saved]);
  const { isChoosing, check, setMarked } = useChoosing(list, setList);

  useEffect(() => {
    const list = element.current!;
    const observer = new ResizeObserver(() => setView({ top: list.scrollTop, height: list.clientHeight }));
    observer.observe(list);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    element.current!.scrollTop = 0;
    setList(startWith(keys));
    // New progress must not throw the reader back to the top, so only new filters do.
  }, [filters]);

  // Rows added or removed above the ones in view must not move them.
  const previous = useRef(rows);
  useLayoutEffect(() => {
    const list = element.current!;
    const anchor = previous.current[Math.ceil(list.scrollTop / ROW)];
    const before = Math.ceil(list.scrollTop / ROW);
    const after = anchor && list.scrollTop > 0 ? rows.findIndex(row => keyOf(row) === keyOf(anchor)) : -1;
    if (after >= 0 && after !== before) list.scrollTop += (after - before) * ROW;
    previous.current = rows;
  }, [rows]);

  const act = (row: Row | undefined) => {
    if (!row) return;
    if ('section' in row) onToggle(row.section);
    else send({ type: 'open', id: row.id });
  };
  const show = (next: Selection) => {
    setList(next);
    const top = next.current === undefined ? -1 : keys.places.get(next.current)! * ROW;
    const box = element.current!;
    if (top < 0) return;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (top + ROW > box.scrollTop + box.clientHeight) box.scrollTop = top + ROW - box.clientHeight;
  };
  const goTo = (position: number) => position >= 0 && show(move(list, position - current));
  /** The problems that an action on a row is about. */
  const pick = (key = list.current): PickedProblems | undefined => {
    return describe(key === undefined || !keys.places.has(key) ? [] : targets(list, key));
  };
  const describe = (about: Iterable<string>): PickedProblems | undefined => {
    const picked = [...about].map(key => rows[keys.places.get(key)!] as ProblemRow);
    if (!picked.length) return undefined;
    const problems = [...new Set(picked.map(({ id }) => id))];
    const local = new Set(state.mine.filter(item => item.local).map(({ id }) => id));
    const abandoned = new Set(state.mine.filter(({ group }) => group === 'abandoned').map(({ id }) => id));
    const toStart = problems.filter(id => !local.has(id) || abandoned.has(id));
    const submittable = problems.filter(id => local.has(id) && !abandoned.has(id) && !picked.some(row => row.id === id && row.status === 'solved') && !state.mine.some(item => item.id === id && item.group === 'solved'));
    return {
      problems,
      several: problems.length > 1,
      all: false,
      toStart,
      startable: toStart.length > 0,
      abandonable: submittable.length > 0,
      removable: problems.some(id => local.has(id)),
      submittable,
      saved: problems.every(id => saved.has(id)),
      dismissable: picked.every(({ dismissable }) => dismissable),
    };
  };
  useLayoutEffect(() => {
    const picked = isChoosing ? describe(list.selected) : undefined;
    const clear = () => {
      setList(now => ({ ...now, selected: new Set() }));
      element.current?.focus({ preventScroll: true });
    };
    onChoose(picked && { picked, clear });
  }, [isChoosing, list.selected, rows, state.mine, saved]);
  const onKeyDown = (event: KeyboardEvent) => {
    // Buttons inside a row handle their own keys.
    if (event.target !== event.currentTarget) return;
    const row = rows[current];
    const next = type(list, event, Math.floor(view.height / ROW));
    const picked = event.key === 's' || isRemoval(event) ? pick() : undefined;
    if (event.key === 'Escape') setMarked(false);
    if (next) show(next);
    else if (event.key === ' ' && list.current !== undefined && row && !('section' in row)) check(list.current, event.shiftKey);
    else if (event.key === 'Enter' || (event.key === ' ' && row && 'section' in row)) act(row);
    else if (event.key === 'ArrowLeft' && row) {
      if (!('section' in row)) goTo(rows.findLastIndex((other, i) => i < current && 'section' in other));
      else if (row.open) onToggle(row.section);
    } else if (event.key === 'ArrowRight' && row && 'section' in row) {
      if (row.open) goTo(current + 1);
      else onToggle(row.section);
    } else if (picked && !isRemoval(event)) send({ type: 'save', ids: picked.problems });
    else if (picked?.removable) send({ type: 'remove', ids: picked.problems });
    else return;
    event.preventDefault();
  };

  const first = Math.max(0, Math.floor(view.top / ROW) - 5);
  const last = Math.min(rows.length, Math.ceil((view.top + view.height) / ROW) + 5);
  return (
    <div
      class={`list${isChoosing ? ' choosing' : ''}`}
      ref={element}
      tabIndex={0}
      role="tree"
      aria-label="Problems"
      aria-multiselectable="true"
      aria-activedescendant={current >= 0 ? `row-${current}` : undefined}
      onKeyDown={onKeyDown}
      onFocus={e => e.target === e.currentTarget && current < 0 && setList(move(list, first ? first + 6 : 1))}
      onContextMenu={e =>
        offerMenu(
          e,
          clicked => (clicked ? pick(clicked.closest<HTMLElement>('.row')?.dataset.key ?? '') : pick()),
          () => document.getElementById(`row-${current}`),
        )
      }
      onScroll={e => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
    >
      <div style={{ height: `${rows.length * ROW}px` }} />
      {rows.slice(first, last).map((row, i) => {
        const position = first + i;
        const isSection = 'section' in row;
        const key = keyOf(row);
        return (
          <div
            key={key}
            id={`row-${position}`}
            data-key={key}
            class={`row${isSection ? ' section' : ''}${list.selected.has(key) ? ' selected' : ''}${position === current ? ' current' : ''}`}
            role="treeitem"
            aria-level={isSection ? 1 : 2}
            aria-expanded={isSection ? row.open : undefined}
            aria-selected={isSection ? undefined : list.selected.has(key)}
            style={{ top: `${position * ROW}px` }}
            title={isSection ? undefined : [`${row.id}. ${row.name}`, row.tooltip].filter(Boolean).join('\n')}
            // Set before focus arrives, so focusing the list does not pick another row.
            onMouseDown={e => {
              setList(press(list, key, e));
              if (!e.button) setMarked(!isPlain(e));
            }}
            onClick={e => isPlain(e) && act(row)}
          >
            {!isSection && <CheckBox name={row.name} checked={isChoosing && list.selected.has(key)} onCheck={isRange => check(key, isRange)} />}
            {isSection ? <SectionLine row={row} /> : <ProblemLine row={row} saved={saved.has(row.id)} />}
          </div>
        );
      })}
    </div>
  );
}

const SectionLine = ({ row }: { row: SectionRow }) => (
  <>
    <Icon name={row.open ? 'chevron-down' : 'chevron-right'} />
    <span>{row.title}</span>
    <span class="detail note">{row.detail}</span>
    {row.section === 'suggested' && (
      <Tools>
        <IconButton icon="settings" label="Change rating" onClick={() => send({ type: 'pick-level' })} />
        <IconButton icon="refresh" label="Suggest others" onClick={() => send({ type: 'shuffle' })} />
      </Tools>
    )}
  </>
);

const ProblemLine = ({ row, saved }: { row: ProblemRow; saved: boolean }) => (
  <>
    <span class="name">{row.name}</span>
    <span class="detail">{row.id}</span>
    <span class="detail note">{row.detail}</span>
    <Tools>
      <Star saved={saved} onClick={() => send({ type: 'save', ids: [row.id] })} />
      {row.dismissable && <IconButton icon="close" label="Don't show again" onClick={() => send({ type: 'dismiss', ids: [row.id] })} />}
    </Tools>
    {row.status && <i class={`codicon codicon-${row.status === 'solved' ? 'check' : 'circle-small-filled'} ${row.status}`} role="img" aria-label={row.status} />}
    {row.rating ? <Rating value={row.rating} /> : null}
  </>
);

/** Actions for one row. They must not also open, fold or select it. */
const Tools = ({ children }: { children: ComponentChildren }) => (
  <span class="tools" onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    {children}
  </span>
);

const root = document.getElementById('root')!;
let catalog: CatalogData = { type: 'catalog', rows: [], tags: [] };
let state: ProblemsState | undefined;
let filterBy = (_: FilterChange) => {};
window.addEventListener('message', event => {
  const message = event.data as CatalogData | ProblemsState | FilterChange;
  if (message.type === 'filter') return filterBy(message);
  if (message.type === 'catalog') catalog = message;
  else state = message;
  if (state) render(<App catalog={catalog} state={state} />, root);
});
send({ type: 'ready' });
