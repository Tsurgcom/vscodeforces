/**
 * What tells VS Code which browser tab shows a page, for `workbench.action.browser.open`.
 * Nothing for addresses that it could misread: it takes them for patterns, and an empty value for a mistake.
 */
export function filterFor(url: string): string | undefined {
  const { href, hash, pathname, searchParams } = new URL(url);
  const isPlain = /^[\w./-]*$/.test(pathname) && [...searchParams].every(([, value]) => /^[\w.-]+$/.test(value));
  // A pattern of only a slash matches nothing, so this one adds a choice between nothing and nothing.
  if (pathname === '/' && !searchParams.size) return `${href.slice(0, href.length - hash.length)}{,}`;
  return isPlain ? href.slice(0, href.length - hash.length) : undefined;
}

/** Whether two addresses are the same page, wherever on it they lead to. */
export const isSamePage = (a: string, b: string) => a.split('#')[0] === b.split('#')[0];
