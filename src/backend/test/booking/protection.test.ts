import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as redisLib from "../../src/libs/redis";
import { getRedis } from "../../src/libs/redis";
import BookingPage from "../../src/models/BookingPage";
import ScheduleAppointment from "../../src/models/ScheduleAppointment";
import sequelize from "../../src/database";
import {
  DEFAULT_DAILY_CAP,
  DEFAULT_MIN_FILL_SECONDS,
  MISS_LIMIT_PER_MINUTE,
  OPEN_TOKEN_TTL_MS,
  PHONE_LIMIT_PER_DAY,
  READ_LIMIT_PER_MINUTE,
  WRITE_LIMIT_PER_HOUR,
  allowRead,
  allowWrite,
  checkOpenToken,
  isBlockedByMisses,
  issueOpenToken,
  pageBookingsInDay,
  phoneBookingsInDay,
  recordMiss,
  takeMessageBudget
} from "../../src/services/BookingServices/protection";
import { resetRedisBreaker } from "../../src/services/BookingServices/redis";
import { createTenant } from "../helpers/factories";

let seq = 0;
const ip = () => `198.51.100.${(seq += 1)}`;
let pageSeq = 100000;
const pid = () => (pageSeq += 1);
const wKey = (page: number, addr: string) => `booking:wl:${page}:${addr}`;
const rKey = (page: number, addr: string) => `booking:rl:${page}:${addr}`;

beforeEach(() => resetRedisBreaker());
afterEach(() => vi.restoreAllMocks());

