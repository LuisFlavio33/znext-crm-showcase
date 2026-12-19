// O fuso do processo é de propósito um fuso estranho: o motor nunca pode depender dele.
process.env.TZ = "Pacific/Auckland";

import { describe, expect, it } from "vitest";
import { localParts } from "../../src/services/CrmServices/zoned";
import {
  BusyInterval,
  DayLoad,
  OverrideRow,
  ServiceRules,
  WeeklyRange,
  daySlots,
  localDateOf,
  monthDays,
  parseHm,
  wallToUtc,
  weekdayOf,
  windowsFor
} from "../../src/services/BookingServices/engine";

const NOW = new Date("2027-01-01T00:00:00Z");
const RULES: ServiceRules = { durationMinutes: 60, slotIntervalMinutes: 60, bufferBeforeMin: 0, bufferAfterMin: 0, minNoticeMinutes: 0, maxDaysAhead: 365, maxPerDay: null, maxPerDayMode: "attendees" };
const rules = (o: Partial<ServiceRules> = {}): ServiceRules => ({ ...RULES, ...o });
const z = (s: string) => new Date(s);
const iso = (ds: Date[]) => ds.map(d => d.toISOString());
const pad = (n: number) => String(n).padStart(2, "0");
const local = (ds: Date[], tz: string) =>
  ds.map(d => {
    const p = localParts(d, tz);
    return `${pad(p.h)}:${pad(p.min)}`;
  });
const wk = (weekday: number, startTime: string, endTime: string): WeeklyRange => ({ weekday, startTime, endTime });
const slots = (date: string, tz: string, weekly: WeeklyRange[], o: { rules?: Partial<ServiceRules>; overrides?: OverrideRow[]; busy?: BusyInterval[]; load?: DayLoad[]; now?: Date } = {}) =>
  daySlots({ date, timezone: tz, rules: rules(o.rules), weekly, overrides: o.overrides ?? [], busy: o.busy ?? [], load: o.load ?? [], now: o.now ?? NOW });

describe("parseHm", () => {
  it("aceita 00:00, 09:30 e 23:59", () => {
    expect(parseHm("00:00")).toBe(0);
    expect(parseHm("09:30")).toBe(570);
    expect(parseHm("23:59")).toBe(1439);
  });
  it("recusa 9h, 24:00, 9:5, espaços, texto, nulo e número", () => {
    for (const bad of ["9h", "24:00", "9:5", " 09:00", "09:00 ", "09:60", "abc", "", null, undefined, 9, {}]) expect(parseHm(bad), String(bad)).toBeNull();
  });
});

describe("weekdayOf", () => {
  it("é pelo calendário da data (0 = domingo) e não muda com o fuso do processo", () => {
    expect(process.env.TZ).toBe("Pacific/Auckland");
    expect(weekdayOf("2027-03-14")).toBe(0);
    expect(weekdayOf("2027-03-15")).toBe(1);
    expect(weekdayOf("2027-03-20")).toBe(6);
    process.env.TZ = "America/Los_Angeles";
    expect(weekdayOf("2027-03-14")).toBe(0);
    process.env.TZ = "Pacific/Auckland";
  });
});

