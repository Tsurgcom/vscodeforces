/** An entry of the "Contest materials" box beside a problem. */
export interface Material {
  url: string;
  /** What the box calls it, such as "Tutorial (en)". */
  text: string;
  /** The title of the page behind it. */
  title: string;
}

/** The editorial among the materials of a round, in English if there is a choice. */
export function pickEditorial(materials: Material[]): string | undefined {
  const rank = ({ text, title }: Material) => {
    const locale = /\((\w\w)\)\s*$/.exec(text)?.[1];
    const language = locale === 'en' ? 0 : locale || /[а-я]/i.test(text + title) ? 2 : 1;
    return language + (/video|видео/i.test(text + title) ? 3 : 0);
  };
  return materials
    .filter(({ url, text, title }) => /^https?:/.test(url) && !/announce|анонс/i.test(text) && /tutorial|editorial|analysis|разбор/i.test(`${text} ${title}`))
    .sort((a, b) => rank(a) - rank(b))[0]?.url;
}