describe("limites do agendamento público (10B, T7)", () => {
  it("os tetos são 30 por hora, 600 por minuto, 20 erros por minuto, 3 por telefone e 300 por página", () => {
    expect([WRITE_LIMIT_PER_HOUR, READ_LIMIT_PER_MINUTE, MISS_LIMIT_PER_MINUTE, PHONE_LIMIT_PER_DAY, DEFAULT_DAILY_CAP, DEFAULT_MIN_FILL_SECONDS, OPEN_TOKEN_TTL_MS]).toEqual([30, 600, 20, 3, 300, 3, 21_600_000]);
  });

  it("contador atômico e com TTL", async () => {
    const addr = ip();
    const page = pid();
    for (let i = 0; i < 5; i += 1) expect(await allowWrite(addr, page)).toBe(true);
    expect(await getRedis().get(wKey(page, addr))).toBe("5");
    const ttl = await getRedis().pttl(wKey(page, addr));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(3_600_000);
    expect(await allowRead(addr, page)).toBe(true);
    const rttl = await getRedis().pttl(rKey(page, addr));
    expect(rttl).toBeGreaterThan(0);
    expect(rttl).toBeLessThanOrEqual(60_000);
  });

  it("50 chamadas concorrentes contam exatamente 50", async () => {
    const addr = ip();
    const page = pid();
    const results = await Promise.all(Array.from({ length: 50 }, () => allowRead(addr, page)));
    expect(results.every(Boolean)).toBe(true);
    expect(await getRedis().get(rKey(page, addr))).toBe("50");
  });

  it("chave que apareceu sem TTL ganha TTL na próxima chamada", async () => {
    const addr = ip();
    const page = pid();
    await getRedis().set(wKey(page, addr), "7");
    expect(await getRedis().pttl(wKey(page, addr))).toBe(-1);
    expect(await allowWrite(addr, page)).toBe(true);
    expect(await getRedis().get(wKey(page, addr))).toBe("8");
    expect(await getRedis().pttl(wKey(page, addr))).toBeGreaterThan(0);
  });

  it("IPv6 conta por /64: o prefixo inteiro divide o mesmo limite, outra /64 não, e IPv4 e IPv4-mapeado seguem pelo endereço inteiro", async () => {
    const page = pid();
    for (let i = 0; i < 30; i += 1) expect(await allowWrite(`2001:db8:1:2::${i + 1}`, page)).toBe(true);
    // mesmo /64 com outro final, outra grafia do mesmo prefixo e zona: tudo no mesmo balde
    expect(await allowWrite("2001:db8:1:2:ffff:aaaa:bbbb:cccc", page)).toBe(false);
    expect(await allowWrite("2001:0DB8:0001:0002:0:0:0:9", page)).toBe(false);
    expect(await allowWrite("2001:db8:1:2::1%eth0", page)).toBe(false);
    expect(await getRedis().get(wKey(page, "2001:db8:1:2::/64"))).toBe("33");
    // outra /64 e outro prefixo curto não são afetados
    expect(await allowWrite("2001:db8:1:3::1", page)).toBe(true);
    expect(await allowWrite("2001:db8:2:2::1", page)).toBe(true);
    // IPv4 e IPv4-mapeado: um endereço, um balde
    const v4 = ip();
    for (let i = 0; i < 30; i += 1) expect(await allowWrite(v4, page)).toBe(true);
    expect(await allowWrite(v4, page)).toBe(false);
    expect(await allowWrite(`198.51.100.${(seq += 1)}`, page)).toBe(true);
    for (let i = 0; i < 31; i += 1) await allowWrite(`::ffff:${v4}`, page);
    expect(await getRedis().get(wKey(page, `::ffff:${v4}`))).toBe("31");
    expect(await allowWrite(`::ffff:198.51.100.${(seq += 1)}`, page)).toBe(true);
    // erros (404) e leituras usam o mesmo agrupamento
    for (let i = 0; i < MISS_LIMIT_PER_MINUTE; i += 1) await recordMiss(`2001:db8:9:9::${i + 1}`);
    expect(await isBlockedByMisses("2001:db8:9:9:1:2:3:4")).toBe(true);
    expect(await isBlockedByMisses("2001:db8:9:8::1")).toBe(false);
    expect(await allowRead("2001:db8:7:7::1", page)).toBe(true);
    expect(await getRedis().get(rKey(page, "2001:db8:7:7::/64"))).toBe("1");
  });

  it("a 31ª gravação do mesmo IP e página é recusada e outra página do mesmo IP não", async () => {
    const addr = ip();
    const page = pid();
    let allowed = 0;
    for (let i = 0; i < 30; i += 1) if (await allowWrite(addr, page)) allowed += 1;
    expect(allowed).toBe(30);
    expect(await allowWrite(addr, page)).toBe(false);
    expect(await allowWrite(addr, pid())).toBe(true);
    expect(await allowWrite(ip(), page)).toBe(true);
  });

  it("a 601ª leitura do minuto é recusada", async () => {
    const addr = ip();
    const page = pid();
    let allowed = 0;
    for (let i = 0; i < 600; i += 1) if (await allowRead(addr, page)) allowed += 1;
    expect(allowed).toBe(600);
    expect(await allowRead(addr, page)).toBe(false);
    expect(await allowRead(addr, pid())).toBe(true);
  });

  it("isBlockedByMisses vira true depois de 20 erros, sem incrementar nada e com chave própria do booking", async () => {
    const addr = ip();
    for (let i = 0; i < 19; i += 1) await recordMiss(addr);
    expect(await isBlockedByMisses(addr)).toBe(false);
    await recordMiss(addr);
    expect(await isBlockedByMisses(addr)).toBe(true);
    expect(await getRedis().pttl(`booking:miss:${addr}`)).toBeGreaterThan(0);
    expect(await getRedis().exists(`liveicon:miss:${addr}`)).toBe(0);
    const other = ip();
    for (let i = 0; i < 5; i += 1) await isBlockedByMisses(other);
    expect(await getRedis().exists(`booking:miss:${other}`)).toBe(0);
  });

  it("sem IP o contador usa uma chave própria em vez de quebrar", async () => {
    expect(await allowWrite(undefined, pid())).toBe(true);
    await recordMiss(undefined);
    expect(await isBlockedByMisses(undefined)).toBe(false);
  });

  it("Redis fora não trava: allowWrite e allowRead são true, o bloqueio é false e a verba de mensagens é false", async () => {
    vi.spyOn(redisLib, "getRedis").mockImplementation(() => {
      throw new Error("redis fora");
    });
    expect(await allowWrite(ip(), pid())).toBe(true);
    resetRedisBreaker();
    expect(await allowRead(ip(), pid())).toBe(true);
    resetRedisBreaker();
    expect(await isBlockedByMisses(ip())).toBe(false);
    resetRedisBreaker();
    await expect(recordMiss(ip())).resolves.toBeUndefined();
    resetRedisBreaker();
    expect(await takeMessageBudget(1, 200)).toBe(false);
  });
});