describe("wallToUtc", () => {
  it("America/New_York: hora inexistente na primavera e hora existente logo depois", () => {
    expect(wallToUtc("2027-03-14", "02:30", "America/New_York")).toEqual({ first: null, all: [] });
    const ok = wallToUtc("2027-03-14", "03:00", "America/New_York");
    expect(ok.first!.toISOString()).toBe("2027-03-14T07:00:00.000Z");
    expect(ok.all).toHaveLength(1);
  });
  it("America/New_York: hora repetida no outono vale a primeira ocorrência", () => {
    const r = wallToUtc("2027-11-07", "01:30", "America/New_York");
    expect(iso(r.all)).toEqual(["2027-11-07T05:30:00.000Z", "2027-11-07T06:30:00.000Z"]);
    expect(r.first!.toISOString()).toBe("2027-11-07T05:30:00.000Z");
  });
  it("Europe/Lisbon muda de fato em 2027-03-28 e 2027-10-31", () => {
    expect(wallToUtc("2027-03-28", "01:30", "Europe/Lisbon")).toEqual({ first: null, all: [] });
    expect(wallToUtc("2027-03-28", "02:00", "Europe/Lisbon").first!.toISOString()).toBe("2027-03-28T01:00:00.000Z");
    expect(iso(wallToUtc("2027-10-31", "01:30", "Europe/Lisbon").all)).toEqual(["2027-10-31T00:30:00.000Z", "2027-10-31T01:30:00.000Z"]);
  });
  it("controles sem mudança: um só instante, com o deslocamento do dia", () => {
    for (const date of ["2027-03-14", "2027-11-07"]) {
      for (const [tz, off] of [["America/Sao_Paulo", "-03:00"], ["Europe/Lisbon", "+00:00"]] as const) {
        const r = wallToUtc(date, "02:30", tz);
        expect(r.all, `${tz} ${date}`).toHaveLength(1);
        expect(r.first!.getTime(), `${tz} ${date}`).toBe(new Date(`${date}T02:30:00${off}`).getTime());
      }
    }
    for (const date of ["2027-03-28", "2027-10-31"]) {
      const r = wallToUtc(date, "02:30", "America/Sao_Paulo");
      expect(r.all).toHaveLength(1);
      expect(r.first!.getTime()).toBe(new Date(`${date}T02:30:00-03:00`).getTime());
    }
  });
});

describe("localDateOf", () => {
  it("devolve o dia do fuso, não o do UTC", () => {
    expect(localDateOf(z("2027-06-16T02:30:00Z"), "America/Sao_Paulo")).toBe("2027-06-15");
    expect(localDateOf(z("2027-06-16T02:30:00Z"), "Europe/Lisbon")).toBe("2027-06-16");
  });
});

describe("windowsFor", () => {
  const weekly = [wk(1, "14:00", "18:00"), wk(1, "09:00", "12:00"), wk(2, "09:00", "12:00")];
  it("várias faixas saem ordenadas e só as do dia da semana", () => {
    expect(windowsFor("2027-03-15", weekly, [])).toEqual([
      { startTime: "09:00", endTime: "12:00" },
      { startTime: "14:00", endTime: "18:00" }
    ]);
  });
  it("semanal vazio dá vazio", () => {
    expect(windowsFor("2027-03-15", [], [])).toEqual([]);
    expect(windowsFor("2027-03-14", weekly, [])).toEqual([]);
  });
  it("exceção fechada fecha o dia", () => {
    expect(windowsFor("2027-03-15", weekly, [{ isClosed: true, startTime: null, endTime: null }])).toEqual([]);
  });
  it("exceção com horário substitui o semanal (inclusive em dia sem semanal)", () => {
    const o: OverrideRow[] = [{ isClosed: false, startTime: "10:00", endTime: "11:00" }];
    expect(windowsFor("2027-03-15", weekly, o)).toEqual([{ startTime: "10:00", endTime: "11:00" }]);
    expect(windowsFor("2027-03-14", weekly, o)).toEqual([{ startTime: "10:00", endTime: "11:00" }]);
  });
  it("duas exceções na mesma data, uma fechada, fecham (D4); sem fechada, as faixas se unem", () => {
    const open: OverrideRow = { isClosed: false, startTime: "10:00", endTime: "11:00" };
    expect(windowsFor("2027-03-15", weekly, [open, { isClosed: true, startTime: null, endTime: null }])).toEqual([]);
    expect(windowsFor("2027-03-15", weekly, [{ isClosed: false, startTime: "15:00", endTime: "16:00" }, open])).toEqual([
      { startTime: "10:00", endTime: "11:00" },
      { startTime: "15:00", endTime: "16:00" }
    ]);
  });
  it("horário ilegível nunca vira horário oferecido", () => {
    expect(windowsFor("2027-03-15", [wk(1, "9h", "12:00"), wk(1, "09:00", "abc"), wk(1, "12:00", "09:00"), wk(1, "09:00", "09:00")], [])).toEqual([]);
    expect(windowsFor("2027-03-15", weekly, [{ isClosed: false, startTime: "9h", endTime: "11:00" }])).toEqual([]);
    expect(windowsFor("2027-03-15", weekly, [{ isClosed: false, startTime: null, endTime: null }])).toEqual([]);
    expect(windowsFor("2027-03-15", [wk(1, "9h", "12:00"), wk(1, "09:00", "12:00")], [])).toEqual([{ startTime: "09:00", endTime: "12:00" }]);
  });
});

