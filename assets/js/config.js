/**
 * Public client configuration for Gemoria Wholesale Catalogue.
 * Only public values (Supabase URL, Supabase anon key, API base, WhatsApp) belong here.
 * NEVER place service_role keys or signing secrets in this file.
 */
export const CONFIG = {
  SUPABASE_URL: "https://yaapywekgoisyhaacqpi.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_0MeVKflKURlJuelfJWEQSA__DnspQuj",
  API_BASE:
    location.hostname === "localhost" || location.hostname === "127.0.0.1"
      ? "http://127.0.0.1:8787"
      : "https://api.gemoriajewels.com",
  WHATSAPP_NUMBER: "(207)922-0551",
  CONTACT_EMAIL: "official@gemoriajewels.com",
  BRAND_NAME: "GEMORIA",
};
