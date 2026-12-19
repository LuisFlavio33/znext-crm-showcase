import AppError from "../../errors/AppError";
import Gallery from "../../models/Gallery";
import { assertImageBudget, extractUrls, urlKey } from "../EmailServices/aiDesign";
import { BRAND_LOGO_MIME_TYPES, getEmailBrand, type EmailBrandView } from "../EmailServices/brand";
import { mapMarkupLinks } from "../EmailServices/markup";
import { parseDesign, type EmailBlock, type EmailDesign, type SimpleBlock } from "../EmailServices/render";
import { copilotDefaultLanguage, isCopilotLanguage, type CopilotLanguage } from "./settings";

/**
 * Pedido do gerador de modelo de e-mail (6E-2, D4 a D7): valida o corpo, confere imagens e endereços e monta o contexto que
 * o prompt e o validador da saída usam. Não chama a IA e não grava nada.
 */

export const EMAIL_KINDS = ["promotion", "news", "notice", "reactivation", "welcome"] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];
export const EMAIL_TONES = ["friendly", "formal", "direct"] as const;
export type EmailTone = (typeof EMAIL_TONES)[number];

/** A marca sem perfil (`useBrand: false`): as cores padrão do produto, sem logo, sem site e sem rodapé. */
export const NEUTRAL_BRAND: EmailBrandView = {
  companyName: "",
  logoGalleryId: null,
  logoUrl: null,
  primary: "#2563eb",
  accent: "#1e40af",
  text: "#333333",
  background: "#f4f4f4",
  font: "sans",
  siteUrl: null,
  footerText: "",
  links: []
};

const OBJECTIVE_MAX = 1500;
const INSTRUCTION_MAX = 800;
const SUBJECT_MAX = 998;
const MAX_IMAGES = 12;
const MAX_LINKS = 8;
const LINK_LABEL_MAX = 40;
const CURRENT_MAX_CHARS = 60_000;
/** Uma lista bruta maior que isto nem é lida (repetidos contam uma vez, mas a lista não pode ser enorme). */
const MAX_RAW_ITEMS = 100;

export interface ImageInfo {
  fileSize: number;
  mimeType: string;
  originalName: string;
}

export interface EmailTemplateRequest {
  objective: string;
  instruction: string | null;
  kind: EmailKind | null;
  tone: EmailTone;
  language: CopilotLanguage;
  useBrand: boolean;
  brand: EmailBrandView;
  /** Imagens que a IA pode usar (da empresa, `png`, `jpeg` ou `gif`), sem o logo da marca. */
  images: Map<number, ImageInfo>;
  logoImage: (ImageInfo & { id: number }) | null;
  current: { design: EmailDesign; subject: string | null } | null;
  /** Endereços que valem, já por `urlKey`. */
  allowedUrls: Set<string>;
  /** Os mesmos endereços de `allowedUrls`, um por linha, com o rótulo quando houver. */
  linkLines: { label: string | null; url: string }[];
}

const bad = () => new AppError("ERR_INVALID_VALUE", 400);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const absent = (v: unknown) => v === undefined || v === null;

/** Texto opcional de até `max` caracteres (aparado); ausente ou vazio = `null`; outro tipo ou acima do limite = 400. */
function optText(v: unknown, max: number): string | null {
  if (absent(v)) return null;
  if (typeof v !== "string") throw bad();
  const t = v.trim();
  if (t.length > max) throw bad();
  return t || null;
}

function oneOf<T extends string>(v: unknown, list: readonly T[]): T | null {
  if (absent(v)) return null;
  if (!list.includes(v as T)) throw bad();
  return v as T;
}

// ---------------------------------------------------------------------------------------------------------------------
// O que o projeto atual traz
// ---------------------------------------------------------------------------------------------------------------------

function eachBlock(design: EmailDesign, visit: (b: EmailBlock | SimpleBlock) => void): void {
  for (const b of design.blocks) {
    visit(b);
    if (b.type === "columns") for (const cell of b.cells) for (const inner of cell) visit(inner);
  }
}

/** Números das imagens da galeria usadas no projeto (imagem, cabeçalho e cartão, também nas colunas), na ordem, sem repetir. */
export function designImageIds(design: EmailDesign): number[] {
  const ids: number[] = [];
  eachBlock(design, b => {
    if ((b.type === "image" || b.type === "header" || b.type === "card") && typeof b.galleryId === "number" && !ids.includes(b.galleryId)) ids.push(b.galleryId);
  });
  return ids;
}

/**
 * Endereços em uso no projeto (D7), por `urlKey`, na ordem, sem repetir: os campos `url`, os links do rodapé e os
 * `[rótulo](url)` dos textos. URL solta no meio de um texto não vale.
 */
export function designLinks(design: EmailDesign): string[] {
  const found: string[] = [];
  const add = (u: unknown) => {
    const key = typeof u === "string" ? urlKey(u) : null;
    if (key && !found.includes(key)) found.push(key);
  };
  const markup = (t: unknown) => {
    if (typeof t !== "string") return;
    mapMarkupLinks(t, (label, url) => {
      add(url);
      return label;
    });
  };
  eachBlock(design, b => {
    if (b.type === "button" || b.type === "image") add(b.url);
    else if (b.type === "card") {
      add(b.url);
      markup(b.text);
    } else if (b.type === "text") markup(b.text);
    else if (b.type === "footer") {
      markup(b.text);
      for (const l of b.links ?? []) add(l.url);
    }
  });
  return found;
}

// ---------------------------------------------------------------------------------------------------------------------
// Pedido
// ---------------------------------------------------------------------------------------------------------------------

