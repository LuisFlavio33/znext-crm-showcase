import { createHmac, timingSafeEqual } from "crypto";
import { isIPv6 } from "net";
import { Op, Transaction } from "sequelize";
import { env } from "../../config/env";
import { phoneVariants } from "../../helpers/normalizePhone";
import ScheduleAppointment from "../../models/ScheduleAppointment";
import { guarded } from "./redis";

/**
 * Proteções do agendamento público (desenho do Módulo 10, §5.2). Contador atômico no Redis (`SET NX PX` + `INCR` +
 * `PTTL`, como no Live Icon); Redis fora ou lento nunca trava a página: sem limite por IP, e o teto da página, o
 * limite por telefone e a unicidade ficam no banco. Sem Captcha e sem código por SMS (pergunta 5).
 */
export const WRITE_LIMIT_PER_HOUR = 30;
export const READ_LIMIT_PER_MINUTE = 600;
export const MISS_LIMIT_PER_MINUTE = 20;
export const PHONE_LIMIT_PER_DAY = 3;
export const DEFAULT_DAILY_CAP = 300;
export const DEFAULT_MIN_FILL_SECONDS = 3;
export const OPEN_TOKEN_TTL_MS = 21_600_000;

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const CLOCK_SKEW_MS = 5_000;

/** IPv4 escrito como IPv6 (`::ffff:1.2.3.4` ou `::ffff:0102:0304`): é um endereço só, não um prefixo. */
const MAPPED_V4 = /^::ffff:(\d{1,3}(\.\d{1,3}){3}|[0-9a-f]{1,4}:[0-9a-f]{1,4})$/i;

/** Os 8 grupos de 16 bits de um IPv6 já validado (sem a zona `%eth0`), aceitando `::` e IPv4 no fim. */
function v6Groups(ip: string): string[] {
  const text = ip.split("%")[0].toLowerCase();
  const asGroups = (part: string): string[] =>
    part === ""
      ? []
      : part.split(":").flatMap(g => {
          if (!g.includes(".")) return [g];
          const [a, b, c, d] = g.split(".").map(Number);
          return [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
        });
  const [head, tail] = text.split("::");
  const left = asGroups(head);
  const right = tail === undefined ? [] : asGroups(tail);
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<string>(Math.max(0, zeros)).fill("0"), ...right].map(g => parseInt(g, 16).toString(16));
}

/**
 * Chave do visitante nos limites. IPv4 (e IPv4 escrito como IPv6) vale pelo endereço inteiro; IPv6 vale pela /64, porque
 * quem recebe um IPv6 recebe o prefixo inteiro e trocaria de final a cada pedido para fugir do limite.
 */
const who = (ip: string | undefined) => {
  if (!ip) return "unknown";
  if (!isIPv6(ip) || MAPPED_V4.test(ip)) return ip;
  return `${v6Groups(ip).slice(0, 4).join(":")}::/64`;
};

/** Conta mais um na janela e devolve o total (`null` com o Redis fora). A chave que apareceu sem TTL ganha TTL. */
async function hit(key: string, windowMs: number): Promise<number | null> {
  return guarded(async redis => {
    const replies = await redis.multi().set(key, 0, "PX", windowMs, "NX").incr(key).pttl(key).exec();
    if (!replies) throw new Error("transação sem resposta");
    for (const [err] of replies) if (err) throw err;
    const count = Number(replies[1][1]);
    if (Number(replies[2][1]) === -1) await redis.pexpire(key, windowMs);
    return count;
  }, null);
}

/** `false` quando este IP já passou de 30 gravações por hora nesta página. */
export async function allowWrite(ip: string | undefined, pageId: number): Promise<boolean> {
  const count = await hit(`booking:wl:${pageId}:${who(ip)}`, HOUR_MS);
  return count === null || count <= WRITE_LIMIT_PER_HOUR;
}

