import { randomBytes } from "crypto";
import { Op, Transaction, UniqueConstraintError } from "sequelize";
import sequelize from "../../database";
import AppError from "../../errors/AppError";
import BookingFormField from "../../models/BookingFormField";
import Contact from "../../models/Contact";
import ScheduleAppointment from "../../models/ScheduleAppointment";
import User from "../../models/User";
import Whatsapp from "../../models/Whatsapp";
import ZnAppointmentExtra from "../../models/ZnAppointmentExtra";
import { normalizePhone, phoneVariants } from "../../helpers/normalizePhone";
import { isSlotFree } from "./availability";
import { afterBooking } from "./afterBooking";
import { checkOpenToken, allowWrite, pageBookingsInDay, phoneBookingsInDay, PHONE_LIMIT_PER_DAY } from "./protection";
import { findPublicPage, serviceContext } from "./public";

/** Corpo de uma reserva: tudo `unknown`, porque chega de um visitante sem login. `professionalId` é ignorado na 10B. */
export interface BookingInput {
  serviceId: unknown;
  startAt: unknown;
  name: unknown;
  phone: unknown;
  email?: unknown;
  answers?: unknown;
  consent?: unknown;
  website?: unknown;
  openToken?: unknown;
  professionalId?: unknown;
}

export interface BookingResult {
  booking: {
    token: string;
    serviceName: string;
    startAt: string;
    endAt: string;
    status: "pending" | "confirmed";
    timezone: string;
    locationType: string;
    locationDetails: string | null;
    meetingLink: string | null;
    requiresApproval: boolean;
  };
}

type FieldError = "required" | "invalid" | "too_long";

const MAX_NAME = 120;
const MAX_EMAIL = 255;
const MAX_TEXT = 500;
const MAX_TEXTAREA = 2000;
export const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const ACTIVE = ["pending", "confirmed"];

const unavailable = () => new AppError("ERR_BOOKING_SLOT_UNAVAILABLE", 409);
const limited = () => new AppError("ERR_BOOKING_LIMIT", 429);

/**
 * Trava consultiva da transação para (empresa, serviço, profissional): duas reservas do mesmo serviço nunca decidem
 * ao mesmo tempo. Na 10B o profissional é sempre 0. A trava solta sozinha no commit ou no rollback.
 */
export async function withBookingLock(transaction: Transaction, tenantId: number, serviceId: number, professionalId = 0): Promise<void> {
  await sequelize.query("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))", { replacements: { key: `booking:${tenantId}:${serviceId}:${professionalId}` }, transaction });
}

/** Quanto uma gravação espera pela trava do serviço antes de desistir com `ERR_BOOKING_BUSY` (503). */
export const LOCK_TIMEOUT_MS = 3000;

/**
 * Transação das gravações públicas (reservar e remarcar): a espera por qualquer trava passa de `LOCK_TIMEOUT_MS`? Desiste com
 * `ERR_BOOKING_BUSY` (503, "tente de novo"). Sem esse limite, cada pedido que espera a trava segura uma das conexões do pool
 * (5 por padrão) e, com poucos esperando, a instalação inteira para de responder. O tamanho do pool não muda.
 */
