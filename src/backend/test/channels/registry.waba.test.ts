// Módulo 4A (plano T1): os tipos oficiais aparecem em SUPPORTED_CHANNEL_TYPES e `isOfficialWhatsapp`
// reconhece os 4 (Meta Cloud direto, Login com Facebook, 360dialog, Gupshup) e só eles.
import { describe, expect, it } from "vitest";
import { SUPPORTED_CHANNEL_TYPES } from "../../src/channels/registry";
import { isOfficialWhatsapp } from "../../src/channels/types";
import { capabilitiesFor } from "../../src/channels/capabilities";
import { WabaCloudProvider } from "../../src/channels/waba/WabaCloudProvider";
import { Dialog360Provider } from "../../src/channels/dialog360/Dialog360Provider";
import { GupshupProvider } from "../../src/channels/gupshup/GupshupProvider";

describe("registry — canais oficiais do WhatsApp (4A)", () => {
  it("SUPPORTED_CHANNEL_TYPES inclui waba, waba_oauth, dialog360 e gupshup", () => {
    for (const t of ["waba", "waba_oauth", "dialog360", "gupshup"]) {
      expect(SUPPORTED_CHANNEL_TYPES as readonly string[]).toContain(t);
    }
  });

  it("isOfficialWhatsapp reconhece os 4 e só eles", () => {
    for (const t of ["waba", "waba_oauth", "dialog360", "gupshup"]) {
      expect(isOfficialWhatsapp({ type: t })).toBe(true);
    }
    for (const t of ["baileys", "webchat", "telegram", "email", "webmail", "evo", "evogo", "uazapi", "zapi", "wuzapi", ""]) {
      expect(isOfficialWhatsapp({ type: t })).toBe(false);
    }
  });

  it("capacidades dos oficiais: botões nativos, sem pareamento, edição nem presença; Gupshup sem reação/leitura/apagar", () => {
    for (const t of ["waba", "waba_oauth", "dialog360"]) {
      expect(capabilitiesFor(t), t).toEqual({ pairingCode: false, reactions: true, edit: false, delete: true, buttons: true, media: true, audio: true, presence: false, read: true, email: false, groups: false });
    }
    expect(capabilitiesFor("gupshup")).toEqual({ pairingCode: false, reactions: false, edit: false, delete: false, buttons: true, media: true, audio: true, presence: false, read: false, email: false, groups: false });
    // os provedores leem a mesma tabela (fonte única para API, tela e worker)
    expect(new WabaCloudProvider("waba_oauth").capabilities).toBe(capabilitiesFor("waba_oauth"));
    expect(new Dialog360Provider().capabilities).toBe(capabilitiesFor("dialog360"));
    expect(new GupshupProvider().capabilities).toBe(capabilitiesFor("gupshup"));
  });
});
