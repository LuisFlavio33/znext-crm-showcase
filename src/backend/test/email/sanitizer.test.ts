import { describe, expect, it } from "vitest";
import { wrapEmailDocument } from "../../src/services/EmailServices/document";
import { sanitizeEmailDocument } from "../../src/services/EmailServices/htmlSanitizer";
import { renderDesign } from "../../src/services/EmailServices/render";
import { design, everything } from "./fixtures";

const clean = (html: string) => sanitizeEmailDocument(html).html;

/** [entrada, saída esperada]: a tabela do Review Focus 1. */
const HOSTILE: [string, string][] = [
  ["<script>alert(1)</script><p>ok</p>", "<p>ok</p>"],
  ["<SCRIPT>alert(1)</SCRIPT><p>ok</p>", "<p>ok</p>"],
  ["<img src=x onerror=alert(1)>", ""],
  ['<img src="https://x.com/a.png" onerror="alert(1)" alt="a">', '<img src="https://x.com/a.png" alt="a" />'],
  ['<a href="javascript:alert(1)">x</a>', "<a>x</a>"],
  ['<a href="JaVaScRiPt:alert(1)">x</a>', "<a>x</a>"],
  ['<a href="java&#9;script:alert(1)">x</a>', "<a>x</a>"],
  ['<a href="&#106;avascript:alert(1)">x</a>', "<a>x</a>"],
  ['<a href="  javascript:alert(1)">x</a>', "<a>x</a>"],
  ['<a href="data:text/html,<script>alert(1)</script>">x</a>', "<a>x</a>"],
  ['<a href="vbscript:x">x</a>', "<a>x</a>"],
  ['<a href="https://x.com" onclick="e()" target="_self">x</a>', '<a href="https://x.com" target="_blank" rel="noopener noreferrer">x</a>'],
  ['<a href="mailto:a@b.co">m</a><a href="tel:+55119">t</a><a href="#top">h</a><a href="{{link}}">v</a>', '<a href="mailto:a@b.co">m</a><a href="tel:+55119">t</a><a href="#top">h</a><a href="{{link}}">v</a>'],
  ['<iframe src="https://x"></iframe><p>a</p>', "<p>a</p>"],
  ['<form action="https://x"><input name="a"><button>enviar</button></form><p>a</p>', "<p>a</p>"],
  ['<svg onload="e()"><circle/></svg><p>a</p>', "<p>a</p>"],
  ["<math><mi>x</mi></math><object data=x></object><embed src=x><p>a</p>", "<p>a</p>"],
  ['<meta http-equiv="refresh" content="0;url=https://x"><p>a</p>', "<p>a</p>"],
  ['<base href="https://x"><link rel="stylesheet" href="https://x"><p>a</p>', "<p>a</p>"],
  ["<!--[if mso]><v:roundrect></v:roundrect><![endif]--><p>a</p>", "<p>a</p>"],
  ["<![if !mso]><p>a</p><![endif]>", "<p>a</p>"],
  ["<p>antes<!-- comentário --><b>x</b></p>", "<p>antes<b>x</b></p>"],
  ["<noscript><img src=x></noscript><template><p>t</p></template><video src=x>v</video><p>a</p>", "<p>a</p>"],
  ['<p id="a" onclick="e()" class="c" data-x="1" lang="pt">a</p>', '<p class="c" lang="pt">a</p>'],
  ['<p style="background:url(javascript:e());color:red">a</p>', '<p style="color:red">a</p>'],
  ['<p style="position:fixed;top:0">a</p>', "<p>a</p>"],
  ['<p style="width:expression(alert(1));color:red">a</p>', '<p style="color:red">a</p>'],
  ['<p style="color:red;behavior:url(x.htc)">a</p>', '<p style="color:red">a</p>'],
  ['<p style="background:u\\72l(https://x)">a</p>', "<p>a</p>"],
  ['<p style="color:red;display:flex">a</p>', '<p style="color:red">a</p>'],
  ["<style>@import url(https://x);</style><p>a</p>", "<p>a</p>"],
  ["<style>p{background:url(https://x)}</style><p>a</p>", "<p>a</p>"],
  ["<style>@media only screen and (max-width:480px){.a{display:block}}</style><p>a</p>", "<style>@media only screen and (max-width:480px){.a{display:block}}</style><p>a</p>"],
  ['<img src="http://x/a.png"><img src="cid:outro"><img src="javascript:x"><img src="data:image/png;base64,AAAA"><p>a</p>', "<p>a</p>"],
  ['<img src="https://x/a.png" width="10" alt="a"><img src="cid:img-12@znext">', '<img src="https://x/a.png" width="10" alt="a" /><img src="cid:img-12@znext" />'],
  ["<b>x", "<b>x</b>"],
  ["a < b & c", "a &lt; b &amp; c"],
  ["<p>Oi {{firstName}}, até &nbsp;já</p>", "<p>Oi {{firstName}}, até &nbsp;já</p>"],
  ["<unknown>texto<custom-tag>fica</custom-tag></unknown>", "textofica"],
  ["<p>um<p>dois", "<p>um</p><p>dois</p>"],
  ["<BR><HR>", "<br /><hr />"],
  ["<!DOCTYPE html><html><head><title>t</title></head><body>x</body></html>", "<!doctype html><html><head><title>t</title></head><body>x</body></html>"],
  ['<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0//EN" "x.dtd"><p>a</p>', "<p>a</p>"],
  ['<meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="author" content="x"><meta http-equiv="x" content="y">', '<meta charset="utf-8" /><meta name="viewport" content="width=device-width" />'],
  ["<<script>script>alert(1)//<</script>", "&lt;"],
  ["<scr<script>ipt>alert(1)</scr</script>ipt>", "ipt&gt;alert(1)ipt&gt;"],
  ['<title><script>x</script></title>', "<title>&lt;script&gt;x&lt;/script&gt;</title>"],
  ['<a href="https://x.com"><img src="https://x.com/a.png" alt="" onerror="x()"></a>', '<a href="https://x.com"><img src="https://x.com/a.png" alt="" /></a>'],
  ['<td bgcolor="#fff" align="center" width="50%" onmouseover="x()" background="https://x/bg.png">c</td>', '<td bgcolor="#fff" align="center" width="50%">c</td>']
];

