// Custos da Meta (§9): o detalhe ESTIMADO por atendente, campanha e atendimento. A Meta não sabe de quem foi cada mensagem, então
// o valor sai só dos avisos de status entregues `regular` (mensagens × preço derivado dos dias oficiais), atribuídos em lote pelo
// job `attribute`. Não é o oficial e a tela diz "estimado". Tudo é da empresa do usuário; nomes entram como texto.
import { QueryTypes } from "sequelize";
import sequelize from "../../database";
import BulkDispatch from "../../models/BulkDispatch";
import Campaign from "../../models/Campaign";
import Contact from "../../models/Contact";
import Ticket from "../../models/Ticket";
import User from "../../models/User";
import { groupOf, isFreeType, type CostGroup } from "./normalize";
import { monthRange } from "./period";
import { COST_PARAMS } from "./params";
import { chooseCurrency, loadMonth, zeroGroups, type WabaCtx } from "./view";

export type BreakdownBy = "user" | "campaign" | "ticket";

/**
 * `key` identifica a linha (`user:<id>`, `automation`, `unknown`, `campaign:<id>`, `bulk:<id>`, `ticket:<id>`); `label` é o nome (do
 * atendente, da campanha ou do disparo; no atendimento, o do atendente) e vem vazio em `automation` e `unknown`, que a tela
 * rotula nos três idiomas.
 */
export interface BreakdownRow { key: string; label: string; userId?: number | null; ticketId?: number; contactName?: string; billedMessages: number; freeMessages: number; estimatedMicros: number; byGroup: Record<CostGroup, number> }
export interface CostBreakdown { month: string; currency: string | null; by: BreakdownBy; retained: boolean; unpricedMessages: number; rows: BreakdownRow[] }

const MAX_ROWS = 50;
const DAY_MS = 86_400_000;

interface NoticeAgg { whatsappId: number; origin: string; userId: number | null; ticketId: number | null; campaignId: number | null; bulkDispatchId: number | null; category: string; pricingType: string; country: string | null; messages: number }

export async function costBreakdown(tenantId: number, q: { month?: string; currency?: string; by: BreakdownBy }, now: Date = new Date()): Promise<CostBreakdown> {
  const data = await loadMonth(tenantId, q.month, now);
  const { currency } = chooseCurrency(data, q.currency);
  const { start, end } = monthRange(data.month, data.tz);
  const retained = start.getTime() >= now.getTime() - COST_PARAMS.billingRetentionDays * DAY_MS;
  const empty: CostBreakdown = { month: data.month, currency, by: q.by, retained, unpricedMessages: 0, rows: [] };
  if (!currency) return empty;

  // Só as WABAs da moeda escolhida: moedas nunca se somam.
  const wabas = data.wabas.filter(w => w.currency === currency && w.channelIds.length);
  const where = { tenantId, from: start, to: end };
  const agg: (NoticeAgg & { ctx: WabaCtx })[] = [];
  for (const ctx of wabas) {
    const rows = (await sequelize.query(
      `SELECT b."whatsappId" AS "whatsappId", b."origin" AS "origin", b."userId" AS "userId", b."ticketId" AS "ticketId", b."campaignId" AS "campaignId", b."bulkDispatchId" AS "bulkDispatchId",
              b."category" AS "category", b."pricingType" AS "pricingType", b."country" AS "country", COUNT(*)::int AS "messages"
       FROM "ZnWabaBillings" b
       WHERE b."tenantId" = :tenantId AND b."delivered" = true AND b."whatsappId" IN (:ids) AND b."eventAt" >= :from AND b."eventAt" < :to
       GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9`,
      { replacements: { ...where, ids: ctx.channelIds }, type: QueryTypes.SELECT }
    )) as NoticeAgg[];
    for (const r of rows) agg.push({ ...r, ctx });
  }

  // Em qual linha cada grupo de avisos cai, conforme o recorte.
  const keyOf = (a: NoticeAgg): { key: string; userId?: number | null; ticketId?: number } | null => {
    if (q.by === "user") {
      if (a.origin === "ticket" && a.userId) return { key: `user:${a.userId}`, userId: a.userId };
      if (a.origin === "unknown" || a.origin === "ticket") return { key: "unknown" };
      return { key: "automation" };
    }
    if (q.by === "campaign") {
      if (a.origin === "campaign" && a.campaignId) return { key: `campaign:${a.campaignId}` };
      if (a.origin === "bulk" && a.bulkDispatchId) return { key: `bulk:${a.bulkDispatchId}` };
      return null;
    }
    return a.ticketId ? { key: `ticket:${a.ticketId}`, ticketId: a.ticketId, userId: a.userId } : null;
  };

  const rows = new Map<string, BreakdownRow & { micros: number }>();
  let unpriced = 0;
  for (const a of agg) {
    const target = keyOf(a);
    if (!target) continue;
    const row = rows.get(target.key) ?? { key: target.key, label: "", ...(target.userId !== undefined ? { userId: target.userId } : {}), ...(target.ticketId ? { ticketId: target.ticketId } : {}), billedMessages: 0, freeMessages: 0, estimatedMicros: 0, byGroup: zeroGroups(), micros: 0 };
    if (a.pricingType === "regular") {
      row.billedMessages += a.messages;
      // Sem telefone do cliente vale o país principal do número; sem preço, só a contagem (e a conta das sem preço).
      const price = a.ctx.prices.priceOf(a.country ?? a.ctx.prices.mainCountry, a.category);
      if (price === null) unpriced += a.messages;
      else {
        const micros = a.messages * price;
        row.micros += micros;
        row.byGroup[groupOf(a.category)] += micros;
      }
    } else if (isFreeType(a.pricingType)) row.freeMessages += a.messages;
    if (target.userId !== undefined && row.userId === undefined) row.userId = target.userId;
    rows.set(target.key, row);
  }

  const sorted = [...rows.values()]
    .map(r => ({ ...r, estimatedMicros: Math.round(r.micros), byGroup: Object.fromEntries(Object.entries(r.byGroup).map(([g, v]) => [g, Math.round(v)])) as Record<CostGroup, number> }))
    .sort((a, b) => b.estimatedMicros - a.estimatedMicros || b.billedMessages - a.billedMessages || a.key.localeCompare(b.key))
    .slice(0, MAX_ROWS);

  await nameRows(tenantId, q.by, sorted);
  return { ...empty, unpricedMessages: unpriced, rows: sorted.map(({ micros: _micros, ...r }) => r) };
}

