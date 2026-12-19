// Custos da Meta (T11, §9): o detalhe ESTIMADO por atendente, campanha e atendimento. Só avisos entregues `regular` valem (valor =
// mensagens × preço derivado); a atribuição vem do job `attribute`. No máximo 50 linhas, por gasto; o detalhe é guardado por 100 dias.
import { describe, expect, it } from "vitest";
import Campaign from "../../src/models/Campaign";
import BulkDispatch from "../../src/models/BulkDispatch";
import { costBreakdown } from "../../src/services/MetaCostServices/breakdown";
import { createContact, createTicket, createUser } from "../helpers/factories";
import { company, type Notice } from "./costFixtures";

const NOW = new Date("2026-12-11T15:00:00Z");
const AT = "2026-12-05T13:00:00Z";
const reg = (n: number, over: Partial<Notice> = {}): Notice[] => Array.from({ length: n }, () => ({ at: AT, ...over }));

/** Uma empresa com preço derivado de R$ 0,10 por mensagem de marketing no Brasil. */
async function priced() {
  const c = await company();
  await c.rows([{ day: "2026-12-01", volume: 10, costMicros: 1_000_000 }]);
  return c;
}

describe("costBreakdown: por atendente", () => {
  it("por atendente, automação e sem atribuição, tudo estimado pelo preço derivado", async () => {
    const c = await priced();
    const ana = await createUser(c.tenant.id, { name: "Ana" });
    const bia = await createUser(c.tenant.id, { name: "Bia" });
    await c.notices([
      ...reg(5, { origin: "ticket", userId: ana.id }),
      ...reg(2, { origin: "ticket", userId: bia.id }),
      ...reg(3, { origin: "automation" }),
      ...reg(4, { origin: "unknown" }),
      ...reg(1, { origin: "ticket", userId: ana.id, pricingType: "free_customer_service", category: "service" }),
      ...reg(1, { origin: "ticket", userId: ana.id, delivered: false }) // não entregue: não conta
    ]);
    const r = await costBreakdown(c.tenant.id, { month: "2026-12", by: "user" }, NOW);
    expect(r).toMatchObject({ month: "2026-12", currency: "BRL", by: "user", retained: true, unpricedMessages: 0 });
    expect(r.rows.map(x => [x.key, x.label, x.billedMessages, x.freeMessages, x.estimatedMicros])).toEqual([
      [`user:${ana.id}`, "Ana", 5, 1, 500_000],
      ["unknown", "", 4, 0, 400_000],
      ["automation", "", 3, 0, 300_000],
      [`user:${bia.id}`, "Bia", 2, 0, 200_000]
    ]);
    expect(r.rows[0]).toMatchObject({ userId: ana.id });
    expect(r.rows[0].byGroup.marketing).toBe(500_000);
  });

  it("campanha, disparo e trabalho em grupo sem atendente vão para Automação", async () => {
    const c = await priced();
    await c.notices([...reg(2, { origin: "campaign", campaignId: 1 }), ...reg(1, { origin: "bulk", bulkDispatchId: 1 }), ...reg(1, { origin: "group" })]);
    const r = await costBreakdown(c.tenant.id, { month: "2026-12", by: "user" }, NOW);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ key: "automation", billedMessages: 4, estimatedMicros: 400_000 });
  });

  it("sem preço conhecido, só a contagem e a conta das mensagens sem preço", async () => {
    const c = await priced();
    const ana = await createUser(c.tenant.id, { name: "Ana" });
    await c.notices([...reg(2, { origin: "ticket", userId: ana.id }), ...reg(3, { origin: "ticket", userId: ana.id, category: "utility" })]);
    const r = await costBreakdown(c.tenant.id, { month: "2026-12", by: "user" }, NOW);
    expect(r.unpricedMessages).toBe(3);
    expect(r.rows[0]).toMatchObject({ billedMessages: 5, estimatedMicros: 200_000 });
  });
});

describe("costBreakdown: por campanha e por disparo", () => {
  it("por campanha e por disparo, com o nome", async () => {
    const c = await priced();
    const camp = (await Campaign.create({ name: "Black Friday", start: new Date(), status: "finished", message1: "x", message2: "", message3: "", tenantId: c.tenant.id, delay: 1 } as never)) as Campaign;
    const bulk = (await BulkDispatch.create({ dispatchType: "template", templateName: "promo_natal", status: "completed", whatsappId: c.w.id, tenantId: c.tenant.id, totalMessages: 1 } as never)) as BulkDispatch;
    await c.notices([...reg(6, { origin: "campaign", campaignId: camp.id }), ...reg(2, { origin: "bulk", bulkDispatchId: bulk.id }), ...reg(9, { origin: "ticket", userId: 1 })]);
    const r = await costBreakdown(c.tenant.id, { month: "2026-12", by: "campaign" }, NOW);
    expect(r.rows.map(x => [x.key, x.label, x.billedMessages, x.estimatedMicros])).toEqual([
      [`campaign:${camp.id}`, "Black Friday", 6, 600_000],
      [`bulk:${bulk.id}`, "promo_natal", 2, 200_000]
    ]);
  });

  it("campanha de outra empresa com o mesmo id não empresta o nome", async () => {
    const a = await priced();
    const b = await priced();
    const theirs = (await Campaign.create({ name: "Segredo da B", start: new Date(), status: "finished", message1: "x", message2: "", message3: "", tenantId: b.tenant.id, delay: 1 } as never)) as Campaign;
    await a.notices(reg(1, { origin: "campaign", campaignId: theirs.id }));
    const r = await costBreakdown(a.tenant.id, { month: "2026-12", by: "campaign" }, NOW);
    expect(JSON.stringify(r)).not.toContain("Segredo da B");
    expect(r.rows[0].label).toBe(`#${theirs.id}`);
  });
});

