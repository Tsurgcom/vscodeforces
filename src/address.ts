const SITE = 'https://codeforces.com';

/** The full address of a link or picture in a statement. Statements have some that start in the middle. */
export function webAddress(value: string): string | undefined {
  const url = URL.parse(value.trim(), SITE);
  // Old statements use plain http, which VS Code blocks.
  if (url && /(^|\.)codeforces\.(com|ru)$/.test(url.hostname)) url.protocol = 'https:';
  return url?.href;
}

/** Whether a submit form at this path is for one problem, which it then has no field for. */
export const isSubmitPathOf = (path: string, contestId: number, index: string) =>
  [`/problemset/submit/${contestId}/${index}`, `/contest/${contestId}/submit/${index}`, `/gym/${contestId}/submit/${index}`].some(own => own.toLowerCase() === path.replace(/\/$/, '').toLowerCase());

/** What a picture shows. With several sizes and nothing else, the first one will do. */
export const pictureSource = (src: string | null | undefined, sizes: string | null | undefined) => src?.trim() || sizes?.trim().split(/,?\s+/)[0] || undefined;
