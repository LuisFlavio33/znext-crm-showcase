"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { addDays, daysInMonth, monthOf, shiftMonth, weekdayOf, weekStartFor } from "@/lib/booking/portal-time";
import { cn } from "@/lib/utils";

export interface BookingCalendarProps {
  /** Mês mostrado (`AAAA-MM`). */
  month: string;
  /** Hoje na página (`AAAA-MM-DD`), no fuso da página: dias antes dele nunca são oferecidos. */
  today: string;
  /** Dias (`AAAA-MM-DD`) que o servidor diz ter horário. */
  enabledDays: ReadonlySet<string>;
  selected: string | null;
  onSelect: (day: string) => void;
  onMonth: (month: string) => void;
  locale: string;
  /** Enquanto os dias do mês chegam: a grade fica "ocupada" e o aviso de mês vazio não aparece. */
  loading?: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** 2024-01-07 é um domingo: serve de base para os nomes dos dias da semana. */
const sundayBase = (dow: number) => new Date(Date.UTC(2024, 0, 7 + dow));

/**
 * Calendário do portal (10B): grade acessível (`role="grid"`) em que cada dia é um botão. Uma só parada no Tab; setas movem o dia,
 * Home e End vão ao começo e ao fim da semana, PageUp e PageDown trocam o mês, Enter e Espaço escolhem. Dia sem horário continua
 * recebendo foco (para a leitura de tela) mas não pode ser escolhido. Não depende do calendário do painel.
 */
export function BookingCalendar({ month, today, enabledDays, selected, onSelect, onMonth, locale, loading = false }: BookingCalendarProps) {
  const t = useTranslations("bookingPortal.calendar");
  const headingId = useId();
  const gridRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef(false);
  const [focusDay, setFocusDay] = useState<string | null>(null);

  const ws = weekStartFor(locale);
  const minMonth = monthOf(today);
  const total = daysInMonth(month);
  const first = `${month}-01`;
  const isEnabled = (day: string) => day >= today && enabledDays.has(day);

  const fmt = useMemo(
    () => ({
      title: new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }),
      day: new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: "UTC" }),
      short: new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }),
      long: new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" })
    }),
    [locale]
  );
  const dayDate = (day: string) => new Date(`${day}T00:00:00Z`);

  const days = Array.from({ length: total }, (_, i) => `${month}-${pad(i + 1)}`);
  const hasAny = days.some(isEnabled);
  const lead = (weekdayOf(first) - ws + 7) % 7;
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  const rows = Array.from({ length: cells.length / 7 }, (_, r) => cells.slice(r * 7, r * 7 + 7));

  // A parada do Tab: onde o foco esteve, senão o dia escolhido, senão o primeiro com horário, senão hoje ou o dia 1.
  const inMonth = (d: string | null): d is string => !!d && monthOf(d) === month && d <= days[days.length - 1]!;
  const tabDay = inMonth(focusDay)
    ? focusDay
    : inMonth(selected) && isEnabled(selected)
      ? selected
      : (days.find(isEnabled) ?? (monthOf(today) === month ? today : first));

  useEffect(() => {
    if (!pendingFocus.current || !focusDay) return;
    const el = gridRef.current?.querySelector<HTMLButtonElement>(`button[data-day="${focusDay}"]`);
    if (!el) return;
    pendingFocus.current = false;
    el.focus();
  });

  const goTo = (target: string) => {
    if (monthOf(target) < minMonth) return;
    setFocusDay(target);
    pendingFocus.current = true;
    if (monthOf(target) !== month) onMonth(monthOf(target));
  };

  const choose = (day: string) => {
    if (isEnabled(day)) onSelect(day);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, day: string) => {
    const offset = (weekdayOf(day) - ws + 7) % 7;
    let target: string | null = null;
    switch (e.key) {
      case "ArrowRight":
        target = addDays(day, 1);
        break;
      case "ArrowLeft":
        target = addDays(day, -1);
        break;
      case "ArrowDown":
        target = addDays(day, 7);
        break;
      case "ArrowUp":
        target = addDays(day, -7);
        break;
      case "Home": {
        const start = addDays(day, -offset);
        target = start < first ? first : start;
        break;
      }
      case "End": {
        const end = addDays(day, 6 - offset);
        const last = days[days.length - 1]!;
        target = end > last ? last : end;
        break;
      }
      case "PageUp":
      case "PageDown": {
        const m = shiftMonth(month, e.key === "PageUp" ? -1 : 1);
        target = `${m}-${pad(Math.min(Number(day.slice(8)), daysInMonth(m)))}`;
        break;
      }
      case "Enter":
      case " ":
        e.preventDefault();
        choose(day);
        return;
      default:
        return;
    }
    e.preventDefault();
    goTo(target);
  };

  return (
    <div className="w-full min-w-0 max-w-full">
      <div className="mb-3 flex items-center justify-between gap-2">
        <button
          type="button"
          aria-label={t("prev")}
          disabled={month <= minMonth}
          onClick={() => onMonth(shiftMonth(month, -1))}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md border hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
        >
          <ChevronLeft className="size-5" aria-hidden="true" />
        </button>
        <h2 id={headingId} aria-live="polite" className="min-w-0 text-center text-base font-semibold first-letter:uppercase">
          {fmt.title.format(dayDate(first))}
        </h2>
        <button
          type="button"
          aria-label={t("next")}
          onClick={() => onMonth(shiftMonth(month, 1))}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md border hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight className="size-5" aria-hidden="true" />
        </button>
      </div>
      <div ref={gridRef} role="grid" aria-labelledby={headingId} aria-busy={loading} className="grid w-full grid-cols-7 gap-1">
        <div role="row" className="contents">
          {Array.from({ length: 7 }, (_, i) => {
            const d = sundayBase((ws + i) % 7);
            return (
              <div key={i} role="columnheader" className="py-1 text-center text-xs font-medium text-muted-foreground">
                <span aria-hidden="true" className="first-letter:uppercase">
                  {fmt.short.format(d)}
                </span>
                <span className="sr-only">{fmt.long.format(d)}</span>
              </div>
            );
          })}
        </div>
        {rows.map((row, r) => (
          <div key={r} role="row" className="contents">
            {row.map((day, c) =>
              day === null ? (
                <div key={c} role="gridcell" aria-hidden="true" />
              ) : (
                <div key={day} role="gridcell" aria-selected={day === selected} className="min-w-0">
                  <button
                    type="button"
                    data-day={day}
                    tabIndex={day === tabDay ? 0 : -1}
                    aria-disabled={!isEnabled(day)}
                    aria-current={day === today ? "date" : undefined}
                    aria-label={t(isEnabled(day) ? "available" : "unavailable", { name: fmt.day.format(dayDate(day)) })}
                    onClick={() => choose(day)}
                    onFocus={() => setFocusDay(day)}
                    onKeyDown={e => onKeyDown(e, day)}
                    className={cn(
                      "flex min-h-11 w-full min-w-0 items-center justify-center rounded-md text-sm tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      day === selected
                        ? "bg-primary font-semibold text-primary-foreground"
                        : isEnabled(day)
                          ? "bg-secondary font-medium text-secondary-foreground hover:bg-accent hover:text-accent-foreground"
                          : "cursor-not-allowed text-muted-foreground",
                      day === today && "underline decoration-2 underline-offset-4"
                    )}
                  >
                    {Number(day.slice(8))}
                  </button>
                </div>
              )
            )}
          </div>
        ))}
      </div>
      {!loading && !hasAny && (
        <p role="status" className="mt-3 rounded-md border border-dashed p-3 text-center text-sm text-muted-foreground">
          {t("emptyMonth")}
        </p>
      )}
    </div>
  );
}