describe("costBreakdown: por atendimento", () => {
  it("por atendimento: o nome do contato e do atendente, limitado a 50 e ordenado por gasto", async () => {
    const c = await priced();
    const ana = await createUser(c.tenant.id, { name: "Ana" });
    const contact = await createContact(c.tenant.id, { name: "Maria Cliente" });
    const ticket = await createTicket(c.tenant.id, { contactId: contact.id, whatsappId: c.w.id, status: "open", userId: ana.id });
    // 55 atendimentos: o real tem o maior gasto; os outros (ids de teste) valem de 1 a 54 mensagens
    await c.notices(reg(100, { origin: "ticket", userId: ana.id, ticketId: ticket.id }));
    for (let i = 1; i <= 54; i += 1) await c.notices(reg(i, { origin: "ticket", userId: ana.id, ticketId: 900_000 + i }));
    const r = await costBreakdown(c.tenant.id, { month: "2026-12", by: "ticket" }, NOW);
    expect(r.rows).toHaveLength(50);
    expect(r.rows[0]).toMatchObject({ key: `ticket:${ticket.id}`, ticketId: ticket.id, contactName: "Maria Cliente", label: "Ana", userId: ana.id, billedMessages: 100, estimatedMicros: 10_000_000 });
    expect(r.rows[1]).toMatchObject({ ticketId: 900_054, billedMessages: 54 });
    const spends = r.rows.map(x => x.estimatedMicros);
    expect(spends).toEqual([...spends].sort((a, b) => b - a));
  });
});

describe("costBreakdown: o resto", () => {
  it("retained false quando o mês começa antes dos 100 dias", async () => {
    const c = await priced();
    expect((await costBreakdown(c.tenant.id, { month: "2026-12", by: "user" }, NOW)).retained).toBe(true);
    expect((await costBreakdown(c.tenant.id, { month: "2026-09", by: "user" }, NOW)).retained).toBe(false);
    expect((await costBreakdown(c.tenant.id, { month: "2026-10", by: "user" }, NOW)).retained).toBe(true);
  });

  it("duas moedas nunca se somam: o detalhe é de uma só, a pedida ou a de maior gasto", async () => {
    const c = await priced();
    const usd = await company({ tenantId: c.tenant.id, currency: "USD" });
    await usd.rows([{ day: "2026-12-01", country: "US", volume: 10, costMicros: 5_000_000 }]);
    await c.notices(reg(2, { origin: "automation" }));
    await usd.notices(reg(3, { origin: "automation", country: "US" }));
    const brl = await costBreakdown(c.tenant.id, { month: "2026-12", currency: "BRL", by: "user" }, NOW);
    const dol = await costBreakdown(c.tenant.id, { month: "2026-12", currency: "USD", by: "user" }, NOW);
    expect(brl).toMatchObject({ currency: "BRL" });
    expect(brl.rows[0]).toMatchObject({ billedMessages: 2, estimatedMicros: 200_000 });
    expect(dol).toMatchObject({ currency: "USD" });
    expect(dol.rows[0]).toMatchObject({ billedMessages: 3, estimatedMicros: 1_500_000 });
  });

  it("empresa A não vê o detalhe da B", async () => {
    const a = await priced();
    const b = await priced();
    const ana = await createUser(b.tenant.id, { name: "Ana da B" });
    await b.notices(reg(5, { origin: "ticket", userId: ana.id }));
    const r = await costBreakdown(a.tenant.id, { month: "2026-12", by: "user" }, NOW);
    expect(r.rows).toEqual([]);
    expect(JSON.stringify(r)).not.toContain("Ana da B");
  });

  it("sem nenhum dado: moeda nula e nenhuma linha", async () => {
    const c = await company();
    const r = await costBreakdown(c.tenant.id, { month: "2026-12", by: "ticket" }, NOW);
    expect(r).toMatchObject({ currency: null, rows: [], unpricedMessages: 0 });
  });
});
