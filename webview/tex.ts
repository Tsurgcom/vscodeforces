/** Codeforces uses MathJax, which accepts a few things that KaTeX does not. */
export const forKatex = (tex: string) =>
  tex
    .replace(/\\(text(?:tt|bf|it|rm|sf)?|mbox)\s*\{((?:[^{}\\]|\\.)*)\}/g, (_, name, inner: string) => {
      // Inside text these are ordinary characters.
      const plain = inner.replace(/\\.|[#%&_]|\^/g, char => (char === '^' ? '\\textasciicircum{}' : char.length > 1 ? char : `\\${char}`));
      return `\\${name}{${plain}}`;
    })
    .replace(/\\(begin|end)\{(align|eqnarray)(\*?)\}/g, (_, edge, name) =>
      name === 'align' ? `\\${edge}{aligned}` : edge === 'begin' ? '\\begin{array}{rcl}' : '\\end{array}',
    );

/** Without `trust`, KaTeX prints the name of a link command in red. Only web links are let through. */
export const KATEX = {
  throwOnError: false,
  strict: false,
  colorIsTextColor: true,
  trust: ({ command, protocol }: { command: string; protocol?: string }) =>
    (command === '\\href' || command === '\\url') && /^https?$/.test(protocol ?? ''),
} as const;