describe("daySlots, horário de verão", () => {
  const NY = "America/New_York";
  it("2027-03-14 em Nova York: faixa 00:00 a 06:00 dá cinco horários (o dia normal tem seis)", () => {
    const r = slots("2027-03-14", NY, [wk(0, "00:00", "06:00")]);
    expect(local(r, NY)).toEqual(["00:00", "01:00", "03:00", "04:00", "05:00"]);
    expect(slots("2027-03-13", NY, [wk(6, "00:00", "06:00")])).toHaveLength(6);
  });
  it("2027-11-07 em Nova York: a hora repetida conta uma vez, a do horário de verão", () => {
    const r = slots("2027-11-07", NY, [wk(0, "00:00", "04:00")]);
    expect(local(r, NY)).toEqual(["00:00", "01:00", "02:00", "03:00"]);
    expect(r[1].toISOString()).toBe("2027-11-07T05:00:00.000Z");
  });
  it("passo e duração de 30, faixa 01:00 a 04:00 em 2027-03-14: pula o buraco", () => {
    const r = slots("2027-03-14", NY, [wk(0, "01:00", "04:00")], { rules: { durationMinutes: 30, slotIntervalMinutes: 30 } });
    expect(local(r, NY)).toEqual(["01:00", "01:30", "03:00", "03:30"]);
  });
  it("faixa que termina no buraco vale o fim do buraco", () => {
    const r = slots("2027-03-14", NY, [wk(0, "01:00", "02:30")], { rules: { durationMinutes: 30, slotIntervalMinutes: 30 } });
    expect(local(r, NY)).toEqual(["01:00", "01:30"]);
  });
  it("Europe/Lisbon muda em 2027-03-28 e 2027-10-31", () => {
    const L = "Europe/Lisbon";
    expect(local(slots("2027-03-28", L, [wk(0, "00:00", "06:00")]), L)).toEqual(["00:00", "02:00", "03:00", "04:00", "05:00"]);
    const out = slots("2027-10-31", L, [wk(0, "00:00", "04:00")]);
    expect(local(out, L)).toEqual(["00:00", "01:00", "02:00", "03:00"]);
    expect(out[1].toISOString()).toBe("2027-10-31T00:00:00.000Z");
  });
  it("controles: Lisboa e São Paulo nas datas do desenho e São Paulo nas de Lisboa não mudam", () => {
    for (const date of ["2027-03-14", "2027-11-07"]) {
      expect(slots(date, "America/Sao_Paulo", [wk(0, "00:00", "06:00")])).toHaveLength(6);
      expect(slots(date, "Europe/Lisbon", [wk(0, "00:00", "06:00")])).toHaveLength(6);
    }
    for (const date of ["2027-03-28", "2027-10-31"]) expect(slots(date, "America/Sao_Paulo", [wk(0, "00:00", "06:00")])).toHaveLength(6);
  });
});

describe("daySlots, virada de dia", () => {
  const SP = "America/Sao_Paulo";
  const late = [wk(2, "22:00", "23:59")];
  const r = { durationMinutes: 15, slotIntervalMinutes: 30 };
  it("23:30 local cai no dia local e não no do UTC", () => {
    const out = slots("2027-06-15", SP, [wk(2, "23:30", "23:59")], { rules: r, now: z("2027-06-01T00:00:00Z") });
    expect(iso(out)).toEqual(["2027-06-16T02:30:00.000Z"]);
    expect(localDateOf(out[0], SP)).toBe("2027-06-15");
    const days = monthDays({ month: "2027-06", timezone: SP, rules: rules(r), weekly: [wk(2, "23:30", "23:59")], overridesByDate: {}, busy: [], load: [], now: z("2027-06-01T00:00:00Z") });
    expect(days).toEqual(["2027-06-01", "2027-06-08", "2027-06-15", "2027-06-22", "2027-06-29"]);
    expect(days).not.toContain("2027-06-16");
  });
  it("faixa 22:00 a 23:59 com duração 15 e passo 30 oferece o 23:30", () => {
    expect(local(slots("2027-06-15", SP, late, { rules: r, now: z("2027-06-01T00:00:00Z") }), SP)).toEqual(["22:00", "22:30", "23:00", "23:30"]);
  });
});

