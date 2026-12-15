// Socket falso e fábrica moram em `src/` (o harness do E2E também usa); o relógio é só de teste.
export { closeError, FakeSocket, fakeFactory } from "../src/fake-socket.ts";

/** Relógio falso: anota as esperas e dispara quando o teste mandar. */
export function fakeClock() {
  const pending = new Map<number, { fn: () => void; ms: number }>();
  const delays: number[] = [];
  let next = 1;
  return {
    delays,
    pendingCount: () => pending.size,
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const id = next++;
        pending.set(id, { fn, ms });
        delays.push(ms);
        return id;
      },
      clearTimeout: (h: unknown) => {
        pending.delete(h as number);
      },
    },
    /** Dispara todas as esperas pendentes. */
    fire: () => {
      const all = [...pending.values()];
      pending.clear();
      for (const t of all) t.fn();
    },
  };
}
