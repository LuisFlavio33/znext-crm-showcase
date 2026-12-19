import { afterAll, beforeAll, describe, expect, it } from "vitest";
import AppError from "../../src/errors/AppError";
import Gallery from "../../src/models/Gallery";
import { designImageIds, designLinks, EMAIL_KINDS, EMAIL_TONES, NEUTRAL_BRAND, resolveEmailTemplateRequest } from "../../src/services/CopilotServices/emailTemplateRequest";
import { updateEmailBrand } from "../../src/services/EmailServices/brand";
import { systemAuditContext } from "../../src/services/AuditServices/audit";
import type { EmailDesign } from "../../src/services/EmailServices/render";
import { startFakeOpenAi, type FakeOpenAi } from "../ai/fakeOpenAi";
import { emailAiScene } from "./emailAiScene";

let ai: FakeOpenAi;
beforeAll(async () => {
  ai = await startFakeOpenAi();
});
afterAll(async () => {
  await ai.close();
});

const MB = 1024 * 1024;
const style = { background: "#f4f4f4", width: 600 };
const design = (blocks: unknown[]) => ({ blocks, style }) as unknown as EmailDesign;
const resolve = (s: { admin: { id: number }; tenant: { id: number } }, input: Record<string, unknown>) => resolveEmailTemplateRequest({ userId: s.admin.id, tenantId: s.tenant.id }, input);
const fails = async (s: Parameters<typeof resolve>[0], input: Record<string, unknown>) => {
  try {
    await resolve(s, input);
  } catch (e) {
    return e as AppError;
  }
  return null;
};
const expectFail = async (s: Parameters<typeof resolve>[0], input: Record<string, unknown>, status: number, code: string) => {
  const err = await fails(s, input);
  expect(err, JSON.stringify(input).slice(0, 120)).toBeInstanceOf(AppError);
  expect({ status: err?.statusCode, code: err?.message }, JSON.stringify(input).slice(0, 120)).toEqual({ status, code });
};