describe("token de abertura", () => {
  const T0 = new Date("2027-06-01T12:00:00Z");
  const after = (ms: number) => new Date(T0.getTime() + ms);

  it("ok depois de 3 s e too_fast antes", () => {
    const token = issueOpenToken("minha-loja", T0);
    expect(token).toMatch(/^[0-9a-z]+\.[0-9a-f]{32}$/);
    expect(checkOpenToken("minha-loja", token, 3, after(2900))).toBe("too_fast");
    expect(checkOpenToken("minha-loja", token, 3, after(3000))).toBe("ok");
    expect(checkOpenToken("minha-loja", token, 3, after(60_000))).toBe("ok");
  });

  it("com minFillSeconds 0 vale na hora", () => {
    const token = issueOpenToken("minha-loja", T0);
    expect(checkOpenToken("minha-loja", token, 0, T0)).toBe("ok");
  });

  it("expired depois de 6 h", () => {
    const token = issueOpenToken("minha-loja", T0);
    expect(checkOpenToken("minha-loja", token, 3, after(OPEN_TOKEN_TTL_MS))).toBe("ok");
    expect(checkOpenToken("minha-loja", token, 3, after(OPEN_TOKEN_TTL_MS + 1))).toBe("expired");
  });

  it("invalid para outro endereço, texto adulterado, vazio e não string", () => {
    const token = issueOpenToken("minha-loja", T0);
    const [stamp, mac] = token.split(".");
    const flipped = `${mac.slice(0, -1)}${mac.endsWith("0") ? "1" : "0"}`;
    const later = (parseInt(stamp, 36) + 10_000).toString(36);
    for (const bad of [`${stamp}.${flipped}`, `${later}.${mac}`, stamp, `${stamp}.`, `.${mac}`, `${stamp}.${mac}.x`, "", " ", "abc", `${stamp}.${mac.toUpperCase()}`]) {
      expect(checkOpenToken("minha-loja", bad, 3, after(5000)), bad).toBe("invalid");
    }
    expect(checkOpenToken("outra-loja", token, 3, after(5000))).toBe("invalid");
    for (const bad of [undefined, null, 5, {}, [], ["a.b"]]) expect(checkOpenToken("minha-loja", bad, 3, after(5000))).toBe("invalid");
  });

  it("o token não é o mesmo em instantes diferentes e é por endereço", () => {
    expect(issueOpenToken("a-loja", T0)).not.toBe(issueOpenToken("b-loja", T0));
    expect(issueOpenToken("a-loja", T0)).not.toBe(issueOpenToken("a-loja", after(1000)));
    expect(issueOpenToken("a-loja", T0)).toBe(issueOpenToken("a-loja", T0));
  });
});

