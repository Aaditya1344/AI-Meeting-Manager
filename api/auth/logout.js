export default async function handler(req, res) {
  const isHttps = req.headers["x-forwarded-proto"] === "https" || Boolean(process.env.VERCEL);
  const secureFlag = isHttps ? " Secure;" : "";
  res.setHeader("Set-Cookie", `session=; HttpOnly;${secureFlag} SameSite=Lax; Path=/; Max-Age=0`);
  res.json({ ok: true });
}
