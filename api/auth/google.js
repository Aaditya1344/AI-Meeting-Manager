import { OAuth2Client } from "google-auth-library";
import { SignJWT } from "jose";

const client = new OAuth2Client();

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  try {
    const ticket = await client.verifyIdToken({
      idToken: req.body.credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const p = ticket.getPayload();
    const email = p.email.toLowerCase();
    const exceptionEmail = (process.env.EXCEPTION_EMAIL || "").toLowerCase();
    const allowed = p.email_verified && (
      p.hd === process.env.ALLOWED_DOMAIN ||
      (exceptionEmail && email === exceptionEmail)
    );
    if (!allowed) return res.status(403).json({ error: "Not allowed" });

    const session = await new SignJWT({ email, name: p.name || "", picture: p.picture || "" })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("8h")
      .sign(new TextEncoder().encode(process.env.SESSION_SECRET));

    res.setHeader("Set-Cookie",
      `session=${session}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800`);
    res.json({ email, name: p.name, picture: p.picture });
  } catch {
    res.status(401).json({ error: "Invalid token" });
  }
}
