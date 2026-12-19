/**
 * Motor puro dos horários livres do agendamento público (desenho do Módulo 10, §9.3). Sem banco, sem Redis e sem
 * relógio próprio: o instante atual entra por parâmetro (`now`). O fuso é sempre o da página, lido por `Intl`
 * (nunca o do processo); os instantes são UTC e as datas de exceção são `AAAA-MM-DD` no fuso da página.
 *
 * Regras de horário de verão (D5): os inícios andam em hora de parede (`slotIntervalMinutes`), a duração é em
 * minutos reais; hora inexistente não é oferecida, hora repetida vale a primeira ocorrência; fim de faixa que cai no
 * "buraco" vale o fim do buraco.
 */

/** `HH:mm`. */
export type Hm = string;

export interface ServiceRules {
  durationMinutes: number;
  slotIntervalMinutes: number;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  maxPerDay: number | null;
  maxPerDayMode: "attendees" | "slots";
}

export interface WeeklyRange {
  weekday: number;
  startTime: Hm;
  endTime: Hm;
}

export interface OverrideRow {
  isClosed: boolean;
  startTime: Hm | null;
  endTime: Hm | null;
}

/** Intervalo ocupado (já filtrado pela regra D1); `endAt` nulo vale o início mais 30 minutos. */
export interface BusyInterval {
  startAt: Date;
  endAt: Date | null;
}

/** Reserva ativa do serviço, para o `maxPerDay`. */
export interface DayLoad {
  startAt: Date;
}

const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * MIN_MS;
const DEFAULT_BUSY_MINUTES = 30;
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number) => String(n).padStart(2, "0");