describe("saneador do HTML solto (6E-1, D6 e §9.10)", () => {
  it.each(HOSTILE)("entradas hostis saem limpas: %s", (input, expected) => {
    expect(clean(input)).toBe(expected);
  });

  it("nada executável sobra em nenhuma entrada hostil", () => {
    for (const [input] of HOSTILE) {
      const out = clean(input);
      expect(out, input).not.toMatch(/<script|<iframe|<form|<svg|<object|<embed|<base|<link|<!--|javascript:|\son[a-z]+\s*=|url\(|expression|@import/i);
    }
  });

  it("é idempotente", () => {
    const extra = [
      "<p><section><p>x</section>",
      "<b><i>mal</b> aninhado</i>",
      "<table><tr><td>a<td>b</table>",
      "<a><a href=https://x>dentro</a></a>",
      "<div><span><p>x</div></span>",
      `<p style='font-family:"Times New Roman";color:red'>a</p>`,
      "<<<<>>>>&&&&&;<p>",
      wrapEmailDocument(renderDesign(everything()), { lang: "pt-BR" })
    ];
    for (const input of [...HOSTILE.map(([i]) => i), ...extra]) {
      const once = clean(input);
      expect(clean(once), input).toBe(once);
    }
  });

  it("não muda o que o renderizador gera", () => {
    const body = renderDesign(everything());
    expect(sanitizeEmailDocument(body)).toEqual({ html: body, discarded: false });
    const doc = wrapEmailDocument(body, { lang: "pt-BR", title: "Ofertas & <novidades>" });
    expect(sanitizeEmailDocument(doc)).toEqual({ html: doc, discarded: false });
    const sans = renderDesign(design([{ type: "text", text: "olá", markup: true }, { type: "button", label: "x", url: "https://a.test" }]));
    expect(sanitizeEmailDocument(sans).discarded).toBe(false);
    const withLinks = renderDesign(design([{ type: "image", galleryId: 1, url: "https://a.test", alt: "x" }, { type: "text", text: "[a](https://b.test) e **b**", markup: true }]));
    expect(sanitizeEmailDocument(withLinks).discarded).toBe(false);
  });

  it("discarded é falso para HTML já limpo e verdadeiro quando algo saiu", () => {
    expect(sanitizeEmailDocument("<p>oi</p>")).toEqual({ html: "<p>oi</p>", discarded: false });
    expect(sanitizeEmailDocument("")).toEqual({ html: "", discarded: false });
    expect(sanitizeEmailDocument("<p>oi</p><script>x</script>")).toEqual({ html: "<p>oi</p>", discarded: true });
    expect(sanitizeEmailDocument("<P>oi</P>").discarded).toBe(false);
  });

  it("entrada grande e muito aninhada termina rápido, sai limpa e o aninhamento é limitado", () => {
    const t0 = Date.now();
    const deep = "<div>".repeat(200_000) + "x" + "</div>".repeat(200_000);
    const out = clean(deep);
    expect(out.match(/<div>/g)!.length).toBeLessThanOrEqual(500);
    expect(out.match(/<\/div>/g)!.length).toBe(out.match(/<div>/g)!.length);
    expect(clean(out)).toBe(out);
    const svgDeep = "<svg>".repeat(200_000) + "<script>x</script><p>fora</p>";
    expect(clean(svgDeep)).not.toContain("<script");
    const wide = '<p style="color:red">a</p>'.repeat(20_000) + "<script>x</script>";
    expect(clean(wide)).not.toContain("<script");
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("declaração de estilo com mais de 500 caracteres sai e <style> com mais de 20.000 sai inteiro", () => {
    expect(clean(`<p style="color:red;font-family:${"a".repeat(600)}">a</p>`)).toBe('<p style="color:red">a</p>');
    expect(clean(`<style>${"a{color:red}".repeat(2000)}</style><p>a</p>`)).toBe("<p>a</p>");
    expect(clean('<p style="display:none !important;float:left;border-radius:8px;-webkit-text-size-adjust:100%;mso-line-height-rule:exactly">a</p>')).toBe('<p style="display:none !important;float:left;border-radius:8px;-webkit-text-size-adjust:100%;mso-line-height-rule:exactly">a</p>');
  });
  // Revisão final do 6E-1 (I3): comentário de CSS é recusado, então a conferência não deve procurá-lo com expressão regular.
  it("comentário de CSS (/* ou */) recusa a declaração e o <style>, e 20 KB de /* termina em tempo razoável", () => {
    expect(clean('<p style="color:red;font-size:/* x */12px">a</p>')).toBe('<p style="color:red">a</p>');
    expect(clean('<p style="color:red;width:*/ 5px">a</p>')).toBe('<p style="color:red">a</p>');
    expect(clean("<style>p{color:red}/* c */</style><p>a</p>")).toBe("<p>a</p>");
    expect(clean("<style>p{color:red}</style><p>a</p>")).toBe("<style>p{color:red}</style><p>a</p>");
    const bomb = "/* ".repeat(6600);
    expect(bomb.length).toBeLessThanOrEqual(20_000);
    const t0 = Date.now();
    expect(clean(`<style>${bomb}</style><p>a</p>`)).toBe("<p>a</p>");
    // 50 elementos de 20 KB cabem no limite de 1.000.000 caracteres de um modelo
    expect(clean(`<style>${bomb}</style>`.repeat(50) + "<p>a</p>")).toBe("<p>a</p>");
    expect(Date.now() - t0).toBeLessThan(300);
  });
  // Revisão final do 6E-1 (M1): o aviso "sanitized" só vale quando algo foi de fato descartado, não por normalizar bytes.
  it("só normalização (maiúsculas, aspas, fechamento, entidades, endereço com espaço) não conta como descarte", () => {
    const only = [
      "<P CLASS=\"a\">oi<br>x</P><B>x",
      '<a href="  https://x.com ">x</a>',
      '<a href="https://x.com" target="_self" rel="nofollow">x</a>',
      '<a href="https://x.com" target="_blank" rel="noopener noreferrer">x</a>',
      "<p>a &amp; b &copy; c &lt; d</p>",
      '<p style="color:red; ">a</p><p style="">b</p>',
      "<!DOCTYPE html><html><head><META CHARSET=utf-8><title>t</title></head><body>x</body></html>",
      "<hr><img src=https://x.com/a.png alt=a>",
      "texto </b> solto",
      "<p>um<p>dois"
    ];
    for (const input of only) expect(sanitizeEmailDocument(input).discarded, input).toBe(false);
    // e o HTML que sai é de fato diferente do que entrou (a normalização acontece)
    expect(sanitizeEmailDocument(only[0]).html).toBe('<p class="a">oi<br />x</p><b>x</b>');
  });

  it("tag, atributo, declaração de CSS, <style>, comentário, doctype e aninhamento descartados contam como descarte", () => {
    const dropped = [
      "<p>oi</p><script>x</script>",
      "<foo>x</foo>",
      '<p onclick="x()">a</p>',
      '<p id="a">a</p>',
      '<p data-x="1">a</p>',
      '<p style="color:red;position:fixed">a</p>',
      '<p style="position:fixed">a</p>',
      "<style>p{background:url(https://x)}</style><p>a</p>",
      "<p>a<!-- c --></p>",
      "<!--[if mso]><p>x</p><![endif]--><p>a</p>",
      '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0//EN" "x.dtd"><p>a</p>',
      '<a href="javascript:x">a</a>',
      '<img src="http://x/a.png"><p>a</p>',
      '<meta name="author" content="x"><p>a</p>',
      "<div>".repeat(600) + "x"
    ];
    for (const input of dropped) expect(sanitizeEmailDocument(input).discarded, input.slice(0, 60)).toBe(true);
  });

  it("a saída do saneador, passada de novo, não descarta nada", () => {
    for (const [input] of HOSTILE) expect(sanitizeEmailDocument(sanitizeEmailDocument(input).html).discarded, input).toBe(false);
  });
});
