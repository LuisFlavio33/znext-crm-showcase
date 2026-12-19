import type Whatsapp from "../models/Whatsapp";

export type ChannelStatus = "DISCONNECTED" | "OPENING" | "qrcode" | "PAIRING" | "CONNECTED" | "TIMEOUT" | "DESTROYED";
export interface ChannelCapabilities {
  pairingCode: boolean;
  reactions: boolean;
  edit: boolean;
  delete: boolean;
  buttons: boolean;
  /** 3A, decisão 2: mídia, áudio gravado, presença ("digitando"), confirmação de leitura e e-mail (assunto, cópias e thread). */
  media: boolean;
  audio: boolean;
  presence: boolean;
  read: boolean;
  email: boolean;
  /** Gestão de grupos (9A): só o Baileys. */
  groups: boolean;
}
export type OutboundMedia = {
  kind: "image" | "video" | "audio" | "ptt" | "document" | "sticker";
  data: Buffer;
  mimetype: string;
  fileName?: string;
  caption?: string;
  /** Arquivo já guardado em public/ (evita gravar de novo; usado pelo WebChat). */
  storedPath?: string;
  /** Primeiro nome do atendente (só o WebChat mostra). */
  agentName?: string;
  /** Instagram/Messenger (4C, decisão 6): tag de atendimento humano. */
  metaTag?: "HUMAN_AGENT";
};
/** Extras do envio de texto (3A): primeiro nome do atendente e botões do fluxo, para os canais que os mostram. */
export interface SendTextOptions {
  quotedExternalId?: string;
  /** Instagram/Messenger (4C, decisão 6): tag de atendimento humano, só para mensagem escrita por pessoa. */
  metaTag?: "HUMAN_AGENT";
  agentName?: string;
  buttons?: { id: string; label: string }[];
  buttonsText?: string;
}
export interface NormalizedInboundMessage {
  externalId: string;
  fromMe: boolean;
  isGroup: boolean;
  chatId: string;
  contactNumber: string;
  contactPushName?: string;
  participantNumber?: string;
  body: string;
  mediaType: "chat" | "image" | "video" | "audio" | "ptt" | "document" | "sticker" | "location" | "vcard" | "reaction" | "unknown";
  /** download() existe só no processo dono da sessão; após a fila, a mídia chega como storedPath (relativo a public/). */
  media?: { download?: () => Promise<Buffer>; mimetype: string; fileName?: string; storedPath?: string };
  quotedExternalId?: string;
  timestamp: number;
  /** 3A, decisão 3: identificador do contato no canal (visitante, `from.id` do Telegram, e-mail) e dicas para achar o contato. */
  channelExternalId?: string;
  contactHints?: { name?: string; email?: string; phone?: string };
  /** WhatsApp oficial (4A): mídia ainda no BSP — id da Graph/360dialog ou URL da Gupshup; o consumidor baixa e guarda. */
  mediaRef?: { id?: string; url?: string };
  /** Instagram/Messenger (4C, decisão 8): resposta a story, menção em story, post ou reel compartilhado. */
  social?: { kind: "story_reply" | "story_mention" | "share" | "reel"; storyId?: string };
  /** Instagram/Messenger (4C, decisão 10): outra ferramenta é dona da conversa (evento `standby`). */
  standby?: boolean;
  /** Click-to-WhatsApp (4A, decisão 5): o cliente chegou por um anúncio — janela de 72 h e selo "Anúncio". */
  adReferral?: { sourceUrl?: string; sourceId?: string; sourceType?: string; headline?: string; ctwaClid?: string };
  /** E-mail (3A, decisão 12): atendimento da thread, Message-ID para `ZnEmailThreads` e o original para `ZnEmailBodies`. */
  email?: {
    ticketHint?: number | null;
    /** In-Reply-To e References (acha a campanha por e-mail respondida). */
    replyTo?: string[];
    thread?: { messageIdHeader: string; subject: string };
    body?: { html: string | null; meta: Record<string, unknown> };
  };
}
/** E-mail pronto para sair (3A, decisão 14), igual para SMTP e Gmail. */
export interface OutgoingEmail {
  from: { name?: string; address: string };
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  text: string;
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  attachments: { filename: string; contentType: string; content: Buffer; cid?: string }[];
  /** Cabeçalhos extras (ex.: List-Unsubscribe da campanha). */
  headers?: Record<string, string>;
  /** Thread do Gmail, quando conhecida. */
  threadId?: string;
}
/** O `pricing` de um aviso de status da Meta (custos): texto como a Meta mandou; a normalização é da gravação. */
export interface GraphPricing {
  /** `value.metadata.phone_number_id` do aviso: o número a quem a cobrança pertence. */
  phoneNumberId: string | null;
  /** Telefone do cliente (o participante, se for grupo); nulo quando a Meta não o manda. Nunca é gravado nem logado. */
  recipientId: string | null;
  /**
   * Mensagem de grupo: quem recebeu (o BSUID `recipient_participant_user_id`, ou o telefone `recipient_participant_id` quando não há
   * BSUID). A Meta manda um status por participante com o mesmo wamid e cobra cada entrega. Só viaja até a gravação, que guarda um
   * HMAC; nunca é gravado nem logado. Ausente em conversa de um só.
   */
  participantId?: string;
  status: "sent" | "delivered" | "read";
  /** `timestamp` do aviso (Unix s): o instante que vale, não o da chegada (o relé pode atrasar). */
  at: number;
  category: string;
  type: string;
  subtype: string | null;
  model: string | null;
  billable: boolean | null;
}
export type NormalizedEvent =
  | { type: "connection.update"; whatsappId: number; status: ChannelStatus; qr?: string; pairingCode?: string; number?: string; reason?: string }
  | { type: "message.inbound"; whatsappId: number; tenantId: number; message: NormalizedInboundMessage }
  | { type: "message.ack"; whatsappId: number; externalId: string; ack: 0 | 1 | 2 | 3 | 4; /** Falha informada pelo BSP oficial (4A): a mensagem vira `failed` com o código. */ errorCode?: string; /** Aviso de preço do WhatsApp oficial (custos da Meta): só Cloud API (`waba` e `waba_oauth`). */ pricing?: GraphPricing }
  | { type: "message.edited"; whatsappId: number; externalId: string; body: string }
  | { type: "message.deleted"; whatsappId: number; externalId: string }
  | { type: "contact.upsert"; whatsappId: number; tenantId: number; number: string; name?: string; pushName?: string; profilePicUrl?: string }
  /** Grupos com dados completos (9A): grava sem consultar o WhatsApp. */
  | { type: "group.upsert"; whatsappId: number; tenantId: number; groups: GroupInfo[] }
  /** Mudança parcial de um grupo (9A): refresh com trava. */
  | { type: "group.update"; whatsappId: number; tenantId: number; jid: string };

