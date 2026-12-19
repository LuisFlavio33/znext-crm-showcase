import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../src/app";
import * as LicenseService from "../../src/license/LicenseService";
import { setLicenseEnforcement } from "../../src/license/licenseGate";
import { setEmitTarget } from "../../src/libs/emitter";
import * as redisLib from "../../src/libs/redis";
import BookingAvailability from "../../src/models/BookingAvailability";
import BookingDateOverride from "../../src/models/BookingDateOverride";
import BookingEventType from "../../src/models/BookingEventType";
import BookingFormField from "../../src/models/BookingFormField";
import BookingPage from "../../src/models/BookingPage";
import Contact from "../../src/models/Contact";
import Queue from "../../src/models/Queue";
import ScheduleAppointment from "../../src/models/ScheduleAppointment";
import ZnAppointmentExtra from "../../src/models/ZnAppointmentExtra";
import ZnBookingPageExtra from "../../src/models/ZnBookingPageExtra";
import { updateAppointment } from "../../src/services/AgendaServices/appointments";
import { systemAuditContext } from "../../src/services/AuditServices/audit";
import { createBooking, withBookingLock } from "../../src/services/BookingServices/book";
import { localDateOf } from "../../src/services/BookingServices/engine";
import { issueOpenToken } from "../../src/services/BookingServices/protection";
import { publicSlots } from "../../src/services/BookingServices/public";
import { resetRedisBreaker } from "../../src/services/BookingServices/redis";
import sequelize from "../../src/database";
import { createContact, createTenant, createUser, createWhatsapp } from "../helpers/factories";

const emitted: Array<{ room: string; event: string; payload: any }> = [];
setEmitTarget({ to: (room: string) => ({ emit: (event: string, payload: unknown) => emitted.push({ room, event, payload }) }) });

let ipSeq = 0;
const nextIp = () => `10.79.${Math.floor(ipSeq / 250)}.${(ipSeq += 1) % 250}`;
let seq = 0;
const slug = () => `bk-${Date.now().toString(36)}-${(seq += 1)}`;
let phoneSeq = 0;
const nextPhone = () => `5511988${String(100000 + (phoneSeq += 1))}`;
const DAY_MS = 86_400_000;
const dayOf = (offset: number) => localDateOf(new Date(Date.now() + offset * DAY_MS), "America/Sao_Paulo");
const iso = (date: string, hm: string) => new Date(`${date}T${hm}:00-03:00`).toISOString();
const tomorrow = () => dayOf(1);

interface SceneOptions {
  page?: Record<string, unknown>;
  service?: Record<string, unknown>;
  extra?: Record<string, unknown>;
  single?: boolean;
}
async function scene(o: SceneOptions = {}) {
  const tenant = await createTenant();
  const user = await createUser(tenant, { name: "Dr. Caio" });
  const admin = await createUser(tenant, { profile: "admin", name: "Ana" });
  const channel = await createWhatsapp(tenant, { name: "Canal da clínica", number: "5511777770002" });
  const queue = await Queue.create({ queue: "Recepção", tenantId: tenant.id } as never);
  const page = await BookingPage.create({ tenantId: tenant.id, slug: slug(), title: "Clínica Central", whatsappId: channel.id, ...o.page } as never);
  await ZnBookingPageExtra.create({ bookingPageId: page.id, tenantId: tenant.id, ...o.extra } as never);
  const service = await BookingEventType.create({ tenantId: tenant.id, bookingPageId: page.id, name: "Consulta", durationMinutes: 30, slotIntervalMinutes: 30, userId: user.id, queueId: queue.id, locationType: "in_person", locationDetails: "Rua A, 10", ...o.service } as never);
  for (let weekday = 0; weekday <= 6; weekday += 1) {
    await BookingAvailability.create({ tenantId: tenant.id, bookingEventTypeId: service.id, weekday, startTime: "09:00", endTime: o.single ? "09:30" : "12:00" } as never);
  }
  const actor = { userId: admin.id, tenantId: tenant.id, ctx: systemAuditContext("test", tenant.id) };
  return { tenant, user, admin, channel, queue, page, service, actor };
}
type Scene = Awaited<ReturnType<typeof scene>>;

