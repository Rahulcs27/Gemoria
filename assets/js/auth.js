import { supabase, isConfigured } from "./supabase.js";

export async function getSessionAndProfile() {
  if (!isConfigured || !supabase) return { session: null, profile: null };
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { session: null, profile: null };

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", session.user.id)
    .maybeSingle();

  if (error || !profile) return { session, profile: null };
  return { session, profile };
}

export async function requireAuth() {
  const ctx = await getSessionAndProfile();
  if (!ctx.session) {
    location.replace("/login.html");
    return null;
  }
  return ctx;
}

export async function requireApprovedRetailer() {
  const ctx = await requireAuth();
  if (!ctx) return null;
  if (!ctx.profile || ctx.profile.status !== "approved") {
    location.replace("/pending.html");
    return null;
  }
  return ctx;
}

export async function requireAdmin() {
  const ctx = await requireAuth();
  if (!ctx) return null;
  if (!ctx.profile || ctx.profile.role !== "admin" || ctx.profile.status !== "approved") {
    location.replace(ctx.profile?.status === "approved" ? "/catalog.html" : "/pending.html");
    return null;
  }
  return ctx;
}

export async function signOut(redirect = "/login.html") {
  if (supabase) await supabase.auth.signOut();
  location.replace(redirect);
}
