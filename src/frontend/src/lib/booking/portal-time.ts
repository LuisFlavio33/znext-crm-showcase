/**
 * Data e hora do portal de agendamento (10B). Tudo vale no fuso da PÁGINA: quem reserva escolhe um horário que a empresa
 * oferece no relógio dela, e o fuso do navegador só entra na linha "no seu horário", quando dá uma hora diferente.
 */

export type TimeFormat = "time" | "date" | "dateTime";

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string | undefined, timeZone: string, key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const id = `${locale ?? ""}|${timeZone}|${key}`;
  let f = formatters.get(id);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    } catch {
      // Fuso (ou idioma) que o navegador não conhece: o portal continua de pé, em UTC.
      f = new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
    }
    formatters.set(id, f);
  }
  return f;
}

const isValid = (d: Date) => !Number.isNaN(d.getTime());

// Em pt-BR e es a hora leva sempre dois dígitos ("09:05"), para a lista de horários ficar alinhada; em en vale "9:05 AM".
const timeOptions = (locale: string | undefined): Intl.DateTimeFormatOptions => ({ hour: locale?.toLowerCase().startsWith("en") ? "numeric" : "2-digit", minute: "2-digit" });

const FORMATS: Record<TimeFormat, (locale: string | undefined) => Intl.DateTimeFormatOptions> = {
  time: timeOptions,
  date: () => ({ weekday: "long", day: "numeric", month: "long", year: "numeric" }),
  dateTime: () => ({ dateStyle: "full", timeStyle: "short" })
};

/** Hora, data ou data e hora de um instante, no fuso e no idioma pedidos. Instante inválido devolve texto vazio. */
export function formatInZone(iso: string, timeZone: string, locale: string, o: TimeFormat): string {
  const d = new Date(iso);
  if (!isValid(d)) return "";
  return formatter(locale, timeZone, o, FORMATS[o](locale)).format(d);
}

/** Dia (`AAAA-MM-DD`) que o instante tem no fuso dado. */
export function dayKeyInZone(iso: string, timeZone: string): string {
  const d = new Date(iso);
  if (!isValid(d)) return "";
  const parts = formatter("en-CA", timeZone, "day", { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const pick = (t: string) => parts.find(p => p.type === t)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/** "Hoje" na página: o instante do servidor visto no fuso da página (o relógio do navegador não entra). */
export function todayInZone(serverTime: string, timeZone: string): string {
  return dayKeyInZone(serverTime, timeZone);
}

export function visitorZone(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** `AAAA-MM` de um dia `AAAA-MM-DD`. */
export const monthOf = (day: string): string => day.slice(0, 7);

/** Anda `delta` meses a partir de `AAAA-MM`. */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Relógio de parede do instante no fuso dado, até o minuto (serve para comparar dois fusos). */
function wallClock(at: Date, timeZone: string): string {
  return formatter("en-CA", timeZone, "wall", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}

function knownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * A linha "no seu horário": só existe quando o fuso do visitante dá uma hora DIFERENTE da da página naquele instante.
 * Outro nome de fuso com a mesma hora (São Paulo e Buenos Aires) não mostra nada. O texto traz só a hora, e o dia junto
 * quando o visitante já está em outro dia.
 */
export function differentZone(pageZone: string, at: string, opts: { visitor?: string; locale?: string } = {}): { zone: string; text: string } | null {
  const d = new Date(at);
  if (!isValid(d)) return null;
  const zone = opts.visitor ?? visitorZone();
  if (!zone || zone === pageZone || !knownZone(zone) || !knownZone(pageZone)) return null;
  if (wallClock(d, zone) === wallClock(d, pageZone)) return null;
  const sameDay = dayKeyInZone(at, zone) === dayKeyInZone(at, pageZone);
  const text = sameDay
    ? formatter(opts.locale, zone, "time", FORMATS.time(opts.locale)).format(d)
    : formatter(opts.locale, zone, "short", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return { zone, text };
}

/** Primeiro dia da semana: segunda em es, domingo nos demais idiomas do portal. */
export const weekStartFor = (locale: string): 0 | 1 => (locale.toLowerCase().startsWith("es") ? 1 : 0);

const pad = (n: number) => String(n).padStart(2, "0");

/** Soma `n` dias a um dia `AAAA-MM-DD` (conta em UTC, então não sofre com horário de verão). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const out = new Date(Date.UTC(y, m - 1, d + n));
  return `${out.getUTCFullYear()}-${pad(out.getUTCMonth() + 1)}-${pad(out.getUTCDate())}`;
}

/** Dia da semana (0 = domingo) de um dia `AAAA-MM-DD`. */
export function weekdayOf(day: string): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function daysInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** "sexta-feira, 18 de dezembro" para um dia `AAAA-MM-DD` (a conta é em UTC, o dia não anda com o fuso do navegador). */
export function formatDayKey(day: string, locale: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  if (!isValid(d)) return "";
  return formatter(locale, "UTC", "daykey", { weekday: "long", day: "numeric", month: "long" }).format(d);
}

/** Nome do fuso para o visitante: "Horário Padrão de Brasília (America/Sao_Paulo)". */
export function zoneLabel(timeZone: string, at: string, locale: string): string {
  const d = new Date(at);
  if (!isValid(d) || !knownZone(timeZone)) return timeZone;
  const long = formatter(locale, timeZone, "zone", { timeZoneName: "long" })
    .formatToParts(d)
    .find(p => p.type === "timeZoneName")?.value;
  return long && long !== timeZone ? `${long} (${timeZone})` : timeZone;
}