/** Operações de grupo do canal (9A). */
export type GroupParticipantAction = "add" | "remove" | "promote" | "demote";
export interface GroupParticipantInfo {
  jid: string;
  number: string | null;
  admin: boolean;
}
export interface GroupInfo {
  jid: string;
  subject: string;
  description: string | null;
  size: number;
  announce: boolean;
  isAdmin: boolean;
  participants: GroupParticipantInfo[];
}
export interface GroupOps {
  list(): Promise<GroupInfo[]>;
  get(jid: string): Promise<GroupInfo>;
  create(subject: string, jids: string[]): Promise<{ group: GroupInfo; missing: string[] }>;
  participants(jid: string, action: GroupParticipantAction, jids: string[]): Promise<{ jid: string; ok: boolean; status: string }[]>;
  setSubject(jid: string, subject: string): Promise<void>;
  setDescription(jid: string, text: string): Promise<void>;
  setAnnounce(jid: string, onlyAdmins: boolean): Promise<void>;
  inviteCode(jid: string): Promise<string>;
  revokeInvite(jid: string): Promise<string>;
  leave(jid: string): Promise<void>;
}
export interface ChannelSession {
  sendText(to: string, text: string, opts?: SendTextOptions): Promise<string>;
  sendMedia(to: string, media: OutboundMedia): Promise<string>;
  sendReaction(to: string, externalId: string, emoji: string): Promise<void>;
  markRead(chatId: string, externalIds: string[]): Promise<void>;
  sendPresence(to: string, presence: "composing" | "recording" | "paused" | "available"): Promise<void>;
  /** Edita uma mensagem enviada por nós (spec §5.5). */
  editMessage(to: string, externalId: string, text: string): Promise<void>;
  /** Apaga para todos uma mensagem enviada por nós (spec §5.5). */
  deleteMessage(to: string, externalId: string): Promise<void>;
  /** Canais de e-mail: envia o e-mail montado e devolve o Message-ID. */
  sendEmail?(mail: OutgoingEmail): Promise<string>;
  /** WhatsApp oficial (4A, decisão 8): botões, lista e PIX na forma interativa nativa. */
  sendInteractive?(to: string, payload: OutboundInteractive): Promise<string>;
  /** WhatsApp oficial (4A, decisão 4): template APPROVED, o único envio aceito fora da janela de 24 h. */
  sendTemplate?(to: string, template: OutboundTemplate): Promise<string>;
  /** Gestão de grupos (9A): só onde `capabilities.groups`. */
  groups?: GroupOps;
}
/** Template aprovado a enviar (nome, idioma e variáveis do corpo na ordem {{1}}, {{2}}…). */
export interface OutboundTemplate {
  name: string;
  language?: string;
  variables?: string[];
  /** Mídia do cabeçalho (template com cabeçalho IMAGE/VIDEO/DOCUMENT): URL pública https ou arquivo guardado
   * em public/ (galeria, 4B) — um dos dois. */
  header?: { kind: "image" | "video" | "document"; link?: string; storedPath?: string };
}
/** Mensagem interativa já validada pelos builders de `services/MetaServices/interactive.ts` (4A). */
export type OutboundInteractive =
  | { type: "button"; body: { text: string }; action: { buttons: { type: "reply"; reply: { id: string; title: string } }[] } }
  | { type: "list"; body: { text: string }; action: { button: string; sections: { title: string; rows: { id: string; title: string; description?: string }[] }[] } }
  | { type: "pix"; pix: { key: string; keyType: string; name: string; value?: number; message?: string } };
