import type { ChannelCapabilities } from "./types";

const base: ChannelCapabilities = {
  pairingCode: false,
  reactions: false,
  edit: false,
  delete: false,
  buttons: false,
  media: true,
  audio: false,
  presence: false,
  read: false,
  email: false,
  groups: false
};

/**
 * O que cada tipo de canal faz (3A, decisão 2). Tabela fixa, para a API (que não registra provedores)
 * e o worker responderem igual; o front esconde o que o canal não faz.
 */
export const CHANNEL_CAPABILITIES: Record<string, ChannelCapabilities> = {
  baileys: { ...base, pairingCode: true, reactions: true, edit: true, delete: true, audio: true, presence: true, read: true, groups: true },
  // WebChat: áudio só como arquivo anexo (mídia); sem gravação de nota de voz no atendimento.
  webchat: { ...base, buttons: true, read: true },
  telegram: { ...base, edit: true, delete: true, audio: true },
  email: { ...base, email: true },
  webmail: { ...base, email: true },
  // Provedores HTTP não oficiais de WhatsApp (3B, decisão 5).
  evo: { ...base, pairingCode: true, reactions: true, edit: true, delete: true, audio: true, read: true },
  evogo: { ...base, pairingCode: true, reactions: true, edit: true, delete: true, audio: true, read: true },
  uazapi: { ...base, pairingCode: true, reactions: true, edit: true, delete: true, audio: true, read: true },
  zapi: { ...base, pairingCode: true, reactions: true, edit: true, delete: true, audio: true },
  wuzapi: { ...base, reactions: true, delete: true, audio: true, read: true },
  // WhatsApp oficial (4A): sem pareamento, edição nem presença; botões e lista nativos.
  waba: { ...base, reactions: true, delete: true, buttons: true, audio: true, read: true },
  waba_oauth: { ...base, reactions: true, delete: true, buttons: true, audio: true, read: true },
  dialog360: { ...base, reactions: true, delete: true, buttons: true, audio: true, read: true },
  // Gupshup v3: envio e recebimento; sem reação, leitura ou apagar pela API pública.
  gupshup: { ...base, buttons: true, audio: true },
  // Instagram e Messenger (4C, decisão 2): sem botões nativos; reação só no Instagram (`love`).
  instagram_oauth: { ...base, reactions: true, audio: true },
  facebook_oauth: { ...base, audio: true }
};

export const capabilitiesFor = (type: string | null | undefined): ChannelCapabilities => CHANNEL_CAPABILITIES[type || "baileys"] ?? base;