describe("daySlots, antecedência e janela", () => {
  const SP = "America/Sao_Paulo";
  const weekly = [wk(2, "09:00", "17:00")];
  it("minNoticeMinutes tira de agora até agora + 2 h; o início exatamente em agora + antecedência entra", () => {
    const now = z("2027-06-15T11:00:00Z"); // 08:00 em São Paulo
    expect(local(slots("2027-06-15", SP, weekly, { now }), SP)[0]).toBe("09:00");
    const out = slots("2027-06-15", SP, weekly, { now, rules: { minNoticeMinutes: 120 } });
    expect(local(out, SP)).toEqual(["10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00"]);
  });
  it("maxDaysAhead 7 tira o que passa de 7 vezes 24 h", () => {
    const now = z("2027-06-01T12:00:00Z"); // 09:00 em São Paulo
    const w = [wk(2, "09:00", "12:00"), wk(3, "09:00", "12:00")];
    expect(local(slots("2027-06-08", SP, w, { now, rules: { maxDaysAhead: 7 } }), SP)).toEqual(["09:00"]);
    expect(slots("2027-06-09", SP, w, { now, rules: { maxDaysAhead: 7 } })).toEqual([]);
  });
  it("dia passado não tem horário", () => {
    expect(slots("2027-06-15", SP, weekly, { now: z("2027-06-20T00:00:00Z") })).toEqual([]);
  });
});

describe("daySlots, folgas e ocupados", () => {
  const SP = "America/Sao_Paulo";
  const weekly = [wk(2, "09:00", "12:00")];
  const half = { durationMinutes: 30, slotIntervalMinutes: 30 };
  const busy = (s: string, e: string | null): BusyInterval => ({ startAt: z(s), endAt: e ? z(e) : null });
  const b = busy("2027-06-15T13:00:00Z", "2027-06-15T13:30:00Z"); // 10:00 a 10:30 em São Paulo
  const now = z("2027-06-01T00:00:00Z");
  it("com folgas 15 e 15 saem o 09:30, o 10:00 e o 10:30; o 11:00 fica", () => {
    const out = local(slots("2027-06-15", SP, weekly, { rules: { ...half, bufferBeforeMin: 15, bufferAfterMin: 15 }, busy: [b], now }), SP);
    expect(out).toEqual(["09:00", "11:00", "11:30"]);
  });
  it("com folgas 0, encostar não conta (intervalos semiabertos) e só o 10:00 sai", () => {
    expect(local(slots("2027-06-15", SP, weekly, { rules: half, busy: [b], now }), SP)).toEqual(["09:00", "09:30", "10:30", "11:00", "11:30"]);
  });
  it("ocupado sem endAt vale início mais 30 minutos", () => {
    const out = local(slots("2027-06-15", SP, weekly, { rules: half, busy: [busy("2027-06-15T13:00:00Z", null)], now }), SP);
    expect(out).toEqual(["09:00", "09:30", "10:30", "11:00", "11:30"]);
  });
  it("ocupado de outro dia não interfere", () => {
    const out = slots("2027-06-15", SP, weekly, { rules: half, busy: [busy("2027-06-14T13:00:00Z", "2027-06-14T13:30:00Z")], now });
    expect(out).toHaveLength(6);
  });
  it("a folga antes do candidato conta contra um ocupado que vem depois", () => {
    const out = local(slots("2027-06-15", SP, weekly, { rules: { ...half, bufferBeforeMin: 30 }, busy: [busy("2027-06-15T14:30:00Z", "2027-06-15T15:00:00Z")], now }), SP);
    expect(out).toEqual(["09:00", "09:30", "10:00", "10:30", "11:00"]);
  });
});