describe("contagens no banco (D6)", () => {
  async function scene() {
    const tenant = await createTenant();
    const page = await BookingPage.create({ tenantId: tenant.id, slug: `pr-${Date.now().toString(36)}-${(seq += 1)}`, title: "Loja" } as never);
    const other = await BookingPage.create({ tenantId: tenant.id, slug: `pr-${Date.now().toString(36)}-${(seq += 1)}`, title: "Outra" } as never);
    return { tenant, page, other };
  }
  const row = (tenantId: number, pageId: number, o: Record<string, unknown> = {}) =>
    ScheduleAppointment.create({ tenantId, title: "Consulta", startAt: new Date("2027-06-15T13:00:00Z"), source: "public", bookingPageId: pageId, contactPhone: "5511999990001", status: "confirmed", ...o } as never);
  const NOW = new Date();

  it("phoneBookingsInDay conta também as canceladas e só desta página", async () => {
    const s = await scene();
    await row(s.tenant.id, s.page.id);
    await row(s.tenant.id, s.page.id, { status: "cancelled" });
    await row(s.tenant.id, s.other.id);
    await row(s.tenant.id, s.page.id, { contactPhone: "5511999990002" });
    await row(s.tenant.id, s.page.id, { source: "manual" });
    expect(await phoneBookingsInDay(s.tenant.id, s.page.id, "5511999990001", NOW)).toBe(2);
    expect(await phoneBookingsInDay(s.tenant.id, s.other.id, "5511999990001", NOW)).toBe(1);
    expect(await phoneBookingsInDay(s.tenant.id, s.page.id, "5511000000000", NOW)).toBe(0);
  });

  it("phoneBookingsInDay conta as variantes do 9º dígito como o mesmo número", async () => {
    const s = await scene();
    await row(s.tenant.id, s.page.id, { contactPhone: "551199990001" });
    await row(s.tenant.id, s.page.id, { contactPhone: "5511999990001" });
    expect(await phoneBookingsInDay(s.tenant.id, s.page.id, "5511999990001", NOW)).toBe(2);
    expect(await phoneBookingsInDay(s.tenant.id, s.page.id, "551199990001", NOW)).toBe(2);
  });

  it("pageBookingsInDay conta só as últimas 24 h e só da empresa e da página", async () => {
    const s = await scene();
    const other = await createTenant();
    const otherPage = await BookingPage.create({ tenantId: other.id, slug: `pr-${Date.now().toString(36)}-${(seq += 1)}`, title: "Alheia" } as never);
    const old = await row(s.tenant.id, s.page.id);
    await ScheduleAppointment.update({ createdAt: new Date(NOW.getTime() - 25 * 3_600_000) } as never, { where: { id: old.id, tenantId: s.tenant.id }, silent: true });
    const edge = await row(s.tenant.id, s.page.id);
    await ScheduleAppointment.update({ createdAt: new Date(NOW.getTime() - 23 * 3_600_000) } as never, { where: { id: edge.id, tenantId: s.tenant.id }, silent: true });
    await row(s.tenant.id, s.page.id);
    await row(s.tenant.id, s.page.id, { status: "cancelled" });
    await row(s.tenant.id, s.other.id);
    await row(other.id, otherPage.id);
    expect(await pageBookingsInDay(s.tenant.id, s.page.id, NOW)).toBe(3);
    expect(await pageBookingsInDay(other.id, s.page.id, NOW)).toBe(0);
  });

  it("as contagens leem dentro da transação recebida", async () => {
    const s = await scene();
    await sequelize.transaction(async transaction => {
      await ScheduleAppointment.create({ tenantId: s.tenant.id, title: "Dentro", startAt: new Date("2027-06-15T13:00:00Z"), source: "public", bookingPageId: s.page.id, contactPhone: "5511999990009" } as never, { transaction });
      expect(await pageBookingsInDay(s.tenant.id, s.page.id, NOW)).toBe(0);
      expect(await pageBookingsInDay(s.tenant.id, s.page.id, NOW, transaction)).toBe(1);
      expect(await phoneBookingsInDay(s.tenant.id, s.page.id, "5511999990009", NOW, transaction)).toBe(1);
    });
  });
});

describe("teto diário de mensagens automáticas", () => {
  let tenantSeq = 500000;
  const tid = () => (tenantSeq += 1);
  const key = (t: number) => `booking:msg:${t}`;

  it("200 passam e a 201ª não; o contador some em 24 h", async () => {
    const t = tid();
    let ok = 0;
    for (let i = 0; i < 200; i += 1) if (await takeMessageBudget(t, 200)) ok += 1;
    expect(ok).toBe(200);
    expect(await takeMessageBudget(t, 200)).toBe(false);
    const ttl = await getRedis().pttl(key(t));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(86_400_000);
  });

  it("cap 0 recusa sem tocar no Redis, e o teto vale para a empresa", async () => {
    const t = tid();
    expect(await takeMessageBudget(t, 0)).toBe(false);
    expect(await getRedis().exists(key(t))).toBe(0);
    expect(await takeMessageBudget(t, 1)).toBe(true);
    expect(await takeMessageBudget(t, 1)).toBe(false);
  });

  it("empresas diferentes não se misturam e 50 pedidos concorrentes respeitam o teto", async () => {
    const a = tid();
    const b = tid();
    const results = await Promise.all(Array.from({ length: 50 }, () => takeMessageBudget(a, 10)));
    expect(results.filter(Boolean)).toHaveLength(10);
    expect(await takeMessageBudget(b, 10)).toBe(true);
  });
});
