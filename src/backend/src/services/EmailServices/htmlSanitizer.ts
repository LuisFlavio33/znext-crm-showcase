import { Parser } from "htmlparser2";
import { escapeHtml } from "./markup";

/**
 * Saneador do HTML solto dos modelos (6E-1, D6 e §9.10): lista de permitidos sobre o leitor de HTML `htmlparser2`, nunca
 * expressão regular sobre o documento. Idempotente e sem alterar o que `renderDesign` e `wrapEmailDocument` geram.
 */

/** Saem com tudo o que há dentro. */
const DROP_WITH_CONTENT = new Set([
  "script", "iframe", "frame", "frameset", "object", "embed", "applet", "form", "input", "button", "select", "textarea", "option", "svg", "math",
  "template", "noscript", "audio", "video", "source", "track", "canvas", "link", "base"
]);

/** Perdem só a marca quando fora desta lista; o texto fica. */
const ALLOWED_TAGS = new Set([
  "html", "head", "meta", "title", "style", "body", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup", "col", "div", "span",
  "p", "br", "hr", "a", "img", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "strong", "b", "em", "i", "u", "s", "small", "sub", "sup",
  "blockquote", "pre", "code", "center", "font"
]);

const VOID_TAGS = new Set(["br", "hr", "img", "col", "meta"]);

/** Atributos permitidos em qualquer marca (nunca `id` nem `on*`). */
const GLOBAL_ATTRS = new Set([
  "style", "class", "lang", "dir", "title", "role", "aria-label", "aria-hidden", "align", "valign", "bgcolor", "width", "height", "border",
  "cellpadding", "cellspacing", "colspan", "rowspan", "color", "face", "size"
]);

const STYLE_PROPS = new Set([
  "color", "background", "background-color", "font", "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing",
  "text-align", "text-decoration", "text-transform", "vertical-align", "white-space", "word-break", "width", "min-width", "max-width", "height",
  "max-height", "display", "overflow", "opacity", "float", "-webkit-text-size-adjust", "-ms-text-size-adjust"
]);
const STYLE_PROP_PREFIX = /^(?:margin|padding|border)(?:-[a-z-]+)?$|^mso-[a-z-]+$/;
const DISPLAY_VALUES = new Set(["block", "inline", "inline-block", "table", "table-cell", "none"]);

const MAX_DECLARATION = 500;
const MAX_STYLE_ELEMENT = 20_000;
const MAX_PASSES = 4;
/** Aninhamento máximo: o leitor guarda a pilha de marcas abertas e `<div>` repetido um milhão de vezes o deixaria quadrático. */
const MAX_DEPTH = 500;
const CHUNK = 16_384;

/** Valor de CSS que nunca entra: carrega recurso externo ou executa algo. A conferência ignora espaço; comentário recusa o valor. */
const CSS_FORBIDDEN = ["url(", "expression", "behavior", "javascript:", "@import", "-moz-binding", "\\", "<", ">"];
function cssIsClean(value: string): boolean {
  // Comentário é recusado de qualquer jeito: procurá-lo com expressão regular seria quadrático em "/* /* /* ...".
  if (value.includes("/*") || value.includes("*/")) return false;
  const flat = value.replace(/\s+/g, "").toLowerCase();
  return !CSS_FORBIDDEN.some(f => flat.includes(f));
}

