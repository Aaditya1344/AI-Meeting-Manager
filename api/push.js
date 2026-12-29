import webpush from "web-push";
import { createClient } from "@supabase/supabase-js";
import { jwtVerify } from "jose";
import { checkRateLimit, cacheDel, sendJson } from "./_lib/security.js";

function getSupabase() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

async function verifySession(req) {
  const cookieHeader = req.headers.cookie || "";
  const match = cookieHeader.match(/(?:^|;\s*)session=([^;]+)/);
  if (!match) return null;
  try {
    const { payload } = await jwtVerify(
      match[1],
      new TextEncoder().encode(process.env.SESSION_SECRET)
    );
    return payload;
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  const action = (req.query && req.query.action) || (req.body && req.body.action) || "";
  const publicKey = process.env.VAPID_PUBLIC_KEY || "";
  const privateKey = process.env.VAPID_PRIVATE_KEY || "";

  if (action === "vapid_public_key") {
    return res.json({ configured: Boolean(publicKey && privateKey), publicKey });
  }

  const session = await verifySession(req);
  if (!session || !session.email) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const supabase = getSupabase();
  if (!supabase) {
    return res.status(503).json({ error: "Supabase not configured" });
  }

  const authEmail = session.email.toLowerCase();
  const userId = "usr_" + authEmail.replace(/[^a-z0-9]/gi, "_");

  const allowedByRate = await checkRateLimit(req, res, { scope: "push", userId, max: 30, windowSeconds: 60 });
  if (!allowedByRate) return;

  try {
    if (action === "subscribe") {
      const subscription = req.body && req.body.subscription;
      if (!subscription || !subscription.endpoint) {
        return res.status(400).json({ error: "Valid push subscription required" });
      }

      const subId = "sub_" + Buffer.from(subscription.endpoint).toString("base64url").slice(-32);
      const { error } = await supabase.from("push_subscriptions").upsert(
        {
          id: subId,
          user_id: userId,
          endpoint: subscription.endpoint,
          subscription,
          updated_at: new Date().toISOString()
        },
        { onConflict: "id" }
      );
      if (error) throw error;
      return res.json({ success: true });
    }

    if (action === "send") {
      if (!publicKey || !privateKey) {
        return res.status(503).json({ error: "VAPID keys not configured on server" });
      }

      webpush.setVapidDetails("mailto:admin@igdtuw.ac.in", publicKey, privateKey);

      const { recipientUserIds = [], title = "New Meeting Invite", body = "", url = "/" } = req.body || {};
      const targetIds = Array.isArray(recipientUserIds) ? recipientUserIds.filter(Boolean) : [];
      if (targetIds.length === 0) {
        return res.json({ success: true, sent: 0 });
      }

      // Also save in-app notification records for each recipient
      const notifRows = targetIds.map(rid => ({
        id: "notif_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
        user_id: rid,
        title,
        message: body,
        type: "meeting_invite",
        is_read: false
      }));
      await supabase.from("notifications").insert(notifRows);
      await cacheDel(targetIds.map(rid => `cache:notifications:${rid}`));

      const { data: subs, error: subErr } = await supabase
        .from("push_subscriptions")
        .select("*")
        .in("user_id", targetIds);
      if (subErr) throw subErr;

      let sent = 0;
      const staleIds = [];
      const payload = JSON.stringify({ title, body, url });

      for (const row of subs || []) {
        try {
          await webpush.sendNotification(row.subscription, payload);
          sent++;
        } catch (pushErr) {
          if (pushErr && (pushErr.statusCode === 404 || pushErr.statusCode === 410)) {
            staleIds.push(row.id);
          }
        }
      }

      if (staleIds.length > 0) {
        await supabase.from("push_subscriptions").delete().in("id", staleIds);
      }

      return res.json({ success: true, sent });
    }

    return res.status(400).json({ error: "Unknown action" });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Push error" });
  }
}
