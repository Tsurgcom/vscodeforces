/** One small card for footnotes and limits. Shown on hover, or on focus for keyboards. */

const GAP = 6;
let card: HTMLElement | undefined;
let hideTimer: number | undefined;

function show(anchor: HTMLElement, content: Node) {
  hide();
  card = document.createElement('div');
  card.className = 'popover text';
  card.role = 'tooltip';
  card.id = 'popover';
  card.append(content);
  card.onmouseenter = () => window.clearTimeout(hideTimer);
  card.onmouseleave = hideSoon;
  document.body.append(card);
  anchor.setAttribute('aria-describedby', 'popover');

  const from = anchor.getBoundingClientRect();
  const { width, height } = card.getBoundingClientRect();
  const left = Math.max(8, Math.min(from.left + from.width / 2 - width / 2, window.innerWidth - width - 8));
  const above = from.top - height - GAP;
  card.style.left = `${left}px`;
  card.style.top = `${above >= 44 ? above : from.bottom + GAP}px`;
}

export function hide() {
  window.clearTimeout(hideTimer);
  document.querySelector('[aria-describedby="popover"]')?.removeAttribute('aria-describedby');
  card?.remove();
  card = undefined;
}

const hideSoon = () => {
  window.clearTimeout(hideTimer);
  // Leaves time to reach the card, which may contain links.
  hideTimer = window.setTimeout(hide, 150);
};

export function attachPopover(anchor: HTMLElement, content: () => Node, focusable: boolean) {
  anchor.addEventListener('mouseenter', () => show(anchor, content()));
  anchor.addEventListener('mouseleave', hideSoon);
  if (!focusable) return;
  anchor.tabIndex = 0;
  anchor.addEventListener('focus', () => show(anchor, content()));
  anchor.addEventListener('blur', hide);
}

window.addEventListener('scroll', hide, { passive: true });
window.addEventListener('keydown', event => event.key === 'Escape' && hide());