const token = (s: Scene, agoMs = 10_000) => issueOpenToken(s.page.slug, new Date(Date.now() - agoMs));
const payload = (s: Scene, over: Record<string, unknown> = {}) => ({
  serviceId: s.service.id,
  startAt: iso(tomorrow(), "09:00"),
  name: "Maria Clara",
  phone: nextPhone(),
  email: "maria@example.com",
  answers: {},
  consent: true,
  website: "",
  openToken: token(s),
  ...over
});
const post = (s: Scene | string, body: unknown, ip = nextIp()) => request(app).post(`/public/booking/${typeof s === "string" ? s : s.page.slug}/bookings`).set("X-Forwarded-For", ip).send(body as object);
const active = (s: Scene) => ScheduleAppointment.count({ where: { tenantId: s.tenant.id, bookingPageId: s.page.id, status: ["pending", "confirmed"] } });


/** Segura a trava consultiva do serviço numa transação aberta; um cronômetro de segurança a solta depois de 40 s para um defeito não travar o resto do arquivo. */
async function holdLock(tenantId: number, serviceId: number): Promise<() => Promise<void>> {
  const holder = await sequelize.transaction();
  await withBookingLock(holder, tenantId, serviceId);
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    await holder.commit();
  };
  const timer = setTimeout(() => void release().catch(() => undefined), 40_000);
  return release;
}

const RESULT_KEYS = ["endAt", "locationDetails", "locationType", "meetingLink", "requiresApproval", "serviceName", "startAt", "status", "timezone", "token"];

beforeEach(() => {
  resetRedisBreaker();
  emitted.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  setLicenseEnforcement(false);
});

