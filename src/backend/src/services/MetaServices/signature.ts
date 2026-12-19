// Módulo 4A (plano T1, spec §5.2): verificação da assinatura `X-Hub-Signature-256` emitida pela Graph/Meta
// e detecção de rotação do App Secret (3 falhas em 10 min → notificação `meta_token` única por canal).
import { createHmac, timingSafeEqual } from "crypto";
import { getRedis } from "../../libs/redis";
import { logger } from "../../utils/logger";
import Notification from "../../models/Notification";

/**
 * Verifica o cabeçalho `X-Hub-Signature-256` da Meta contra o HMAC-SHA256 do corpo bruto.
 * Formato esperado: `sha256=<64 hex chars>`. Falha silenciosa (retorna false) em qualquer formato errado,
 * em header ausente, prefixo errado, hex curto/inválido ou com `appSecret` errado. Comparação por
 * `timingSafeEqual` sobre buffers do mesmo tamanho.
 */
export function verifyMetaSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header || typeof header !== "string") return false;
  if (!header.startsWith("sha256=")) return false;
  const hex = header.slice(7);
  if (hex.length !== 64) return false;
  let got: Buffer;
  try {
    got = Buffer.from(hex, "hex");
  } catch {
    return false;
  }
  if (got.length !== 32) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  if (expected.length !== got.length) return false;
  return timingSafeEqual(expected, got);
}

const FAIL_WINDOW_SECONDS = 600; // 10 min
const FAIL_THRESHOLD = 3;

/**
 * Registra uma falha de assinatura para o canal em Redis (TTL 600s). Quando o contador atinge 3
 * na janela, cria uma `Notification` com `source="meta_token"` (uma única vez por janela); a chave
 * de notificação é limpa pela expiração.
 */
export async function scheduleMetaTokenNotice(tenantId: number, whatsappId: number | string): Promise<void> {
  try {
    const redis = getRedis();
    const counterKey = `waba:signfail:${whatsappId}`;
    const noticeKey = `waba:signfail:notified:${whatsappId}`;
    const count = await redis.incr(counterKey);
    if (count === 1) await redis.expire(counterKey, FAIL_WINDOW_SECONDS);
    if (count >= FAIL_THRESHOLD) {
      const alreadyNotified = await redis.set(noticeKey, "1", "EX", FAIL_WINDOW_SECONDS, "NX");
      if (alreadyNotified === "OK") {
        await Notification.create({
          tenantId,
          message: `Falha de assinatura no webhook ${typeof whatsappId === "number" ? `do canal ${whatsappId}` : `do app ${String(whatsappId).replace(/^app-/, "")}`}: verifique o App Secret no painel da Meta.`,
          source: "meta_token",
          isRead: false
        });
      }
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message, tenantId, whatsappId }, "scheduleMetaTokenNotice failed");
  }
}
