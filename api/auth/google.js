import { OAuth2Client } from "google-auth-library";
import { SignJWT } from "jose";
import { createClient } from "@supabase/supabase-js";
import { checkRateLimit, buildSessionCookie, cacheDel } from "../_lib/security.js";

const client = new OAuth2Client();

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  try {
    const allowedByRate = await checkRateLimit(req, res, { scope: "auth_google", max: 20, windowSeconds: 60 });
    if (!allowedByRate) return;
    const ticket = await client.verifyIdToken({
      idToken: req.body.credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const p = ticket.getPayload();
    const email = p.email.toLowerCase();
    const rawExceptions = process.env.EXCEPTION_EMAIL || "aadityakumar150906@gmail.com";
    const exceptionList = rawExceptions.split(",").map(e => e.trim().toLowerCase()).filter(Boolean);
    const allowedDomain = (process.env.ALLOWED_DOMAIN || "igdtuw.ac.in").trim().toLowerCase();
    const allowed = p.email_verified && (
      (p.hd && p.hd.toLowerCase() === allowedDomain) ||
      email.endsWith("@" + allowedDomain) ||
      exceptionList.includes(email)
    );
    if (!allowed) return res.status(403).json({ error: "Not allowed: " + email });

    // Record login immediately in Supabase users table if configured
    const sbUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (sbUrl && sbKey) {
      try {
        const supabase = createClient(sbUrl, sbKey, { auth: { persistSession: false } });
        const userId = "usr_" + email.replace(/[^a-z0-9]/gi, "_");
        const { data: existing, error: selErr } = await supabase.from("users").select("id").eq("email", email).maybeSingle();
        if (selErr) {
          console.error("Supabase select user error:", selErr.message);
        } else if (!existing) {
          const isExceptionAdmin = exceptionList.includes(email);
          const namePart = email.split("@")[0].replace(/[._]/g, " ");
          const displayName = p.name || namePart.replace(/\b\w/g, c => c.toUpperCase());
          const { error: insErr } = await supabase.from("users").insert({
            id: userId,
            email,
            name: displayName,
            avatar: p.picture || "",
            role: isExceptionAdmin ? "admin" : "faculty",
            designation: "",
            department: "",
            emp_id: "",
            cabin: "",
            onboarded: false,
            gcal_synced: true,
            timetable_uploaded: false,
            status_label: "Available"
          });
          if (insErr) console.error("Supabase insert user error:", insErr.message);
          else await cacheDel("cache:staff");
        } else {
          await supabase.from("users").update({ updated_at: new Date().toISOString() }).eq("email", email);
        }
      } catch (dbErr) {
        console.warn("Supabase login sync warning:", dbErr.message);
      }
    }

    // 30-day persistent HttpOnly, Secure, SameSite=Lax cookie until explicit logout
    const session = await new SignJWT({ email, name: p.name || "", picture: p.picture || "" })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("30d")
      .sign(new TextEncoder().encode(process.env.SESSION_SECRET));

    res.setHeader("Set-Cookie", buildSessionCookie(session, 2592000, req));
    res.json({ email, name: p.name, picture: p.picture });
  } catch {
    res.status(401).json({ error: "Invalid token" });
  }
}