describe("reserva pública (10B, T9)", () => {
  it("reserva feliz: 201, contato, consulta com todos os campos e a resposta só com as chaves do resultado", async () => {
    const s = await scene({ service: { price: 90 } });
    const field = await BookingFormField.create({ tenantId: s.tenant.id, bookingEventTypeId: s.service.id, label: "Queixa", type: "select", required: true, options: ["Dor", "Rotina"], order: 0 } as never);
    const res = await post(s, payload(s, { phone: "+55 (11) 98800-0001", answers: { [String(field.id)]: "Dor" } }));
    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(["booking"]);
    expect(Object.keys(res.body.booking).sort()).toEqual(RESULT_KEYS);
    expect(res.body.booking).toMatchObject({ serviceName: "Consulta", startAt: iso(tomorrow(), "09:00"), endAt: iso(tomorrow(), "09:30"), status: "confirmed", timezone: "America/Sao_Paulo", locationType: "in_person", locationDetails: "Rua A, 10", meetingLink: null, requiresApproval: false });
    expect(res.body.booking.token).toHaveLength(32);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["set-cookie"]).toBeUndefined();
    const contact = await Contact.findOne({ where: { tenantId: s.tenant.id, number: "5511988000001" } });
    expect([contact!.name, contact!.email, contact!.isGroup]).toEqual(["Maria Clara", "maria@example.com", false]);
    const appt = (await ScheduleAppointment.findOne({ where: { tenantId: s.tenant.id, bookingPageId: s.page.id } }))!;
    expect(appt).toMatchObject({ title: "Consulta", status: "confirmed", source: "public", contactId: contact!.id, contactName: "Maria Clara", contactPhone: "5511988000001", whatsappId: s.channel.id, userId: s.user.id, location: "Rua A, 10", meetingLink: null, bookingEventTypeId: s.service.id, bookingPageId: s.page.id, cancelToken: res.body.booking.token });
    expect(appt.startAt.toISOString()).toBe(iso(tomorrow(), "09:00"));
    expect(appt.endAt.toISOString()).toBe(iso(tomorrow(), "09:30"));
    expect(appt.formAnswers).toEqual({ [String(field.id)]: { label: "Queixa", value: "Dor" } });
    const extra = await ZnAppointmentExtra.findOne({ where: { tenantId: s.tenant.id, appointmentId: appt.id } });
    expect([extra!.createdByUserId, extra!.remindersOff]).toEqual([null, false]);
  });

  it("serviço sem confirmação automática dá pending e precisa de aprovação; online guarda o link e esconde o endereço", async () => {
    const s = await scene({ service: { autoConfirm: false, locationType: "online", meetingLink: "https://meet.example.com/sala", locationDetails: "Sala 3" } });
    const res = await post(s, payload(s));
    expect(res.status).toBe(201);
    expect(res.body.booking).toMatchObject({ status: "pending", requiresApproval: true, locationType: "online", locationDetails: null, meetingLink: "https://meet.example.com/sala" });
    const appt = (await ScheduleAppointment.findOne({ where: { tenantId: s.tenant.id, bookingPageId: s.page.id } }))!;
    expect([appt.status, appt.meetingLink, appt.location]).toEqual(["pending", "https://meet.example.com/sala", null]);
  });

  it("duas reservas simultâneas no último horário: só uma vence e o perdedor não deixa contato", async () => {
    const s = await scene({ single: true });
    const bodies = [payload(s, { name: "Ana Um" }), payload(s, { name: "Bia Dois" })];
    const results = await Promise.all(bodies.map(b => post(s, b)));
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const loser = results.find(r => r.status === 409)!;
    expect(loser.body).toEqual({ error: "ERR_BOOKING_SLOT_UNAVAILABLE" });
    expect(await active(s)).toBe(1);
    const loserBody = bodies[results.indexOf(loser)];
    const normalized = String(loserBody.phone);
    expect(await Contact.count({ where: { tenantId: s.tenant.id, number: normalized } })).toBe(0);
    expect(await Contact.count({ where: { tenantId: s.tenant.id } })).toBe(1);
  });

  it("dez pedidos ao mesmo tempo no último horário: uma só vence (pelo serviço)", async () => {
    const s = await scene({ single: true });
    const outcomes = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => createBooking(s.page.slug, payload(s, { name: `Cliente ${i}` }), { ip: nextIp() })));
    const ok = outcomes.filter(o => o.status === "fulfilled");
    const refused = outcomes.filter(o => o.status === "rejected") as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(9);
    for (const r of refused) expect(r.reason).toMatchObject({ message: "ERR_BOOKING_SLOT_UNAVAILABLE", statusCode: 409 });
    expect(await active(s)).toBe(1);
    expect(await Contact.count({ where: { tenantId: s.tenant.id } })).toBe(1);
  });

  it("o mesmo pedido duas vezes dá uma reserva e um atendimento, com o aviso de duplicada", async () => {
    const s = await scene();
    const body = payload(s);
    expect((await post(s, body)).status).toBe(201);
    const again = await post(s, body);
    expect([again.status, again.body]).toEqual([409, { error: "ERR_BOOKING_DUPLICATE" }]);
    expect(await active(s)).toBe(1);
    expect(await Contact.count({ where: { tenantId: s.tenant.id } })).toBe(1);
  });

  it("cancelar libera o horário e outro cliente reserva; a reserva derruba o cache da página", async () => {
    const s = await scene({ single: true });
    const before = await publicSlots(s.page.slug, s.service.id, tomorrow());
    expect(before!.slots).toHaveLength(1);
    const first = await post(s, payload(s));
    expect(first.status).toBe(201);
    expect((await publicSlots(s.page.slug, s.service.id, tomorrow()))!.slots).toHaveLength(0);
    expect((await post(s, payload(s))).status).toBe(409);
    const appt = (await ScheduleAppointment.findOne({ where: { tenantId: s.tenant.id, bookingPageId: s.page.id } }))!;
    await updateAppointment(s.actor, appt.id, { status: "cancelled" });
    const second = await post(s, payload(s));
    expect(second.status).toBe(201);
    expect(await active(s)).toBe(1);
  });

  it("horário que não está na lista é recusado sem pista: mesmo status, código e corpo", async () => {
    const refusals: Array<{ name: string; status: number; body: unknown }> = [];
    const run = async (name: string, s: Scene, startAt: string, pre?: () => Promise<unknown>) => {
      if (pre) await pre();
      const r = await post(s, payload(s, { startAt }));
      refusals.push({ name, status: r.status, body: r.body });
    };
    const day = tomorrow();
    const base = await scene();
    await run("fora da grade", base, iso(day, "09:10"));
    await run("no passado", base, iso(dayOf(-1), "09:00"));
    await run("fora do expediente", base, iso(day, "20:00"));
    const notice = await scene({ service: { minNoticeMinutes: 7 * 24 * 60 } });
    await run("antes da antecedência", notice, iso(day, "09:00"));
    const far = await scene({ service: { maxDaysAhead: 2 } });
    await run("depois do limite de dias", far, iso(dayOf(10), "09:00"));
    const closed = await scene();
    await run("dia fechado", closed, iso(day, "09:00"), () => BookingDateOverride.create({ tenantId: closed.tenant.id, bookingEventTypeId: closed.service.id, date: day, isClosed: true } as never));
    const capped = await scene({ service: { maxPerDay: 1 } });
    expect((await post(capped, payload(capped))).status).toBe(201);
    await run("máximo por dia cheio", capped, iso(day, "09:30"));
    const busy = await scene();
    await run("ocupado por consulta manual do responsável", busy, iso(day, "10:00"), () =>
      ScheduleAppointment.create({ tenantId: busy.tenant.id, title: "Reunião", startAt: iso(day, "10:00"), endAt: iso(day, "10:30"), status: "confirmed", source: "manual", userId: busy.user.id } as never)
    );
    const taken = await scene();
    expect((await post(taken, payload(taken))).status).toBe(201);
    await run("já reservado", taken, iso(day, "09:00"));
    expect(refusals.map(r => r.name)).toHaveLength(9);
    for (const r of refusals) expect([r.name, r.status, r.body]).toEqual([r.name, 409, { error: "ERR_BOOKING_SLOT_UNAVAILABLE" }]);
  });

  it("não confia no startAt nem em campos de controle: endAt, status, userId, tenantId e source do corpo são ignorados", async () => {
    const s = await scene({ service: { autoConfirm: false } });
    const other = await scene();
    const res = await post(s, payload(s, { endAt: iso(tomorrow(), "18:00"), status: "completed", userId: other.user.id, tenantId: other.tenant.id, source: "manual", cancelToken: "forjado", whatsappId: 999999, professionalId: 12345 }));
    expect(res.status).toBe(201);
    const appt = (await ScheduleAppointment.findOne({ where: { tenantId: s.tenant.id, bookingPageId: s.page.id } }))!;
    expect([appt.tenantId, appt.userId, appt.status, appt.source, appt.whatsappId]).toEqual([s.tenant.id, s.user.id, "pending", "public", s.channel.id]);
    expect(appt.endAt.toISOString()).toBe(iso(tomorrow(), "09:30"));
    expect(appt.cancelToken).not.toBe("forjado");
    expect(appt.bookingProfessionalId ?? null).toBeNull();
    expect(await ScheduleAppointment.count({ where: { tenantId: other.tenant.id } })).toBe(0);
  });

  it("contato existente não é sobrescrito (e-mail vazio é preenchido) e as variantes do 9º dígito acham o mesmo contato", async () => {
    const s = await scene();
    const kept = await createContact(s.tenant, { name: "Nome do Cadastro", number: "5511988200001", email: "cadastro@example.com" });
    const empty = await createContact(s.tenant, { name: "Sem E-mail", number: "5511988200002", email: null });
    const old = await createContact(s.tenant, { name: "Número Antigo", number: "551188200003" });
    expect((await post(s, payload(s, { phone: "5511988200001", name: "Outro Nome", email: "novo@example.com", startAt: iso(tomorrow(), "09:00") }))).status).toBe(201);
    expect((await post(s, payload(s, { phone: "5511988200002", name: "Outro Nome", email: "novo@example.com", startAt: iso(tomorrow(), "09:30") }))).status).toBe(201);
    expect((await post(s, payload(s, { phone: "5511988200003", name: "Outro Nome", startAt: iso(tomorrow(), "10:00") }))).status).toBe(201);
    await kept.reload();
    await empty.reload();
    expect([kept.name, kept.email]).toEqual(["Nome do Cadastro", "cadastro@example.com"]);
    expect([empty.name, empty.email]).toEqual(["Sem E-mail", "novo@example.com"]);
    const appts = await ScheduleAppointment.findAll({ where: { tenantId: s.tenant.id, bookingPageId: s.page.id }, order: [["startAt", "ASC"]] });
    expect(appts.map(a => a.contactId)).toEqual([kept.id, empty.id, old.id]);
    expect(await Contact.count({ where: { tenantId: s.tenant.id } })).toBe(3);
  });

  it("contato bloqueado ou de grupo recebe o erro de indisponível e nada é criado", async () => {
    const s = await scene();
    await createContact(s.tenant, { name: "Bloqueado", number: "5511988300001", blocked: true });
    await createContact(s.tenant, { name: "Grupo", number: "5511988300002", isGroup: true });
    const before = await Contact.count({ where: { tenantId: s.tenant.id } });
    for (const phone of ["5511988300001", "5511988300002"]) {
      const r = await post(s, payload(s, { phone }));
      expect([r.status, r.body]).toEqual([409, { error: "ERR_BOOKING_SLOT_UNAVAILABLE" }]);
    }
    expect(await active(s)).toBe(0);
    expect(await Contact.count({ where: { tenantId: s.tenant.id } })).toBe(before);
  });

  it("validações do corpo: ERR_BOOKING_INVALID com o campo certo", async () => {
    const s = await scene({ extra: { consentRequired: true } });
    const other = await scene();
    const select = await BookingFormField.create({ tenantId: s.tenant.id, bookingEventTypeId: s.service.id, label: "Queixa", type: "select", required: true, options: ["Dor", "Rotina"], order: 0 } as never);
    const foreign = await BookingFormField.create({ tenantId: other.tenant.id, bookingEventTypeId: other.service.id, label: "De outro serviço", type: "text", required: false, order: 0 } as never);
    const ok = { [String(select.id)]: "Dor" };
    const cases: Array<[string, Record<string, unknown>, string, string]> = [
      ["nome vazio", { name: "   " }, "name", "required"],
      ["nome de 121 caracteres", { name: "a".repeat(121) }, "name", "too_long"],
      ["nome que não é texto", { name: 42 }, "name", "invalid"],
      ["telefone com 3 dígitos", { phone: "123" }, "phone", "invalid"],
      ["telefone com 16 dígitos", { phone: "1".repeat(16) }, "phone", "invalid"],
      ["telefone ausente", { phone: undefined }, "phone", "required"],
      ["e-mail inválido", { email: "sem-arroba" }, "email", "invalid"],
      ["startAt sem deslocamento", { startAt: "2027-06-15T09:00:00" }, "startAt", "invalid"],
      ["startAt ausente", { startAt: undefined }, "startAt", "required"],
      ["pergunta obrigatória ausente", { answers: {} }, `answers.${select.id}`, "required"],
      ["opção fora da lista", { answers: { [String(select.id)]: "Outra" } }, `answers.${select.id}`, "invalid"],
      ["pergunta de outro serviço", { answers: { ...ok, [String(foreign.id)]: "x" } }, "answers", "invalid"],
      ["consentimento ausente", { answers: ok, consent: undefined }, "consent", "required"],
      ["consentimento falso", { answers: ok, consent: false }, "consent", "required"]
    ];
    for (const [name, over, field, code] of cases) {
      const r = await post(s, payload(s, { answers: ok, ...over }));
      expect([name, r.status, r.body.error, r.body.fields?.[field]]).toEqual([name, 400, "ERR_BOOKING_INVALID", code]);
    }
    expect(await active(s)).toBe(0);
    expect(await Contact.count({ where: { tenantId: s.tenant.id } })).toBe(0);
  });

  it("campo-isca, token ausente, de outro endereço, adulterado, expirado e rápido demais: ERR_BOOKING_SUSPICIOUS e nada gravado", async () => {
    const s = await scene();
    const otherPage = await scene();
    const bad: Array<[string, Record<string, unknown>]> = [
      ["isca preenchida", { website: "http://spam.example" }],
      ["token ausente", { openToken: undefined }],
      ["token de outra página", { openToken: issueOpenToken(otherPage.page.slug, new Date(Date.now() - 10_000)) }],
      ["token adulterado", { openToken: token(s).replace(/\.(.)/, (_m, c: string) => `.${c === "0" ? "1" : "0"}`) }],
      ["token expirado", { openToken: token(s, 7 * 3_600_000) }],
      ["rápido demais", { openToken: token(s, 0) }]
    ];
    for (const [name, over] of bad) {
      const r = await post(s, payload(s, over));
      expect([name, r.status, r.body]).toEqual([name, 422, { error: "ERR_BOOKING_SUSPICIOUS" }]);
    }
    expect(await ScheduleAppointment.count({ where: { tenantId: s.tenant.id } })).toBe(0);
    expect(await Contact.count({ where: { tenantId: s.tenant.id } })).toBe(0);
  });

  it("limite por telefone: a 4ª reserva do mesmo número na mesma página em 24 h dá 429 e outra página não conta", async () => {
    const s = await scene();
    const phone = nextPhone();
    for (const hm of ["09:00", "09:30", "10:00"]) expect((await post(s, payload(s, { phone, startAt: iso(tomorrow(), hm) }))).status).toBe(201);
    const fourth = await post(s, payload(s, { phone, startAt: iso(tomorrow(), "10:30") }));
    expect([fourth.status, fourth.body]).toEqual([429, { error: "ERR_BOOKING_LIMIT" }]);
    expect(await active(s)).toBe(3);
    const elsewhere = await scene();
    expect((await post(elsewhere, payload(elsewhere, { phone }))).status).toBe(201);
  });

  it("rajada de 6 reservas do mesmo número no mesmo serviço e em horários diferentes: no máximo 3 passam", async () => {
    const s = await scene();
    const phone = nextPhone();
    const slots = ["09:00", "09:30", "10:00", "10:30", "11:00", "11:30"];
    const results = await Promise.all(slots.map(hm => post(s, payload(s, { phone, startAt: iso(tomorrow(), hm) }))));
    const statuses = results.map(r => r.status);
    expect(statuses.filter(x => x === 201)).toHaveLength(3);
    expect(statuses.filter(x => x === 429)).toHaveLength(3);
    for (const r of results.filter(x => x.status === 429)) expect(r.body).toEqual({ error: "ERR_BOOKING_LIMIT" });
    expect(await active(s)).toBe(3);
  });

  it("teto da página (dailyCap 2) vale em sequência e em rajada, mesmo entre serviços da página", async () => {
    const s = await scene({ extra: { dailyCap: 2 } });
    const second = await BookingEventType.create({ tenantId: s.tenant.id, bookingPageId: s.page.id, name: "Retorno", durationMinutes: 30, slotIntervalMinutes: 30, userId: s.user.id } as never);
    for (let weekday = 0; weekday <= 6; weekday += 1) await BookingAvailability.create({ tenantId: s.tenant.id, bookingEventTypeId: second.id, weekday, startTime: "09:00", endTime: "12:00" } as never);
    const sequential = await post(s, payload(s, { startAt: iso(tomorrow(), "09:00") }));
    expect(sequential.status).toBe(201);
    const burst = await Promise.all([
      post(s, payload(s, { startAt: iso(tomorrow(), "09:30") })),
      post(s, payload(s, { serviceId: second.id, startAt: iso(tomorrow(), "10:00") })),
      post(s, payload(s, { startAt: iso(tomorrow(), "10:30") })),
      post(s, payload(s, { serviceId: second.id, startAt: iso(tomorrow(), "11:00") }))
    ]);
    expect(burst.map(r => r.status).filter(x => x === 201)).toHaveLength(1);
    for (const r of burst.filter(x => x.status !== 201)) expect([r.status, r.body]).toEqual([429, { error: "ERR_BOOKING_LIMIT" }]);
    expect(await active(s)).toBe(2);
  });

  it("limite por IP e página: a 31ª gravação dá 429 ERR_RATE_LIMIT", async () => {
    const s = await scene();
    const ip = nextIp();
    for (let i = 0; i < 30; i += 1) expect((await post(s, payload(s, { website: "isca" }), ip)).status).toBe(422);
    const over = await post(s, payload(s), ip);
    expect([over.status, over.body]).toEqual([429, { error: "ERR_RATE_LIMIT" }]);
    expect((await post(s, payload(s), nextIp())).status).toBe(201);
  });

  it("Redis fora: a reserva passa e o teto do banco vale", async () => {
    const s = await scene({ extra: { dailyCap: 1 } });
    vi.spyOn(redisLib, "getRedis").mockImplementation(() => {
      throw new Error("redis fora");
    });
    expect((await post(s, payload(s))).status).toBe(201);
    resetRedisBreaker();
    const second = await post(s, payload(s, { startAt: iso(tomorrow(), "09:30") }));
    expect([second.status, second.body]).toEqual([429, { error: "ERR_BOOKING_LIMIT" }]);
  });

  it("404 idêntico para endereço, página inativa, empresa inativa, licença restrita e serviço de outra página", async () => {
    const live = await scene();
    const inactive = await scene({ page: { isActive: false } });
    const off = await scene();
    await off.tenant.update({ status: "inactive" });
    const restricted = await scene();
    const other = await scene();
    const miss = async (s: Scene | string, over: Record<string, unknown> = {}) => {
      const r = typeof s === "string" ? await post(s, payload(live, over)) : await post(s, payload(s, over));
      return { status: r.status, body: r.text, cache: r.headers["cache-control"], acao: r.headers["access-control-allow-origin"], corp: r.headers["cross-origin-resource-policy"], cookie: r.headers["set-cookie"] };
    };
    const reference = await miss("nao-existe-nada");
    expect([reference.status, JSON.parse(reference.body)]).toEqual([404, { error: "ERR_BOOKING_NOT_FOUND" }]);
    expect(await miss("ab")).toEqual(reference);
    expect(await miss(inactive)).toEqual(reference);
    expect(await miss(off)).toEqual(reference);
    expect(await miss(live, { serviceId: other.service.id })).toEqual(reference);
    expect(await miss(live, { serviceId: 99999999 })).toEqual(reference);
    expect(await miss(live, { serviceId: "x" })).toEqual(reference);
    setLicenseEnforcement(true);
    const spy = vi.spyOn(LicenseService, "getStatus");
    spy.mockResolvedValue({ status: "restricted", claims: null } as never);
    expect(await miss(restricted)).toEqual(reference);
    expect(await ScheduleAppointment.count({ where: { tenantId: restricted.tenant.id } })).toBe(0);
  });

  it("serviço com turma, com profissionais ou inativo não é reservável (404)", async () => {
    const s = await scene();
    const bad = [{ name: "Turma", capacity: 4 }, { name: "Com profissional", professionalIds: [7] }, { name: "Inativo", isActive: false }];
    for (const extra of bad) {
      const svc = await BookingEventType.create({ tenantId: s.tenant.id, bookingPageId: s.page.id, durationMinutes: 30, slotIntervalMinutes: 30, ...extra } as never);
      await BookingAvailability.create({ tenantId: s.tenant.id, bookingEventTypeId: svc.id, weekday: new Date(`${tomorrow()}T12:00:00Z`).getUTCDay(), startTime: "09:00", endTime: "12:00" } as never);
      const r = await post(s, payload(s, { serviceId: svc.id }));
      expect([extra.name, r.status, r.body]).toEqual([extra.name, 404, { error: "ERR_BOOKING_NOT_FOUND" }]);
    }
    expect(await active(s)).toBe(0);
  });

  it("depois do commit emite o evento da consulta e o corpo malformado ou grande demais volta 400 sem vazar texto interno", async () => {
    const s = await scene();
    const res = await post(s, payload(s));
    expect(res.status).toBe(201);
    const appt = (await ScheduleAppointment.findOne({ where: { tenantId: s.tenant.id, bookingPageId: s.page.id } }))!;
    expect(emitted.some(e => e.event === "appointment" && e.payload.action === "create" && e.payload.appointment.id === appt.id)).toBe(true);
    const bad = await request(app).post(`/public/booking/${s.page.slug}/bookings`).set("X-Forwarded-For", nextIp()).set("Content-Type", "application/json").send("{ nao e json");
    expect([bad.status, bad.body.error, bad.headers["cache-control"], bad.headers["access-control-allow-origin"]]).toEqual([400, "ERR_BOOKING_INVALID", "no-store", "*"]);
    expect(bad.text).not.toMatch(/SyntaxError|Unexpected|Internal server/);
    const big = await post(s, { ...payload(s), name: "x".repeat(40_000) });
    expect([big.status, big.body.error]).toEqual([413, "ERR_BOOKING_INVALID"]);
  });

  it("trava do serviço ocupada: a reserva espera no máximo 3 s e dá 503 ERR_BOOKING_BUSY sem criar nada, e várias esperando juntas não prendem o pool", { timeout: 60_000 }, async () => {
    const s = await scene();
    const release = await holdLock(s.tenant.id, s.service.id);
    try {
      const started = Date.now();
      const first = await post(s, payload(s));
      expect([first.status, first.body]).toEqual([503, { error: "ERR_BOOKING_BUSY" }]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(2800);
      expect(Date.now() - started).toBeLessThan(10_000);
      // mais pedidos que conexões livres no pool (5 menos a da trava): cada um desiste em até 3 s por trava (a da página e a do serviço), todos terminam com 503 e a base segue respondendo
      const batch = Date.now();
      const many = await Promise.all(Array.from({ length: 5 }, () => post(s, payload(s, { startAt: iso(tomorrow(), "10:00") }))));
      expect(many.map(r => [r.status, r.body.error])).toEqual(Array.from({ length: 5 }, () => [503, "ERR_BOOKING_BUSY"]));
      expect(Date.now() - batch).toBeLessThan(20_000);
      await sequelize.query("SELECT 1");
    } finally {
      await release();
    }
    expect(await active(s)).toBe(0);
    expect((await post(s, payload(s))).status).toBe(201);
  });

  it("horário já ocupado é recusado antes de abrir a transação: 409 na hora, mesmo com a trava do serviço ocupada, e repetir o mesmo contato no mesmo horário continua dando duplicata", async () => {
    const s = await scene();
    const phone = nextPhone();
    expect((await post(s, payload(s, { phone }))).status).toBe(201);
    const release = await holdLock(s.tenant.id, s.service.id);
    try {
      const started = Date.now();
      const taken = await post(s, payload(s));
      expect([taken.status, taken.body]).toEqual([409, { error: "ERR_BOOKING_SLOT_UNAVAILABLE" }]);
      expect(Date.now() - started).toBeLessThan(1500);
      const again = await post(s, payload(s, { phone }));
      expect([again.status, again.body]).toEqual([409, { error: "ERR_BOOKING_DUPLICATE" }]);
    } finally {
      await release();
    }
    expect(await active(s)).toBe(1);
  });

  it("withBookingLock serializa duas transações do mesmo serviço e não bloqueia serviços diferentes", async () => {
    const order: string[] = [];
    const t1 = await sequelize.transaction();
    await withBookingLock(t1, 1, 10);
    const t2 = await sequelize.transaction();
    const waiting = withBookingLock(t2, 1, 10).then(() => order.push("t2"));
    const t3 = await sequelize.transaction();
    await withBookingLock(t3, 1, 11);
    order.push("t3");
    await new Promise(r => setTimeout(r, 150));
    expect(order).toEqual(["t3"]);
    await t1.commit();
    await waiting;
    expect(order).toEqual(["t3", "t2"]);
    await t2.commit();
    await t3.commit();
  });
});
