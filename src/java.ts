/** Finds the class a Java solution starts in, and the class its file must be named after. */
export function javaClasses(source: string): { main: string; file: string } {
  // Comments and strings may hold anything, so blank them out first.
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, ' ');
  let depth = 0;
  let current: string | undefined;
  let main: string | undefined;
  let shown: string | undefined;
  for (const [token, isPublic, name] of code.matchAll(/[{}]|(\bpublic\s+)?(?:\b(?:final|abstract|strictfp)\s+)*\b(?:class|record|enum|interface)\s+(\w+)|\bvoid\s+main\s*\(/g)) {
    if (token === '{') depth++;
    else if (token === '}') depth--;
    else if (name) {
      if (depth > 0) continue;
      current = name;
      if (isPublic) shown = name;
    } else if (depth === 1) main ??= current;
  }
  main ??= shown ?? current ?? 'Main';
  return { main, file: shown ?? main };
}
