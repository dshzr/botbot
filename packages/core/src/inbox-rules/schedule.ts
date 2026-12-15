/** Faixa de atendimento em hora local, `HH:MM`. */
export type ScheduleRange = { start: string; end: string };
/** Horário da caixa: faixas por dia da semana (0 = domingo … 6 = sábado). */
export type InboxSchedule = {
  days: Partial<Record<0 | 1 | 2 | 3 | 4 | 5 | 6, ScheduleRange[]>>;
};

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timezone, f);
  }
  return f;
}

/** Dia da semana e segundos desde a meia-noite, na hora local do fuso. */
function localClock(timezone: string, at: Date): { day: number; seconds: number } {
  const parts: Record<string, string> = {};
  for (const p of formatterFor(timezone).formatToParts(at)) parts[p.type] = p.value;
  const day = WEEKDAYS[parts.weekday ?? ""];
  if (day === undefined) throw new Error(`dia da semana inesperado para o fuso ${timezone}`);
  const hour = Number(parts.hour) % 24;
  return { day, seconds: hour * 3600 + Number(parts.minute) * 60 + Number(parts.second) };
}

/** `HH:MM` → segundos; `24:00` vale só como fim. Formato inválido → `null`. */
function parseTime(value: string, isEnd: boolean): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59) return null;
  if (h === 24 && min === 0 && isEnd) return 24 * 3600;
  if (h > 23) return null;
  return h * 3600 + min * 60;
}

function rangesOf(schedule: InboxSchedule, day: number): { start: number; end: number }[] {
  const ranges = schedule.days[day as 0] ?? [];
  const out: { start: number; end: number }[] = [];
  for (const r of ranges) {
    const start = parseTime(r.start, false);
    const end = parseTime(r.end, true);
    // Faixa inválida ou de duração zero é ignorada.
    if (start === null || end === null || start === end) continue;
    out.push({ start, end });
  }
  return out;
}

/**
 * A hora `at`, no fuso `timezone`, cai em alguma faixa do horário? Início inclusivo, fim exclusivo.
 * Faixa que cruza a meia-noite (`start > end`, ex.: 22:00–02:00) pertence ao dia em que começa:
 * domingo 01:00 está dentro se o sábado tiver 22:00–02:00. O fuso vem do `Intl`, então o horário de
 * verão segue a hora local. Fuso desconhecido → `RangeError` (validar na configuração).
 */
export function isWithinSchedule(schedule: InboxSchedule, timezone: string, at: Date): boolean {
  const { day, seconds } = localClock(timezone, at);
  for (const r of rangesOf(schedule, day)) {
    if (r.start < r.end ? seconds >= r.start && seconds < r.end : seconds >= r.start) return true;
  }
  const yesterday = (day + 6) % 7;
  for (const r of rangesOf(schedule, yesterday)) {
    if (r.start > r.end && seconds < r.end) return true;
  }
  return false;
}
