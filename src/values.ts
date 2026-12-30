/** What is left of settings after someone has typed them by hand. */

/** The value, or the default if it is of another type. */
export function sane<T>(value: unknown, standard: T): T {
  const kind = (thing: unknown) => (thing === null ? 'null' : Array.isArray(thing) ? 'list' : typeof thing);
  return standard === undefined || kind(value) === kind(standard) ? (value as T) : standard;
}

export const within = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Text sizes of questions, in percent. */
const TEXT_SIZES = [80, 90, 100, 112, 125, 140, 160, 180, 200];

/** The next larger or smaller size. */
export const resized = (size: number, larger: boolean) =>
  (larger ? TEXT_SIZES.find(other => other > size) : TEXT_SIZES.findLast(other => other < size)) ?? size;

/** Whether something happened less than `age` ago. The clock may have been wrong then, and later than now is no answer. */
export const isRecent = (at: number, age: number, now = Date.now()) => now >= at && now - at < age;
