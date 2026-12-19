// Task 1 (4A): assinatura de webhook da Meta — `X-Hub-Signature-256: sha256=<hex>` via timingSafeEqual.
import { createHmac } from "crypto";
import { describe, expect, it } from "vitest";
import { verifyMetaSignature } from "../../../src/services/MetaServices/signature";

const APP_SECRET = "test-only-app-secret";

function sign(body: Buffer | string, secret: string): string {
  const b = typeof body === "string" ? Buffer.from(body) : body;
  return "sha256=" + createHmac("sha256", secret).update(b).digest("hex");
}

describe("verifyMetaSignature", () => {
  it("aceita assinatura correta no formato sha256=<hex>", () => {
    const body = Buffer.from('{"entry":[]}');
    expect(verifyMetaSignature(body, sign(body, APP_SECRET), APP_SECRET)).toBe(true);
  });

  it("recusa com appSecret errado, prefixo errado, hex curto, header vazio ou undefined", () => {
    const body = Buffer.from('{"entry":[1]}');
    // appSecret errado
    expect(verifyMetaSignature(body, sign(body, "outro-segredo"), APP_SECRET)).toBe(false);
    // prefixo errado (sha1=)
    const h = createHmac("sha256", APP_SECRET).update(body).digest("hex");
    expect(verifyMetaSignature(body, `sha1=${h}`, APP_SECRET)).toBe(false);
    // hex curto
    expect(verifyMetaSignature(body, "sha256=deadbeef", APP_SECRET)).toBe(false);
    // header vazio
    expect(verifyMetaSignature(body, "", APP_SECRET)).toBe(false);
    // header undefined
    expect(verifyMetaSignature(body, undefined, APP_SECRET)).toBe(false);
  });

  it("usa timingSafeEqual: assinaturas de tamanhos diferentes não lançam", () => {
    const body = Buffer.from('{"x":1}');
    // mesmo prefixo, hex de tamanho diferente (não é hex válido de 64 chars)
    expect(() => verifyMetaSignature(body, "sha256=aa", APP_SECRET)).not.toThrow();
    expect(verifyMetaSignature(body, "sha256=aa", APP_SECRET)).toBe(false);
    // hex que não decoda
    expect(() => verifyMetaSignature(body, "sha256=zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", APP_SECRET)).not.toThrow();
  });
});
