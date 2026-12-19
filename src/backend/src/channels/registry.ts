import type { ChannelProvider } from "./types";

/** Tipos de canal operados por esta versão (a API valida contra esta lista; o worker registra as implementações). `webmail` é o Gmail (3A, decisão 1). */
export const SUPPORTED_CHANNEL_TYPES = ["baileys", "webchat", "telegram", "email", "webmail", "evo", "evogo", "uazapi", "zapi", "wuzapi", "waba", "waba_oauth", "dialog360", "gupshup", "instagram_oauth", "facebook_oauth"] as const;
export type SupportedChannelType = (typeof SUPPORTED_CHANNEL_TYPES)[number];
/** Tipos cadastrados mas sem adaptador até haver documentação do provedor (3B, decisão 9): a API recusa com 422. */
export const CHANNEL_TYPES_PENDING = ["meow"] as const;
/** Tipos da lista padrão de `Tenants.allowedChannels` no esquema (inclui os de outros módulos). */
export const SCHEMA_CHANNEL_TYPES = ["waba", "baileys", "whatsapp", "meow", "evo", "evogo", "zapi", "uazapi", "zapo", "telegram", "hub", "webchat", "mercadolivre", "olx", "linkedin", "youtube", "tiktok", "woocommerce", "nuvemshop", "webmail", "email", "waba_oauth", "dialog360", "gupshup", "instagram_oauth", "facebook_oauth"] as const;
/** O que o superadmin pode marcar em `allowedChannels` (3B, decisão 8): os suportados, os pendentes e os do esquema. */
export const KNOWN_CHANNEL_TYPES: readonly string[] = [...new Set<string>([...SUPPORTED_CHANNEL_TYPES, ...CHANNEL_TYPES_PENDING, ...SCHEMA_CHANNEL_TYPES])];

const providers = new Map<string, ChannelProvider>();

export function registerProvider(p: ChannelProvider): void {
  providers.set(p.type, p);
}

/** Registra o provedor de um tipo de canal (3A, decisão 1); o `ChannelManager` inicia qualquer tipo registrado. */
export function registerChannelType(type: string, p: ChannelProvider): void {
  providers.set(type, p);
}

export function getProvider(type: string): ChannelProvider | null {
  return providers.get(type) ?? null;
}

export const isSupportedChannelType = (type: unknown): boolean =>
  typeof type === "string" && (SUPPORTED_CHANNEL_TYPES as readonly string[]).includes(type);
