// Módulo 4C (plano T1): Instagram e Messenger são tipos suportados, com família, capacidades e leitura de `fbObject` próprias.
import { describe, expect, it } from "vitest";
import { SUPPORTED_CHANNEL_TYPES, isSupportedChannelType } from "../../src/channels/registry";
import { hasMetaWindow, isMetaSocial, isOfficialWhatsapp, META_SOCIAL_TYPES } from "../../src/channels/types";
import { capabilitiesFor } from "../../src/channels/capabilities";
import { channelTypeOf, ticketChannelFor } from "../../src/services/ChannelServices/channelContacts";
import { scopedSocialId, socialInfoOf, splitScopedSocialId } from "../../src/channels/meta/info";

describe("registry — Instagram e Messenger (4C)", () => {
  it("instagram_oauth e facebook_oauth são suportados e têm família própria", () => {
    expect(META_SOCIAL_TYPES).toEqual(["instagram_oauth", "facebook_oauth"]);
    for (const t of META_SOCIAL_TYPES) {
      expect(SUPPORTED_CHANNEL_TYPES as readonly string[]).toContain(t);
      expect(isSupportedChannelType(t)).toBe(true);
      expect(isOfficialWhatsapp({ type: t })).toBe(false);
      expect(isMetaSocial({ type: t })).toBe(true);
    }
    expect(channelTypeOf("instagram_oauth")).toBe("instagram");
    expect(channelTypeOf("facebook_oauth")).toBe("messenger");
    expect(ticketChannelFor("instagram_oauth")).toBe("instagram");
    expect(ticketChannelFor("facebook_oauth")).toBe("messenger");
    expect(channelTypeOf("baileys")).toBe("whatsapp");
    expect(channelTypeOf("tiktok")).toBe("whatsapp");
    expect(hasMetaWindow({ type: "waba" })).toBe(true);
    expect(hasMetaWindow({ type: "gupshup" })).toBe(true);
    expect(hasMetaWindow({ type: "instagram_oauth" })).toBe(true);
    expect(hasMetaWindow({ type: "facebook_oauth" })).toBe(true);
    expect(hasMetaWindow({ type: "baileys" })).toBe(false);
    expect(isMetaSocial({ type: "waba" })).toBe(false);
  });

  it("capacidades", () => {
    expect(capabilitiesFor("instagram_oauth").reactions).toBe(true);
    expect(capabilitiesFor("instagram_oauth").buttons).toBe(false);
    expect(capabilitiesFor("instagram_oauth").audio).toBe(true);
    expect(capabilitiesFor("facebook_oauth").reactions).toBe(false);
    expect(capabilitiesFor("facebook_oauth").buttons).toBe(false);
    expect(capabilitiesFor("facebook_oauth").audio).toBe(true);
  });

  it("socialInfoOf lê fbObject e recusa sem accountId", () => {
    const ig = socialInfoOf({ type: "instagram_oauth", fbObject: { surface: "instagram_login", appWabaId: 3, accountId: "17841400000000001", username: "loja", humanAgentTag: true } as never });
    expect(ig).toMatchObject({ surface: "instagram_login", appWabaId: 3, accountId: "17841400000000001", username: "loja", humanAgentTag: true });
    const page = socialInfoOf({ type: "facebook_oauth", fbObject: { surface: "page", appWabaId: 3, accountId: 555, name: "Loja" } as never });
    expect(page).toMatchObject({ surface: "page", accountId: "555", name: "Loja", humanAgentTag: false });
    expect(socialInfoOf({ type: "instagram_oauth", fbObject: { surface: "instagram_login", appWabaId: 3 } as never })).toBeNull();
    expect(socialInfoOf({ type: "instagram_oauth", fbObject: null as never })).toBeNull();
    expect(socialInfoOf({ type: "waba", fbObject: { accountId: "1", appWabaId: 1 } as never })).toBeNull();
  });

  it("scopedSocialId e splitScopedSocialId", () => {
    expect(scopedSocialId("A1", "9001")).toBe("A1:9001");
    expect(splitScopedSocialId("A1:9001")).toEqual({ accountId: "A1", scopedId: "9001" });
    expect(splitScopedSocialId("9001")).toBeNull();
    expect(splitScopedSocialId(":9001")).toBeNull();
    expect(splitScopedSocialId("A1:")).toBeNull();
  });
});