describe("pedido do gerador de modelo (6E-2, T4)", () => {
  it("padrões", async () => {
    const s = await emailAiScene(ai);
    const req = await resolve(s, { objective: "Promoção de verão" });
    expect(req).toMatchObject({ objective: "Promoção de verão", instruction: null, kind: null, tone: "friendly", language: "pt", useBrand: true, current: null });
    expect(req.images.size).toBe(0);
    expect(req.logoImage).toBeNull();
    expect(req.allowedUrls.size).toBe(0);
    expect(req.linkLines).toEqual([]);
    expect(EMAIL_KINDS).toEqual(["promotion", "news", "notice", "reactivation", "welcome"]);
    expect(EMAIL_TONES).toEqual(["friendly", "formal", "direct"]);
    // idioma da empresa; valor fora da lista cai em pt; o do pedido vence
    const es = await emailAiScene(ai, { language: "es" });
    expect((await resolve(es, { objective: "x" })).language).toBe("es");
    expect((await resolve(es, { objective: "x", language: "en" })).language).toBe("en");
    await es.setLanguage("xx");
    expect((await resolve(es, { objective: "x" })).language).toBe("pt");
    // só os endereços da marca
    await s.setBrand({ siteUrl: "https://acme.test", links: [{ label: "Instagram", url: "https://instagram.com/acme" }] });
    expect([...(await resolve(s, { objective: "x" })).allowedUrls].sort()).toEqual(["https://acme.test/", "https://instagram.com/acme"]);
  });

  it("limites do pedido", async () => {
    const s = await emailAiScene(ai);
    const img = await s.image();
    const bad: Record<string, unknown>[] = [
      {},
      { objective: "" },
      { objective: "   \n " },
      { objective: "x".repeat(1501) },
      { objective: 5 },
      { objective: "x", kind: "x" },
      { objective: "x", tone: "agressivo" },
      { objective: "x", language: "xx" },
      { objective: "x", useBrand: "sim" },
      { objective: "x", imageIds: Array.from({ length: 13 }, (_, i) => i + 1) },
      { objective: "x", imageIds: ["a"] },
      { objective: "x", imageIds: [-1] },
      { objective: "x", imageIds: [1.5] },
      { objective: "x", imageIds: "1" },
      { objective: "x", links: Array.from({ length: 9 }, (_, i) => ({ label: `L${i}`, url: `https://a${i}.test` })) },
      { objective: "x", links: [{ label: "x".repeat(41), url: "https://a.test" }] },
      { objective: "x", links: [{ label: "a", url: "http://x.com" }] },
      { objective: "x", links: [{ label: "a", url: "javascript:x" }] },
      { objective: "x", links: [{ label: "a", url: "//x.com" }] },
      { objective: "x", links: [{ label: "a", url: "x.com" }] },
      { objective: "x", links: [{ label: "a", url: " " }] },
      { objective: "x", links: [{ label: "a" }] },
      { objective: "x", links: ["https://a.test"] },
      { objective: "x", links: "https://a.test" }
    ];
    for (const body of bad) await expectFail(s, body, 400, "ERR_INVALID_VALUE");
    // passam
    expect((await resolve(s, { objective: "x".repeat(1500) })).objective).toHaveLength(1500);
    expect((await resolve(s, { objective: "x", imageIds: Array(13).fill(img.id) })).images.size).toBe(1);
    const links = await resolve(s, { objective: "x", links: [{ label: "Fale", url: "mailto:a@b.co" }, { label: "Ligue", url: "tel:+5511999990000" }, { label: "", url: "https://ok.test/a" }, { label: Array(41).join("a"), url: "https://ok.test/b" }] });
    expect(links.linkLines.map(l => l.url)).toEqual(["mailto:a@b.co", "tel:+5511999990000", "https://ok.test/a", "https://ok.test/b"]);
    expect(links.linkLines.map(l => l.label)).toEqual(["Fale", "Ligue", null, "a".repeat(40)]);
    expect((await resolve(s, { objective: "x", kind: null, tone: null, language: null, useBrand: undefined, imageIds: null, links: null })).tone).toBe("friendly");
  });

  it("imagem só da própria empresa e só raster", async () => {
    const s = await emailAiScene(ai);
    const mine = await s.image("foto.png");
    const other = await s.other.image();
    await expectFail(s, { objective: "x", imageIds: [other.id] }, 404, "ERR_GALLERY_NOT_FOUND");
    await expectFail(s, { objective: "x", imageIds: [mine.id, 987654] }, 404, "ERR_GALLERY_NOT_FOUND");
    for (const [mimeType, fileType] of [["image/webp", "image"], ["image/svg+xml", "image"], ["application/pdf", "pdf"]] as const) {
      const g = await s.image(`x-${fileType}.png`);
      await Gallery.update({ mimeType, fileType }, { where: { id: g.id } });
      await expectFail(s, { objective: "x", imageIds: [g.id] }, 400, "ERR_EMAIL_INVALID");
    }
    const gif = await s.image("a.gif");
    await Gallery.update({ mimeType: "image/gif" }, { where: { id: gif.id } });
    const req = await resolve(s, { objective: "x", imageIds: [mine.id, gif.id] });
    expect([...req.images.keys()]).toEqual([mine.id, gif.id]);
    expect(req.images.get(mine.id)).toEqual({ fileSize: Number((await Gallery.findByPk(mine.id))!.fileSize), mimeType: "image/png", originalName: "foto.png" });
    expect(req.logoImage).toBeNull();
  });

  it("soma de imagens", async () => {
    const s = await emailAiScene(ai);
    const a = await s.image("a.png");
    const b = await s.image("b.png");
    await Gallery.update({ fileSize: 3 * MB }, { where: { id: a.id } });
    await Gallery.update({ fileSize: 2 * MB + 1 }, { where: { id: b.id } });
    await expectFail(s, { objective: "x", imageIds: [a.id, b.id] }, 400, "ERR_EMAIL_IMAGES_TOO_LARGE");
    await Gallery.update({ fileSize: 2 * MB }, { where: { id: b.id } });
    expect((await resolve(s, { objective: "x", imageIds: [a.id, b.id] })).images.size).toBe(2);
    // o logo da marca conta na soma
    const logo = await s.logo();
    await Gallery.update({ fileSize: 1 }, { where: { id: logo.id } });
    await expectFail(s, { objective: "x", imageIds: [a.id, b.id] }, 400, "ERR_EMAIL_IMAGES_TOO_LARGE");
    expect((await resolve(s, { objective: "x", imageIds: [a.id, b.id], useBrand: false })).images.size).toBe(2);
    // a mesma imagem pedida e usada como logo conta uma vez
    await Gallery.update({ fileSize: 5 * MB }, { where: { id: logo.id } });
    expect((await resolve(s, { objective: "x", imageIds: [logo.id] })).images.size).toBe(1);
  });

  it("endereços permitidos (D7)", async () => {
    const s = await emailAiScene(ai);
    await s.setBrand({ companyName: "Acme", siteUrl: "https://acme.test", footerText: "Veja https://rodape.test/x", links: [{ label: "Instagram", url: "https://instagram.com/acme" }] });
    const current = design([
      { type: "heading", text: "Olá" },
      { type: "text", text: "Veja [a oferta](https://acme.test/oferta) e também https://solto.test/x e [velho](http://velho.test/a)" },
      { type: "button", label: "Comprar", url: "https://loja.test/comprar" },
      { type: "columns", count: 2, cells: [[{ type: "card", title: "Produto", buttonLabel: "Ver", url: "https://loja.test/produto", text: "[detalhes](https://loja.test/detalhes)" }], [{ type: "image", galleryId: 1, url: "https://loja.test/img" }]] },
      { type: "footer", text: "Siga [a gente](https://rede.test/acme)", links: [{ label: "Site", url: "https://acme.test/" }, { label: "Fale", url: "mailto:oi@acme.test" }] }
    ]);
    const req = await resolve(s, {
      objective: "Divulgar https://acme.test/promo.",
      instruction: "Troque o botão para https://novo.test/p",
      current,
      links: [{ label: "Oferta", url: "https://acme.test/oferta" }, { label: "Duplicado", url: "https://ACME.test/oferta#x" }]
    });
    expect(req.linkLines).toEqual([
      { label: "Oferta", url: "https://acme.test/oferta" },
      { label: "Acme", url: "https://acme.test/" },
      { label: "Instagram", url: "https://instagram.com/acme" },
      { label: null, url: "https://acme.test/promo" },
      { label: null, url: "https://novo.test/p" },
      { label: null, url: "https://loja.test/comprar" },
      { label: null, url: "https://loja.test/produto" },
      { label: null, url: "https://loja.test/detalhes" },
      { label: null, url: "https://loja.test/img" },
      { label: null, url: "https://rede.test/acme" },
      { label: null, url: "mailto:oi@acme.test" }
    ]);
    expect([...req.allowedUrls]).toEqual(req.linkLines.map(l => l.url));
    // não valem: texto do rodapé da marca, URL solta no texto do projeto atual e http://
    for (const nope of ["https://rodape.test/x", "https://solto.test/x", "http://velho.test/a", "https://velho.test/a"]) expect(req.allowedUrls.has(nope)).toBe(false);
    // sem a marca, os endereços dela também saem
    const plain = await resolve(s, { objective: "x", useBrand: false });
    expect(plain.allowedUrls.size).toBe(0);
  });

  it("designLinks e designImageIds leem o projeto na ordem, sem repetir", () => {
    const d = design([
      { type: "header", galleryId: 3, title: "Acme" },
      { type: "image", galleryId: 5, url: "https://a.test/x" },
      { type: "columns", count: 2, cells: [[{ type: "card", galleryId: 3, title: "P", url: "https://a.test/x" }, { type: "image", galleryId: 8 }], [{ type: "button", label: "B", url: "https://b.test/" }]] },
      { type: "footer", text: "t", links: [{ label: "l", url: "https://c.test/" }] }
    ]);
    expect(designImageIds(d)).toEqual([3, 5, 8]);
    expect(designLinks(d)).toEqual(["https://a.test/x", "https://b.test/", "https://c.test/"]);
    expect(designImageIds(design([{ type: "heading", text: "a" }]))).toEqual([]);
  });

  it("marca", async () => {
    const s = await emailAiScene(ai);
    await s.setBrand({ companyName: "Acme", primary: "#ff0000", siteUrl: "https://acme.test", footerText: "Rua A" });
    const logo = await s.logo();
    const own = await resolve(s, { objective: "x" });
    expect(own.brand).toMatchObject({ companyName: "Acme", primary: "#ff0000", footerText: "Rua A", logoGalleryId: logo.id });
    expect(own.logoImage).toMatchObject({ id: logo.id, mimeType: "image/png", originalName: "logo.png" });
    expect(own.images.size).toBe(0);
    const neutral = await resolve(s, { objective: "x", useBrand: false });
    expect(neutral.brand).toEqual(NEUTRAL_BRAND);
    expect(neutral.logoImage).toBeNull();
    expect(neutral.useBrand).toBe(false);
    expect(NEUTRAL_BRAND).toMatchObject({ primary: "#2563eb", accent: "#1e40af", text: "#333333", background: "#f4f4f4", font: "sans", logoGalleryId: null, siteUrl: null, footerText: "", links: [], companyName: "" });
    // a marca de outra empresa não vaza
    await updateEmailBrand({ userId: 1, tenantId: s.other.tenant.id, ctx: systemAuditContext("test", s.other.tenant.id) }, { companyName: "Outra", primary: "#00ff00", siteUrl: "https://outra.test" });
    const again = await resolve(s, { objective: "x" });
    expect(again.brand.companyName).toBe("Acme");
    expect(again.allowedUrls.has("https://outra.test/")).toBe(false);
  });

  it("ajuste", async () => {
    const s = await emailAiScene(ai);
    const mine = await s.image("foto.png");
    const webp = await s.image("w.png");
    await Gallery.update({ mimeType: "image/webp" }, { where: { id: webp.id } });
    const other = await s.other.image();
    const current = design([{ type: "heading", text: "Olá" }, { type: "image", galleryId: mine.id }, { type: "image", galleryId: webp.id }, { type: "image", galleryId: other.id }]);
    // exige a instrução e dispensa o objetivo
    await expectFail(s, { current }, 400, "ERR_INVALID_VALUE");
    await expectFail(s, { current, instruction: "  " }, 400, "ERR_INVALID_VALUE");
    await expectFail(s, { current, instruction: "x".repeat(801) }, 400, "ERR_INVALID_VALUE");
    await expectFail(s, { current, instruction: "x", currentSubject: "s".repeat(999) }, 400, "ERR_INVALID_VALUE");
    const req = await resolve(s, { current, instruction: "Deixe mais curto", currentSubject: "Assunto atual" });
    expect(req).toMatchObject({ objective: "", instruction: "Deixe mais curto" });
    expect(req.current?.subject).toBe("Assunto atual");
    expect(req.current?.design.blocks).toHaveLength(4);
    // imagens do projeto atual: só as elegíveis da empresa, sem erro para as outras
    expect([...req.images.keys()]).toEqual([mine.id]);
    // a instrução sem projeto atual não vale
    expect((await resolve(s, { objective: "x", instruction: "ignorada" })).instruction).toBeNull();
    // e o endereço dela também não entra na lista permitida: o texto é descartado (revisão final, M2)
    const dropped = await resolve(s, { objective: "x", instruction: "veja https://evil.test/ignorada e mailto:a@evil.test" });
    expect(dropped.instruction).toBeNull();
    expect(dropped.linkLines).toEqual([]);
    expect([...dropped.allowedUrls]).toEqual([]);
    // no ajuste a instrução vale, e o endereço dela também
    expect([...(await resolve(s, { current, instruction: "Troque para https://novo.test/ok" })).allowedUrls]).toEqual(["https://novo.test/ok"]);
    // projeto atual que o editor recusa, e grande demais
    const nested = { blocks: [{ type: "columns", count: 2, cells: [[{ type: "columns", count: 2, cells: [[], []] }], []] }], style };
    await expectFail(s, { current: nested, instruction: "x" }, 400, "ERR_EMAIL_INVALID");
    await expectFail(s, { current: "texto", instruction: "x" }, 400, "ERR_EMAIL_INVALID");
    const big = design(Array.from({ length: 60 }, () => ({ type: "text", text: "a".repeat(1100) })));
    expect(JSON.stringify(big).length).toBeGreaterThan(60_000);
    await expectFail(s, { current: big, instruction: "x" }, 400, "ERR_EMAIL_TOO_LARGE");
    // as imagens do projeto atual contam no limite de 5 MB
    await Gallery.update({ fileSize: 6 * MB }, { where: { id: mine.id } });
    await expectFail(s, { current, instruction: "x" }, 400, "ERR_EMAIL_IMAGES_TOO_LARGE");
  });
});
