/**
 * A few pieces of work at a time, and a limited number that wait. `add` gives a promise for the end of the work, or null when
 * there is no place. Work with the same name as one that still waits is that one. The work itself must not throw.
 */
export function boundedQueue(atOnce: number, most: number) {
  const waiting: { name: string | null; start: () => void; done: Promise<void> }[] = [];
  let running = 0;
  const next = () => {
    while (running < atOnce && waiting.length) { running++; waiting.shift()!.start(); }
  };
  return {
    add(name: string | null, work: () => Promise<void>): Promise<void> | null {
      const same = name === null ? undefined : waiting.find(each => each.name === name);
      if (same) return same.done;
      if (waiting.length >= most) return null;
      let start!: () => void;
      const done = new Promise<void>(resolve => { start = resolve; }).then(work).finally(() => { running--; next(); });
      waiting.push({ name, start, done });
      next();
      return done;
    },
  };
}
