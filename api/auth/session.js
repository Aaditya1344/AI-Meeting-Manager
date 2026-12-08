import { jwtVerify } from "jose";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();
  try {
    const cookieHeader = req.headers.cookie || "";
    const match = cookieHeader.match(/(?:^|;\s*)session=([^;]+)/);
    if (!match) return res.status(401).json({ authenticated: false });

    const { payload } = await jwtVerify(
      match[1],
      new TextEncoder().encode(process.env.SESSION_SECRET)
    );
    res.json({
      authenticated: true,
      email: payload.email,
      name: payload.name || "",
      picture: payload.picture || ""
    });
  } catch {
    res.status(401).json({ authenticated: false });
  }
}
