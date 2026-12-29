import { buildSessionCookie } from "../_lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Set-Cookie", buildSessionCookie("", 0, req));
  res.json({ ok: true });
}
