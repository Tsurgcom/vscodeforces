import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { picturesOf } from './markdown';

/** Larger ones stay on the web. */
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_COUNT = 200;
const TIMEOUT_MS = 20_000;

/** Pictures that can't be had, at least not today. */
const refused = new Set<string>();

export interface Picture {
  /** Without a folder. Made from the address, which may have signs in it that a file can't have. */
  name: string;
  content: Buffer;
}

const stemOf = (address: string) => createHash('sha256').update(address).digest('hex').slice(0, 24);

/** The pictures of a statement that are in a folder, by address. */
export async function findPictures(folder: string, html: string): Promise<Map<string, string>> {
  const addresses = picturesOf(html);
  const names = addresses.length ? await readdir(folder).catch(() => [] as string[]) : [];
  const files = new Map(names.filter(name => !name.endsWith('.tmp')).map(name => [name.split('.')[0], join(folder, name)]));
  return new Map(addresses.flatMap(address => {
    const file = files.get(stemOf(address));
    return file ? [[address, file] as const] : [];
  }));
}

/** Loads the pictures of a statement that are not in `known`, one after the other. Those that can't be had are left out. */
export async function* loadPictures(html: string, known: ReadonlyMap<string, string>, get: typeof fetch = fetch): AsyncGenerator<Picture> {
  /** Sites that don't answer, or because there is no connection. */
  const silent = new Set<string>();
  for (const address of picturesOf(html).slice(0, MAX_COUNT)) {
    const { host } = new URL(address);
    if (known.has(address) || refused.has(address) || silent.has(host)) continue;
    try {
      const response = await get(address, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      const content = response.ok && response.url.startsWith('https:') ? await contentOf(response) : undefined;
      // What is no picture is a page that says why there is none, or that wants to see a person first.
      const type = content && typeOf(content);
      if (type) yield { name: `${stemOf(address)}.${type}`, content };
      else refused.add(address);
      if (!content) await response.body?.cancel().catch(() => {});
    } catch {
      silent.add(host);
    }
  }
}

async function contentOf({ headers, body }: Response): Promise<Buffer | undefined> {
  if (!body || Number(headers.get('content-length')) > MAX_BYTES) return undefined;
  const parts: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop cancels the rest.
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    if ((size += part.length) > MAX_BYTES) return undefined;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** What kind of picture it really is, whatever the server and the address say. */
function typeOf(content: Buffer): string | undefined {
  const start = content.toString('latin1', 0, 1024);
  if (start.startsWith('\x89PNG\r\n')) return 'png';
  if (/^GIF8[79]a/.test(start)) return 'gif';
  if (start.startsWith('\xff\xd8\xff')) return 'jpg';
  if (/^RIFF[\s\S]{4}WEBP/.test(start)) return 'webp';
  if (/^[\s\S]{4}ftypavi[fs]/.test(start)) return 'avif';
  if (/^BM[\s\S]{4}\0{4}/.test(start)) return 'bmp';
  // In an `img`, which is all that we use, scripts inside of it do not run.
  if (/^(\xef\xbb\xbf)?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE svg[^>[]*(\[[^\]]*\])?>\s*)*<svg[\s>]/i.test(start)) return 'svg';
  return undefined;
}