/** Minutos desde 00:00, ou `null` se ilegível, fora de 00:00 a 23:59 ou com espaços. */
export function parseHm(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const m = HM.exec(raw);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

const toHm = (minutes: number): Hm => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

function dateParts(date: string): { y: number; m: number; d: number } {
  const m = DATE.exec(date);
  if (!m) throw new Error(`data inválida: ${date}`);
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

/** Dia da semana pelo calendário da data (0 = domingo), nunca por instante nem pelo fuso do processo. */
export function weekdayOf(date: string): number {
  const { y, m, d } = dateParts(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" });
    formatters.set(timezone, f);
  }
  return f;
}

interface WallParts {
  y: number;
  m: number;
  d: number;
  h: number;
  min: number;
  s: number;
}

/** Hora de parede de um instante no fuso (o formatador é guardado por fuso: criar um por chamada custa caro). */
function partsOf(at: number, timezone: string): WallParts {
  const p = Object.fromEntries(formatterFor(timezone).formatToParts(new Date(at)).map(x => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), min: Number(p.minute), s: Number(p.second) };
}

/** Deslocamento do fuso em minutos (positivo a leste do UTC) no instante dado. */
function offsetMinutes(at: number, timezone: string): number {
  const p = partsOf(at, timezone);
  return Math.round((Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(at / 1000) * 1000) / MIN_MS);
}

/**
 * Instantes UTC de uma hora de parede em um dia do fuso. `all` ordenado: vazio = hora inexistente (buraco da
 * primavera); dois = hora repetida (volta do horário de verão); `first` é o primeiro ou `null`.
 */
export function wallToUtc(date: string, time: Hm, timezone: string): { first: Date | null; all: Date[] } {
  const { y, m, d } = dateParts(date);
  const min = parseHm(time);
  if (min === null) return { first: null, all: [] };
  const naive = Date.UTC(y, m - 1, d, Math.floor(min / 60), min % 60);
  const offsets = new Set([offsetMinutes(naive - DAY_MS, timezone), offsetMinutes(naive + DAY_MS, timezone)]);
  const found: number[] = [];
  for (const off of offsets) {
    const candidate = naive - off * MIN_MS;
    const back = partsOf(candidate, timezone);
    if (back.y === y && back.m === m && back.d === d && back.h * 60 + back.min === min) found.push(candidate);
  }
  found.sort((a, b) => a - b);
  const all = found.map(t => new Date(t));
  return { first: all[0] ?? null, all };
}

/** `AAAA-MM-DD` de um instante no fuso. */
export function localDateOf(at: Date, timezone: string): string {
  const p = partsOf(at.getTime(), timezone);
  return `${String(p.y).padStart(4, "0")}-${pad(p.m)}-${pad(p.d)}`;
}

/** Fim de uma faixa como instante: a primeira ocorrência, ou o fim do buraco quando a hora não existe. */
function windowEndToUtc(date: string, time: Hm, timezone: string): number {
  const r = wallToUtc(date, time, timezone);
  if (r.first) return r.first.getTime();
  const { y, m, d } = dateParts(date);
  const min = parseHm(time)!;
  const naive = Date.UTC(y, m - 1, d, Math.floor(min / 60), min % 60);
  const before = offsetMinutes(naive - DAY_MS, timezone);
  const after = offsetMinutes(naive + DAY_MS, timezone);
  // Entre `naive - after` (ainda no deslocamento antigo) e `naive - before` (já no novo) está a virada.
  let lo = Math.min(naive - after * MIN_MS, naive - before * MIN_MS);
  let hi = Math.max(naive - after * MIN_MS, naive - before * MIN_MS);
  while (hi - lo > MIN_MS) {
    const mid = lo + Math.floor((hi - lo) / MIN_MS / 2) * MIN_MS;
    if (offsetMinutes(mid, timezone) === after) hi = mid;
    else lo = mid;
  }
  return hi;
}

interface Window {
  startTime: Hm;
  endTime: Hm;
}

function legible(startTime: unknown, endTime: unknown): Window | null {
  const s = parseHm(startTime);
  const e = parseHm(endTime);
  if (s === null || e === null || e <= s) return null;
  return { startTime: startTime as Hm, endTime: endTime as Hm };
}

const byStart = (a: Window, b: Window) => parseHm(a.startTime)! - parseHm(b.startTime)! || parseHm(a.endTime)! - parseHm(b.endTime)!;

/**
 * Faixas do dia: a exceção da data substitui o semanal (D4: várias exceções na mesma data se unem e "fechado"
 * vence); linha ilegível é descartada e nunca vira "o dia inteiro".
 */
export function windowsFor(date: string, weekly: WeeklyRange[], overrides: OverrideRow[]): { startTime: Hm; endTime: Hm }[] {
  if (overrides.length) {
    if (overrides.some(o => o.isClosed)) return [];
    return overrides
      .map(o => legible(o.startTime, o.endTime))
      .filter((w): w is Window => w !== null)
      .sort(byStart);
  }
  const weekday = weekdayOf(date);
  return weekly
    .filter(r => r.weekday === weekday)
    .map(r => legible(r.startTime, r.endTime))
    .filter((w): w is Window => w !== null)
    .sort(byStart);
}

export interface DaySlotsInput {
  date: string;
  timezone: string;
  rules: ServiceRules;
  weekly: WeeklyRange[];
  overrides: OverrideRow[];
  busy: BusyInterval[];
  load: DayLoad[];
  now: Date;
}

/** Inícios livres do dia (UTC, crescentes, sem repetir). `firstOnly` para no primeiro achado (só quer saber se há). */
export function daySlots(i: DaySlotsInput, o: { firstOnly?: boolean } = {}): Date[] {
  const { rules } = i;
  if (rules.maxPerDay !== null) {
    const today = i.load.filter(l => localDateOf(l.startAt, i.timezone) === i.date);
    const used = rules.maxPerDayMode === "slots" ? new Set(today.map(l => l.startAt.getTime())).size : today.length;
    if (used >= rules.maxPerDay) return [];
  }
  const now = i.now.getTime();
  const minStart = now + rules.minNoticeMinutes * MIN_MS;
  const maxStart = now + rules.maxDaysAhead * DAY_MS;
  const duration = rules.durationMinutes * MIN_MS;
  const before = rules.bufferBeforeMin * MIN_MS;
  const after = rules.bufferAfterMin * MIN_MS;
  const busy = i.busy.map(b => ({ s: b.startAt.getTime(), e: b.endAt ? b.endAt.getTime() : b.startAt.getTime() + DEFAULT_BUSY_MINUTES * MIN_MS }));
  const step = Math.max(1, rules.slotIntervalMinutes);
  const starts = new Set<number>();
  for (const w of windowsFor(i.date, i.weekly, i.overrides)) {
    const from = parseHm(w.startTime)!;
    const to = parseHm(w.endTime)!;
    const end = windowEndToUtc(i.date, w.endTime, i.timezone);
    for (let wall = from; wall < to; wall += step) {
      const first = wallToUtc(i.date, toHm(wall), i.timezone).first;
      if (!first) continue;
      const s = first.getTime();
      if (s + duration > end || s < minStart || s > maxStart) continue;
      const ws = s - before;
      const we = s + duration + after;
      if (busy.some(b => ws < b.e && b.s < we)) continue;
      starts.add(s);
      if (o.firstOnly) return [new Date(s)];
    }
  }
  return [...starts].sort((a, b) => a - b).map(t => new Date(t));
}

export type MonthDaysInput = Omit<DaySlotsInput, "date" | "overrides"> & { month: string; overridesByDate: Record<string, OverrideRow[]> };

/** Dias do mês (`AAAA-MM`) com ao menos um horário livre. */
export function monthDays(i: MonthDaysInput): string[] {
  const [y, m] = i.month.split("-").map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  // Fora da janela [hoje, hoje + maxDaysAhead] (datas locais da página) nenhum horário pode existir.
  const first = localDateOf(i.now, i.timezone);
  const last = localDateOf(new Date(i.now.getTime() + i.rules.maxDaysAhead * DAY_MS), i.timezone);
  const days: string[] = [];
  for (let d = 1; d <= count; d += 1) {
    const date = `${String(y).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
    if (date < first || date > last) continue;
    if (daySlots({ ...i, date, overrides: i.overridesByDate[date] ?? [] }, { firstOnly: true }).length) days.push(date);
  }
  return days;
}