describe("daySlots, máximo por dia", () => {
  const SP = "America/Sao_Paulo";
  const weekly = [wk(2, "09:00", "12:00"), wk(3, "09:00", "12:00")];
  const now = z("2027-06-01T00:00:00Z");
  const same: DayLoad[] = [{ startAt: z("2027-06-15T12:00:00Z") }, { startAt: z("2027-06-15T12:00:00Z") }];
  const distinct: DayLoad[] = [{ startAt: z("2027-06-15T12:00:00Z") }, { startAt: z("2027-06-15T13:00:00Z") }];
  it("maxPerDay 2 no modo attendees fecha o dia com duas reservas, mesmo no mesmo início", () => {
    expect(slots("2027-06-15", SP, weekly, { rules: { maxPerDay: 2, maxPerDayMode: "attendees" }, load: same, now })).toEqual([]);
    expect(slots("2027-06-15", SP, weekly, { rules: { maxPerDay: 2, maxPerDayMode: "attendees" }, load: [same[0]], now })).toHaveLength(3);
  });
  it("no modo slots conta inícios distintos", () => {
    expect(slots("2027-06-15", SP, weekly, { rules: { maxPerDay: 2, maxPerDayMode: "slots" }, load: same, now })).toHaveLength(3);
    expect(slots("2027-06-15", SP, weekly, { rules: { maxPerDay: 2, maxPerDayMode: "slots" }, load: distinct, now })).toEqual([]);
  });
  it("o dia vizinho não é afetado e o dia da reserva é o dia local da página", () => {
    expect(slots("2027-06-16", SP, weekly, { rules: { maxPerDay: 2 }, load: distinct, now })).toHaveLength(3);
    // 23:30 de 15/06 em São Paulo é 02:30Z de 16/06: conta para o dia 15
    const late: DayLoad[] = [{ startAt: z("2027-06-16T02:30:00Z") }, { startAt: z("2027-06-16T02:00:00Z") }];
    expect(slots("2027-06-15", SP, weekly, { rules: { maxPerDay: 2 }, load: late, now })).toEqual([]);
    expect(slots("2027-06-16", SP, weekly, { rules: { maxPerDay: 2 }, load: late, now })).toHaveLength(3);
  });
});

describe("monthDays", () => {
  const SP = "America/Sao_Paulo";
  const base = { timezone: SP, rules: rules(), busy: [], load: [], now: z("2027-06-01T00:00:00Z") };
  it("devolve só os dias com horário livre", () => {
    const days = monthDays({ ...base, month: "2027-06", weekly: [wk(1, "09:00", "12:00")], overridesByDate: {} });
    expect(days).toEqual(["2027-06-07", "2027-06-14", "2027-06-21", "2027-06-28"]);
  });
  it("mês sem nenhum horário dá vazio", () => {
    expect(monthDays({ ...base, month: "2027-06", weekly: [], overridesByDate: {} })).toEqual([]);
  });
  it("dia fechado por exceção não aparece e dia aberto por exceção aparece", () => {
    const days = monthDays({
      ...base,
      month: "2027-06",
      weekly: [wk(1, "09:00", "12:00")],
      overridesByDate: { "2027-06-14": [{ isClosed: true, startTime: null, endTime: null }], "2027-06-16": [{ isClosed: false, startTime: "10:00", endTime: "11:00" }] }
    });
    expect(days).toEqual(["2027-06-07", "2027-06-16", "2027-06-21", "2027-06-28"]);
  });
  it("dia lotado por ocupados não aparece", () => {
    const days = monthDays({ ...base, month: "2027-06", weekly: [wk(1, "09:00", "10:00")], overridesByDate: {}, busy: [{ startAt: z("2027-06-07T12:00:00Z"), endAt: z("2027-06-07T13:00:00Z") }] });
    expect(days).toEqual(["2027-06-14", "2027-06-21", "2027-06-28"]);
  });
});