/** `false` quando este IP já passou de 600 leituras por minuto nesta página. */
export async function allowRead(ip: string | undefined, pageId: number): Promise<boolean> {
  const count = await hit(`booking:rl:${pageId}:${who(ip)}`, MINUTE_MS);
  return count === null || count <= READ_LIMIT_PER_MINUTE;
}

/** `true` quando este IP já teve 20 respostas 404 no último minuto (não conta nada). */
export async function isBlockedByMisses(ip: string | undefined): Promise<boolean> {
  const raw = await guarded(redis => redis.get(`booking:miss:${who(ip)}`), null);
  return raw !== null && Number(raw) >= MISS_LIMIT_PER_MINUTE;
}

export async function recordMiss(ip: string | undefined): Promise<void> {
  await hit(`booking:miss:${who(ip)}`, MINUTE_MS);
}

const tokenKey = () => createHmac("sha256", Buffer.from(env.APP_ENCRYPTION_KEY, "base64")).update("znext:booking-open-token").digest();
const mac = (slug: string, stamp: string) => createHmac("sha256", tokenKey()).update(`${slug}.${stamp}`).digest("hex").slice(0, 32);

/** Token de abertura da página (`<instante em base 36>.<HMAC de 32 hex>` sobre o endereço e o instante). */
export function issueOpenToken(slug: string, now: Date = new Date()): string {
  const stamp = now.getTime().toString(36);
  return `${stamp}.${mac(slug, stamp)}`;
}

/**
 * Confere o token de abertura: `invalid` (formato, endereço ou texto errados), `expired` (mais de 6 h) e `too_fast`
 * (antes do tempo mínimo de preenchimento). A comparação do HMAC é em tempo constante.
 */
export function checkOpenToken(slug: string, token: unknown, minFillSeconds: number, now: Date = new Date()): "ok" | "too_fast" | "invalid" | "expired" {
  if (typeof token !== "string") return "invalid";
  const m = /^([0-9a-z]{1,12})\.([0-9a-f]{32})$/.exec(token);
  if (!m) return "invalid";
  const expected = Buffer.from(mac(slug, m[1]));
  const given = Buffer.from(m[2]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return "invalid";
  const elapsed = now.getTime() - parseInt(m[1], 36);
  if (elapsed > OPEN_TOKEN_TTL_MS) return "expired";
  const minMs = Math.max(0, minFillSeconds) * 1000;
  if (elapsed < minMs - (minMs === 0 ? CLOCK_SKEW_MS : 0)) return "too_fast";
  return "ok";
}

/** Reservas públicas deste número (com as variantes do 9º dígito) nesta página nas últimas 24 h, qualquer status. */
export async function phoneBookingsInDay(tenantId: number, pageId: number, phone: string, now: Date, transaction?: Transaction): Promise<number> {
  return ScheduleAppointment.count({
    where: { tenantId, bookingPageId: pageId, source: "public", contactPhone: { [Op.in]: phoneVariants(phone) }, createdAt: { [Op.gte]: new Date(now.getTime() - DAY_MS) } },
    transaction
  });
}

/** Reservas públicas desta página nas últimas 24 h, qualquer status. */
export async function pageBookingsInDay(tenantId: number, pageId: number, now: Date, transaction?: Transaction): Promise<number> {
  return ScheduleAppointment.count({
    where: { tenantId, bookingPageId: pageId, source: "public", createdAt: { [Op.gte]: new Date(now.getTime() - DAY_MS) } },
    transaction
  });
}

/**
 * Verba das mensagens automáticas da empresa (janela de 24 h desde a primeira, contador atômico). `cap` 0 recusa sem
 * tocar no Redis; **Redis fora recusa** (falha fechado: a reserva sai, a mensagem não).
 */
export async function takeMessageBudget(tenantId: number, cap: number): Promise<boolean> {
  if (!(cap > 0)) return false;
  const count = await hit(`booking:msg:${tenantId}`, DAY_MS);
  return count !== null && count <= cap;
}