export interface ChannelProvider {
  readonly type: string;
  readonly capabilities: ChannelCapabilities;
  start(whatsapp: Whatsapp, emit: (e: NormalizedEvent) => void): Promise<ChannelSession>;
  stop(whatsappId: number): Promise<void>;
  logout(whatsappId: number): Promise<void>;
  requestPairingCode(whatsappId: number, phone: string): Promise<string>;
}

/** Módulo 4A (plano T1, decisão 1): o canal é WhatsApp oficial (Meta Cloud direto, Login com Facebook,
 * 360dialog ou Gupshup). Governa janela de 24 h, interativas nativas, PIX nativo e a API externa v2. */
export const isOfficialWhatsapp = (w: Pick<Whatsapp, "type">): boolean =>
  ["waba", "waba_oauth", "dialog360", "gupshup"].includes(w.type);

/** Módulo 4C (plano T1, decisão 2): canais sociais da Meta — Instagram (Instagram Login) e página do Facebook (Messenger). */
export const META_SOCIAL_TYPES = ["instagram_oauth", "facebook_oauth"] as const;
export const isMetaSocial = (w: Pick<Whatsapp, "type">): boolean => (META_SOCIAL_TYPES as readonly string[]).includes(w.type);
/** Canal com janela de resposta da Meta: WhatsApp oficial ou social. */
export const hasMetaWindow = (w: Pick<Whatsapp, "type">): boolean => isOfficialWhatsapp(w) || isMetaSocial(w);