/** Nomes de atendente, campanha, disparo e contato: sempre da empresa pedida (o mesmo id em outra empresa nunca empresta o nome). */
async function nameRows(tenantId: number, by: BreakdownBy, rows: (BreakdownRow & { micros: number })[]): Promise<void> {
  const idsOf = (prefix: string): number[] => rows.filter(r => r.key.startsWith(`${prefix}:`)).map(r => Number(r.key.slice(prefix.length + 1)));
  if (by === "user") {
    const names = new Map((await User.findAll({ where: { tenantId, id: idsOf("user") }, attributes: ["id", "name"] })).map(u => [u.id, u.name]));
    for (const r of rows) if (r.userId) r.label = names.get(r.userId) ?? "";
  } else if (by === "campaign") {
    const campaigns = new Map((await Campaign.findAll({ where: { tenantId, id: idsOf("campaign") }, attributes: ["id", "name"] })).map(c => [c.id, c.name]));
    const dispatches = new Map((await BulkDispatch.findAll({ where: { tenantId, id: idsOf("bulk") }, attributes: ["id", "templateName", "message"] })).map(d => [d.id, d.templateName || (d.message ?? "").trim().slice(0, 40)]));
    for (const r of rows) {
      const id = Number(r.key.split(":")[1]);
      r.label = (r.key.startsWith("campaign:") ? campaigns.get(id) : dispatches.get(id)) || `#${id}`;
    }
  } else {
    const tickets = await Ticket.findAll({ where: { tenantId, id: idsOf("ticket") }, attributes: ["id", "contactId", "userId"] });
    const contacts = new Map((await Contact.findAll({ where: { tenantId, id: tickets.map(t => t.contactId) }, attributes: ["id", "name"] })).map(c => [c.id, c.name]));
    const users = new Map((await User.findAll({ where: { tenantId, id: [...new Set([...tickets.map(t => t.userId), ...rows.map(r => r.userId)].filter((id): id is number => !!id))] }, attributes: ["id", "name"] })).map(u => [u.id, u.name]));
    const byId = new Map(tickets.map(t => [t.id, t]));
    for (const r of rows) {
      const t = byId.get(r.ticketId as number);
      if (t) r.contactName = contacts.get(t.contactId) ?? "";
      const attendant = r.userId ?? t?.userId ?? null;
      r.userId = attendant;
      r.label = attendant ? users.get(attendant) ?? "" : "";
    }
  }
}