export async function bookingTransaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
  try {
    return await sequelize.transaction(async transaction => {
      await sequelize.query(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`, { transaction });
      return work(transaction);
    });
  } catch (err) {
    // 55P03 = lock_not_available (estouro do lock_timeout)
    if ((err as { parent?: { code?: string } })?.parent?.code === "55P03") throw new AppError("ERR_BOOKING_BUSY", 503);
    throw err;
  }
}

/** Trava da página: o teto diário e o limite por telefone contam a página inteira, não um serviço só. Sempre antes da do serviço. */
async function withPageLock(transaction: Transaction, tenantId: number, pageId: number): Promise<void> {
  await sequelize.query("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))", { replacements: { key: `booking-page:${tenantId}:${pageId}` }, transaction });
}

/** Texto simples de uma linha (ou várias, se `multiline`): corta o espaço das pontas, recusa caracteres de controle. */
function plain(raw: unknown, max: number, multiline = false): { value: string } | { error: FieldError } {
  if (raw === undefined || raw === null) return { error: "required" };
  if (typeof raw !== "string") return { error: "invalid" };
  const value = raw.trim();
  if (!value) return { error: "required" };
  if (value.length > max) return { error: "too_long" };
  if (multiline ? CONTROL.test(value) : CONTROL.test(value) || /[\r\n\t]/.test(value)) return { error: "invalid" };
  return { value };
}

const phoneDigits = (raw: unknown): string | null => {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const digits = normalizePhone(raw);
  return /^\d{8,15}$/.test(digits) ? digits : null;
};

interface Cleaned {
  name: string;
  phone: string;
  email: string | null;
  startAt: Date;
  answers: Record<string, { label: string; value: string }>;
}

/** Valida o corpo inteiro e junta todos os campos com erro: `ERR_BOOKING_INVALID` (400) com `{ fields }` (códigos, nunca valores). */
function clean(input: BookingInput, fields: BookingFormField[], consentRequired: boolean): Cleaned {
  const errors: Record<string, FieldError> = {};

  const nameRes = plain(input.name, MAX_NAME);
  if ("error" in nameRes) errors.name = nameRes.error;

  let phone = "";
  if (input.phone === undefined || input.phone === null || input.phone === "") errors.phone = "required";
  else {
    const digits = phoneDigits(input.phone);
    if (digits) phone = digits;
    else errors.phone = "invalid";
  }

  let email: string | null = null;
  if (input.email !== undefined && input.email !== null && input.email !== "") {
    const res = plain(input.email, MAX_EMAIL);
    if ("error" in res) errors.email = res.error === "required" ? "invalid" : res.error;
    else if (!EMAIL.test(res.value)) errors.email = "invalid";
    else email = res.value;
  }

  let startAt = new Date(NaN);
  if (input.startAt === undefined || input.startAt === null || input.startAt === "") errors.startAt = "required";
  else if (typeof input.startAt !== "string" || !ISO_INSTANT.test(input.startAt.trim()) || Number.isNaN((startAt = new Date(input.startAt.trim())).getTime())) errors.startAt = "invalid";

  if (consentRequired && input.consent !== true) errors.consent = "required";

  const answers: Cleaned["answers"] = {};
  const raw = input.answers;
  if (raw !== undefined && raw !== null && (typeof raw !== "object" || Array.isArray(raw))) errors.answers = "invalid";
  else {
    const given = (raw ?? {}) as Record<string, unknown>;
    const known = new Set(fields.map(f => String(f.id)));
    if (Object.keys(given).some(k => !known.has(k))) errors.answers = "invalid";
    for (const f of fields) {
      const key = `answers.${f.id}`;
      const value = given[String(f.id)];
      if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
        if (f.required) errors[key] = "required";
        continue;
      }
      if (typeof value !== "string") {
        errors[key] = "invalid";
        continue;
      }
      const text = value.trim();
      const res = plain(text, f.type === "textarea" ? MAX_TEXTAREA : f.type === "email" ? MAX_EMAIL : MAX_TEXT, f.type === "textarea");
      if ("error" in res) errors[key] = res.error;
      else if (f.type === "select" && !(Array.isArray(f.options) && (f.options as unknown[]).includes(res.value))) errors[key] = "invalid";
      else if (f.type === "email" && !EMAIL.test(res.value)) errors[key] = "invalid";
      else if (f.type === "phone" && !phoneDigits(res.value)) errors[key] = "invalid";
      else answers[String(f.id)] = { label: f.label, value: res.value };
    }
  }

  if (Object.keys(errors).length) throw new AppError("ERR_BOOKING_INVALID", 400, { fields: errors });
  return { name: (nameRes as { value: string }).value, phone, email, startAt, answers };
}

const notFound = () => new AppError("ERR_BOOKING_NOT_FOUND", 404);

/**
 * Reserva pública (desenho do Módulo 10, §9.4). O servidor não confia no `startAt`: refaz o cálculo dentro da transação,
 * depois de pegar a trava, e só então grava. Tudo que "não cabe" (fora da lista, lotado, contato bloqueado ou de grupo)
 * dá o mesmo `ERR_BOOKING_SLOT_UNAVAILABLE`. O `tenantId` vem da própria página.
 */
export async function createBooking(slug: string, input: BookingInput, o: { ip?: string; now?: Date } = {}): Promise<BookingResult> {
  const now = o.now ?? new Date();
  const rec = await findPublicPage(slug);
  if (!rec) throw notFound();
  const { page, extras, tenantId } = rec;
  if (!(await allowWrite(o.ip, page.id))) throw new AppError("ERR_RATE_LIMIT", 429);

  const decoy = typeof input.website === "string" ? input.website.length > 0 : input.website !== undefined && input.website !== null && input.website !== "";
  if (decoy || checkOpenToken(page.slug, input.openToken, extras.minFillSeconds, now) !== "ok") throw new AppError("ERR_BOOKING_SUSPICIOUS", 422);

  const ctx = await serviceContext(rec, input.serviceId);
  if (!ctx) throw notFound();
  const service = ctx.service;

  const fields = await BookingFormField.findAll({ where: { tenantId, bookingEventTypeId: service.id }, order: [["order", "ASC"], ["id", "ASC"]] });
  const data = clean(input, fields, extras.consentRequired);

  // Recusa cedo, sem trava; a contagem que vale é a de dentro da transação.
  if ((await pageBookingsInDay(tenantId, page.id, now)) >= extras.dailyCap) throw limited();
  if ((await phoneBookingsInDay(tenantId, page.id, data.phone, now)) >= PHONE_LIMIT_PER_DAY) throw limited();

  const endAt = new Date(data.startAt.getTime() + service.durationMinutes * 60_000);
  const status = service.autoConfirm === false ? "pending" : "confirmed";
  const online = service.locationType === "online";

  // Contato, repetição e horário. Sem `transaction` é só a recusa cedo (sem trava, sem segurar conexão do pool); dentro da
  // transação, depois das travas, é a conferência que vale.
  const check = async (transaction?: Transaction): Promise<Contact | null> => {
    const found = await Contact.findOne({ where: { tenantId, number: { [Op.in]: phoneVariants(data.phone) } }, order: [["id", "ASC"]], transaction });
    if (found && (found.blocked || found.isGroup)) throw unavailable();
    if (found) {
      const again = await ScheduleAppointment.count({ where: { tenantId, bookingEventTypeId: service.id, contactId: found.id, startAt: data.startAt, status: { [Op.in]: ACTIVE } }, transaction });
      if (again > 0) throw new AppError("ERR_BOOKING_DUPLICATE", 409);
    }
    if (!(await isSlotFree(ctx, data.startAt, now, { transaction }))) throw unavailable();
    return found;
  };
  await check();

  let created: { appointment: ScheduleAppointment; contact: Contact; contactCreated: boolean };
  try {
    created = await bookingTransaction(async transaction => {
      await withPageLock(transaction, tenantId, page.id);
      await withBookingLock(transaction, tenantId, service.id, 0);

      if ((await pageBookingsInDay(tenantId, page.id, now, transaction)) >= extras.dailyCap) throw limited();
      if ((await phoneBookingsInDay(tenantId, page.id, data.phone, now, transaction)) >= PHONE_LIMIT_PER_DAY) throw limited();

      let contact = await check(transaction);

      let contactCreated = false;
      if (!contact) {
        try {
          // ponto de salvamento: bater no índice único do telefone não pode derrubar a transação inteira
          contact = await sequelize.transaction({ transaction }, t =>
            Contact.create({ name: data.name, number: data.phone, email: data.email, pushname: data.name, tenantId, isGroup: false, isUser: true, isWAContact: false } as never, { transaction: t })
          );
          contactCreated = true;
        } catch (err) {
          if (!(err instanceof UniqueConstraintError)) throw err;
          contact = await Contact.findOne({ where: { tenantId, number: { [Op.in]: phoneVariants(data.phone) } }, order: [["id", "ASC"]], transaction });
          if (!contact || contact.blocked || contact.isGroup) throw unavailable();
        }
      } else if (data.email && !(contact.email || "").trim()) {
        await contact.update({ email: data.email }, { transaction });
      }

      const [channel, owner] = await Promise.all([
        page.whatsappId ? Whatsapp.count({ where: { id: page.whatsappId, tenantId }, transaction }) : Promise.resolve(0),
        service.userId ? User.count({ where: { id: service.userId, tenantId, inactive: { [Op.not]: true } }, transaction }) : Promise.resolve(0)
      ]);
      let appointment: ScheduleAppointment;
      try {
        appointment = await ScheduleAppointment.create(
          {
            tenantId,
            title: service.name,
            startAt: data.startAt,
            endAt,
            status,
            source: "public",
            contactId: contact.id,
            contactName: contact.name,
            contactPhone: data.phone,
            whatsappId: channel ? page.whatsappId : null,
            userId: owner ? service.userId : null,
            location: online ? null : service.locationDetails || null,
            meetingLink: online ? service.meetingLink || null : null,
            formAnswers: data.answers,
            bookingPageId: page.id,
            bookingEventTypeId: service.id,
            cancelToken: randomBytes(24).toString("base64url")
          } as never,
          { transaction }
        );
      } catch (err) {
        if (err instanceof UniqueConstraintError) throw new AppError("ERR_BOOKING_DUPLICATE", 409);
        throw err;
      }
      await ZnAppointmentExtra.create({ appointmentId: appointment.id, tenantId, createdByUserId: null, remindersOff: false } as never, { transaction });
      return { appointment, contact, contactCreated };
    });
  } catch (err) {
    if (err instanceof UniqueConstraintError) throw new AppError("ERR_BOOKING_DUPLICATE", 409);
    throw err;
  }

  await afterBooking({ tenantId, appointmentId: created.appointment.id, pageId: page.id, serviceId: service.id, contactId: created.contact.id, contactCreated: created.contactCreated, ip: o.ip, now });
  return {
    booking: {
      token: created.appointment.cancelToken,
      serviceName: service.name,
      startAt: data.startAt.toISOString(),
      endAt: endAt.toISOString(),
      status,
      timezone: ctx.timezone,
      locationType: service.locationType,
      locationDetails: online ? null : service.locationDetails || null,
      meetingLink: online ? service.meetingLink || null : null,
      requiresApproval: status === "pending"
    }
  };
}