function parseImageIds(v: unknown): number[] {
  if (absent(v)) return [];
  if (!Array.isArray(v) || v.length > MAX_RAW_ITEMS) throw bad();
  const ids = new Set<number>();
  for (const item of v) {
    if (typeof item !== "number" || !Number.isInteger(item) || item <= 0) throw bad();
    ids.add(item);
  }
  if (ids.size > MAX_IMAGES) throw bad();
  return [...ids];
}

function parseLinks(v: unknown): { label: string | null; url: string }[] {
  if (absent(v)) return [];
  if (!Array.isArray(v) || v.length > MAX_LINKS) throw bad();
  return v.map(item => {
    if (!isRecord(item)) throw bad();
    const label = optText(item.label, LINK_LABEL_MAX);
    const url = typeof item.url === "string" ? urlKey(item.url) : null;
    if (!url) throw bad();
    return { label, url };
  });
}

const imageInfo = (g: Gallery): ImageInfo => ({ fileSize: Number(g.fileSize) || 0, mimeType: g.mimeType, originalName: g.originalName });
const eligible = (g: Gallery) => g.fileType === "image" && (BRAND_LOGO_MIME_TYPES as readonly string[]).includes(g.mimeType);

export async function resolveEmailTemplateRequest(actor: { userId: number; tenantId: number }, input: Record<string, unknown>): Promise<EmailTemplateRequest> {
  if (!isRecord(input)) throw bad();
  const { tenantId } = actor;

  const kind = oneOf(input.kind, EMAIL_KINDS);
  const tone = oneOf(input.tone, EMAIL_TONES) ?? "friendly";
  if (!absent(input.language) && !isCopilotLanguage(input.language)) throw bad();
  const language: CopilotLanguage = isCopilotLanguage(input.language) ? input.language : await copilotDefaultLanguage(tenantId);
  if (!absent(input.useBrand) && typeof input.useBrand !== "boolean") throw bad();
  const useBrand = input.useBrand !== false;

  // Criação: o objetivo é obrigatório. Ajuste (`current`): a instrução é (D5) e o objetivo é dispensado.
  const hasCurrent = !absent(input.current);
  const objective = optText(input.objective, OBJECTIVE_MAX);
  const instruction = optText(input.instruction, INSTRUCTION_MAX);
  const currentSubject = optText(input.currentSubject, SUBJECT_MAX);
  if (hasCurrent ? !instruction : !objective) throw bad();
  const imageIds = parseImageIds(input.imageIds);
  const links = parseLinks(input.links);

  let current: EmailTemplateRequest["current"] = null;
  if (hasCurrent) {
    if (JSON.stringify(input.current).length > CURRENT_MAX_CHARS) throw new AppError("ERR_EMAIL_TOO_LARGE", 400);
    const parsed = parseDesign(input.current);
    if (!parsed) throw new AppError("ERR_EMAIL_INVALID", 400);
    current = { design: parsed, subject: currentSubject };
  }

  // Imagens: as pedidas têm que ser da empresa e de formato que todo cliente de e-mail abre; as do projeto atual que não servem só ficam de fora.
  const brand = useBrand ? await getEmailBrand(tenantId) : NEUTRAL_BRAND;
  const fromCurrent = current ? designImageIds(current.design) : [];
  const lookup = [...new Set([...imageIds, ...fromCurrent, ...(brand.logoGalleryId ? [brand.logoGalleryId] : [])])];
  const rows = lookup.length ? await Gallery.findAll({ where: { tenantId, id: lookup }, attributes: ["id", "fileType", "mimeType", "originalName", "fileSize"] }) : [];
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const id of imageIds) if (!byId.has(id)) throw new AppError("ERR_GALLERY_NOT_FOUND", 404);
  for (const id of imageIds) if (!eligible(byId.get(id)!)) throw new AppError("ERR_EMAIL_INVALID", 400);
  const images = new Map<number, ImageInfo>();
  for (const id of [...imageIds, ...fromCurrent]) {
    const row = byId.get(id);
    if (row && eligible(row) && !images.has(id)) images.set(id, imageInfo(row));
  }
  const logoRow = brand.logoGalleryId ? byId.get(brand.logoGalleryId) : undefined;
  const logoImage = logoRow && eligible(logoRow) ? { id: logoRow.id, ...imageInfo(logoRow) } : null;
  assertImageBudget([...images.values(), ...(logoImage && !images.has(logoImage.id) ? [logoImage] : [])]);

  // Endereços permitidos (D7), um por linha, sem repetir: campos `links`, site e links da marca, os do texto da pessoa e os do projeto atual.
  const linkLines: { label: string | null; url: string }[] = [];
  const seen = new Set<string>();
  const addLine = (label: string | null, url: string) => {
    const key = urlKey(url);
    if (!key || seen.has(key)) return;
    seen.add(key);
    linkLines.push({ label: label || null, url: key });
  };
  for (const l of links) addLine(l.label, l.url);
  if (useBrand) {
    if (brand.siteUrl) addLine(brand.companyName, brand.siteUrl);
    for (const l of brand.links) addLine(l.label, l.url);
  }
  for (const u of extractUrls(objective ?? "")) addLine(null, u);
  // Na criação a instrução é descartada (instruction: null), então os endereços dela também não valem.
  if (hasCurrent) for (const u of extractUrls(instruction ?? "")) addLine(null, u);
  if (current) for (const u of designLinks(current.design)) addLine(null, u);

  return {
    objective: objective ?? "",
    instruction: hasCurrent ? instruction : null,
    kind,
    tone,
    language,
    useBrand,
    brand,
    images,
    logoImage,
    current,
    allowedUrls: new Set(linkLines.map(l => l.url)),
    linkLines
  };
}