/** Separa as declarações de um atributo `style` por `;`, sem cortar dentro de aspas nem de parênteses. */
function splitDeclarations(style: string): string[] {
  const parts: string[] = [];
  let quote = "";
  let depth = 0;
  let start = 0;
  for (let i = 0; i < style.length; i++) {
    const c = style[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth += 1;
    else if (c === ")") depth = Math.max(depth - 1, 0);
    else if (c === ";" && depth === 0) {
      parts.push(style.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(style.slice(start));
  return parts;
}

function declarationOk(decl: string): boolean {
  if (decl.length > MAX_DECLARATION) return false;
  const at = decl.indexOf(":");
  if (at < 1) return false;
  const prop = decl.slice(0, at).trim().toLowerCase();
  const value = decl.slice(at + 1).trim();
  if (!value || !(STYLE_PROPS.has(prop) || STYLE_PROP_PREFIX.test(prop))) return false;
  if (!cssIsClean(value)) return false;
  if (prop === "display") return DISPLAY_VALUES.has(value.replace(/\s*!important\s*$/i, "").trim().toLowerCase());
  return true;
}

/** O que a passada descartou de verdade (marca, atributo, declaração de CSS, `<style>`, comentário): normalizar bytes não conta. */
interface Tally {
  discarded: boolean;
}

/** O atributo `style` limpo, ou `null` se nada sobrou. Se todas as declarações servem, volta como veio. */
function cleanStyle(style: string, tally: Tally): string | null {
  const decls = splitDeclarations(style).filter(d => d.trim() !== "");
  const good = decls.filter(declarationOk);
  if (good.length < decls.length) tally.discarded = true;
  if (!good.length) return null;
  return good.length === decls.length ? style : good.map(d => d.trim()).join(";");
}

/** O endereço sem caracteres de controle nem espaços nas pontas (como o navegador o lê). */
// eslint-disable-next-line no-control-regex -- tirar caracteres de controle é a finalidade
const urlOf = (v: string) => v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
const hrefOk = (v: string) => /^(?:https?:|mailto:|tel:)/i.test(v) || v.startsWith("#") || v.startsWith("{{");
const srcOk = (v: string) => /^https:\/\//i.test(v) || /^cid:img-\d+@znext$/i.test(v);

/** Atributos de uma marca permitida, na ordem em que vieram; `null` quando a marca inteira deve sair (imagem sem origem válida). */
function attributesOf(tag: string, attribs: Record<string, string>, tally: Tally): string | null {
  const out: string[] = [];
  let hasSrc = false;
  for (const [key, raw] of Object.entries(attribs)) {
    const value = String(raw ?? "");
    if (GLOBAL_ATTRS.has(key)) {
      if (key === "style") {
        const s = cleanStyle(value, tally);
        if (s !== null) out.push(`style="${escapeHtml(s)}"`);
      } else out.push(`${key}="${escapeHtml(value)}"`);
    } else if (tag === "a" && key === "href") {
      const u = urlOf(value);
      if (hrefOk(u)) out.push(`href="${escapeHtml(u)}"`);
      else tally.discarded = true;
    } else if (tag === "a" && key === "target") out.push('target="_blank" rel="noopener noreferrer"');
    else if (tag === "a" && key === "rel") continue; // refeito junto do `target` (ou ausente), não é perda
    else if (tag === "img" && key === "src") {
      const u = urlOf(value);
      if (!srcOk(u)) return null;
      hasSrc = true;
      out.push(`src="${escapeHtml(u)}"`);
    } else if (tag === "img" && key === "alt") out.push(`alt="${escapeHtml(value)}"`);
    else tally.discarded = true;
  }
  if (tag === "img" && !hasSrc) return null;
  return out.join(" ");
}

/** `<meta>` só nas três formas do documento de e-mail; qualquer outra sai. */
function metaTag(attribs: Record<string, string>): string | null {
  if ("http-equiv" in attribs) return null;
  if ("charset" in attribs) return /^utf-8$/i.test(attribs.charset.trim()) && Object.keys(attribs).length === 1 ? `<meta charset="${escapeHtml(attribs.charset)}" />` : null;
  const name = (attribs.name ?? "").toLowerCase();
  if (name === "viewport" && typeof attribs.content === "string") return `<meta name="viewport" content="${escapeHtml(attribs.content)}" />`;
  if (name === "x-apple-disable-message-reformatting") return '<meta name="x-apple-disable-message-reformatting" />';
  return null;
}

const styleElementOk = (text: string) => text.length <= MAX_STYLE_ELEMENT && cssIsClean(text);
const textOf = (data: string) => escapeHtml(data).replace(/\u00a0/g, "&nbsp;");

type Frame = { kind: "tag" | "void" | "none" | "style"; name: string };

/** Uma passada do leitor: escreve só o que a política permite. */
function cleanOnce(html: string): { html: string; discarded: boolean } {
  const out: string[] = [];
  const tally: Tally = { discarded: false };
  const stack: Frame[] = [];
  let skip = 0;
  /** Marcas abertas depois de passar do aninhamento máximo: o resto do documento é ignorado. */
  let ignored = 0;
  let overflow = false;
  let styleText: string[] = [];
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (overflow || stack.length + skip >= MAX_DEPTH) {
          overflow = true;
          tally.discarded = true;
          ignored += 1;
          return;
        }
        if (skip > 0) {
          skip += 1;
          return;
        }
        if (DROP_WITH_CONTENT.has(name)) {
          tally.discarded = true;
          skip = 1;
          return;
        }
        if (name === "meta") {
          const tag = metaTag(attribs);
          if (tag) out.push(tag);
          else tally.discarded = true;
          stack.push({ kind: tag ? "void" : "none", name });
          return;
        }
        if (!ALLOWED_TAGS.has(name)) {
          tally.discarded = true;
          stack.push({ kind: "none", name });
          return;
        }
        if (name === "style") {
          styleText = [];
          stack.push({ kind: "style", name });
          return;
        }
        const attrs = attributesOf(name, attribs, tally);
        if (attrs === null) {
          tally.discarded = true;
          stack.push({ kind: "none", name });
          return;
        }
        const head = attrs ? `${name} ${attrs}` : name;
        if (VOID_TAGS.has(name)) {
          out.push(`<${head} />`);
          stack.push({ kind: "void", name });
        } else {
          out.push(`<${head}>`);
          stack.push({ kind: "tag", name });
        }
      },
      onclosetag() {
        if (ignored > 0) {
          ignored -= 1;
          return;
        }
        if (skip > 0) {
          skip -= 1;
          return;
        }
        const frame = stack.pop();
        if (!frame) return;
        if (frame.kind === "tag") out.push(`</${frame.name}>`);
        else if (frame.kind === "style") {
          const text = styleText.join("");
          if (styleElementOk(text)) out.push(`<style>${text}</style>`);
          else tally.discarded = true;
        }
      },
      ontext(data) {
        if (skip > 0 || overflow) return;
        if (stack.length && stack[stack.length - 1].kind === "style") styleText.push(data);
        else out.push(textOf(data));
      },
      onprocessinginstruction(_name, data) {
        if (skip === 0 && !overflow && /^!doctype\s+html\s*$/i.test(data)) out.push("<!doctype html>");
        else tally.discarded = true;
      },
      oncomment() {
        tally.discarded = true;
      }
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true }
  );
  for (let at = 0; at < html.length && !overflow; at += CHUNK) parser.write(html.slice(at, at + CHUNK));
  parser.end();
  return { html: out.join(""), discarded: tally.discarded };
}

/**
 * HTML solto limpo e `discarded` (verdadeiro se o saneador tirou de fato uma marca, atributo, declaração de CSS, `<style>` ou
 * comentário; só normalizar bytes não conta). Repete a passada até a saída parar de mudar: tirar uma marca pode fazer o leitor
 * reagrupar o que sobrou, e só um ponto fixo é idempotente.
 */
export function sanitizeEmailDocument(html: string): { html: string; discarded: boolean } {
  let current = String(html ?? "");
  let discarded = false;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = cleanOnce(current);
    discarded = discarded || next.discarded;
    if (next.html === current) break;
    current = next.html;
  }
  return { html: current, discarded };
}
