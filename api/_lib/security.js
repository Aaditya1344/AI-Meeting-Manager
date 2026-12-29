import { Redis } from "@upstash/redis";
import crypto from "node:crypto";
import zlib from "node:zlib";

// In-memory fallback stores when UPSTASH_REDIS_REST_URL / TOKEN are not set
const memoryCache = new Map();
const memoryRateLimits = new Map();

let redisClient = null;
let redisInitFailed = false;
function getRedis() {
  if (redisClient || redisInitFailed) return redisClient;
  const rawUrl = (process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/^["']|["']$/g, "");
  const rawToken = (process.env.UPSTASH_REDIS_REST_TOKEN || "").trim().replace(/^["']|["']$/g, "");
  if (!rawUrl || !rawToken || !rawUrl.startsWith("https://")) {
    if (rawUrl && !rawUrl.startsWith("https://")) {
      console.warn("Invalid UPSTASH_REDIS_REST_URL (must start with https://); using in-memory fallback.");
      redisInitFailed = true;
    }
    return null;
  }
  try {
    redisClient = new Redis({ url: rawUrl, token: rawToken });
  } catch (err) {
    console.warn("Redis init failed, using in-memory fallback:", err && err.message);
    redisInitFailed = true;
    redisClient = null;
  }
  return redisClient;
}

// 1. Redis Caching with Automatic In-Memory Fallback
export async function cacheGet(key) {
  const redis = getRedis();
  if (redis) {
    try {
      return await redis.get(key);
    } catch {
      // fall through to memory cache
    }
  }
  const hit = memoryCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return hit.value;
}

export async function cacheSet(key, value, ttlSeconds = 60) {
  const redis = getRedis();
  if (redis) {
    try {
      await redis.set(key, value, { ex: ttlSeconds });
      return;
    } catch {
      // fall through to memory cache
    }
  }
  memoryCache.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

export async function cacheDel(...keys) {
  const flatKeys = keys.flat().filter(Boolean);
  if (flatKeys.length === 0) return;
  const redis = getRedis();
  if (redis) {
    try {
      await redis.del(...flatKeys);
    } catch {}
  }
  for (const k of flatKeys) {
    memoryCache.delete(k);
  }
}

// 2. Per-IP & Per-User Rate Limiter (returns HTTP 429 when exceeded)
export function getClientIp(req) {
  const fwd = req.headers && (req.headers["x-forwarded-for"] || req.headers["x-real-ip"]);
  if (fwd) return String(fwd).split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

export async function checkRateLimit(req, res, { scope = "api", userId = "", max = 60, windowSeconds = 60 } = {}) {
  const ip = getClientIp(req);
  const identifier = userId ? `${scope}:u:${userId}:ip:${ip}` : `${scope}:ip:${ip}`;
  const bucketKey = `rl:${identifier}`;

  let count = 1;
  const redis = getRedis();

  if (redis) {
    try {
      count = await redis.incr(bucketKey);
      if (count === 1) {
        await redis.expire(bucketKey, windowSeconds);
      }
    } catch {
      count = incrementMemoryRateLimit(bucketKey, windowSeconds);
    }
  } else {
    count = incrementMemoryRateLimit(bucketKey, windowSeconds);
  }

  const remaining = Math.max(0, max - count);
  res.setHeader("X-RateLimit-Limit", String(max));
  res.setHeader("X-RateLimit-Remaining", String(remaining));

  if (count > max) {
    res.setHeader("Retry-After", String(windowSeconds));
    sendJson(req, res, 429, {
      error: "Too many requests. Please slow down and try again shortly.",
      retryAfterSeconds: windowSeconds
    });
    return false;
  }
  return true;
}

function incrementMemoryRateLimit(key, windowSeconds) {
  const now = Date.now();
  const existing = memoryRateLimits.get(key);
  if (!existing || now > existing.expiresAt) {
    memoryRateLimits.set(key, { count: 1, expiresAt: now + windowSeconds * 1000 });
    return 1;
  }
  existing.count += 1;
  return existing.count;
}

// 3. Argon2id Password / Secret Hashing (dynamic import with scrypt fallback on serverless)
export async function hashWithArgon2id(plainText) {
  const input = String(plainText || "");
  try {
    const { default: argon2 } = await import("argon2");
    return await argon2.hash(input, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1
    });
  } catch {
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(input, salt, 64).toString("hex");
    return `$scrypt$${salt}$${derived}`;
  }
}

export async function verifyWithArgon2id(hash, plainText) {
  const h = String(hash || "");
  const input = String(plainText || "");
  if (h.startsWith("$scrypt$")) {
    const [, , salt, expected] = h.split("$");
    if (!salt || !expected) return false;
    const derived = crypto.scryptSync(input, salt, 64).toString("hex");
    return crypto.timingSafeEqual(Buffer.from(derived, "hex"), Buffer.from(expected, "hex"));
  }
  try {
    const { default: argon2 } = await import("argon2");
    return await argon2.verify(h, input);
  } catch {
    return false;
  }
}

// 4. Brotli Compression + JSON Response Helper
export function sendJson(req, res, statusCode, payload) {
  const jsonStr = JSON.stringify(payload);
  const acceptEncoding = String((req.headers && req.headers["accept-encoding"]) || "");
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (acceptEncoding.includes("br") && Buffer.byteLength(jsonStr) > 1024) {
    const compressed = zlib.brotliCompressSync(Buffer.from(jsonStr, "utf8"), {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 }
    });
    res.setHeader("Content-Encoding", "br");
    res.setHeader("Vary", "Accept-Encoding");
    res.end(compressed);
    return;
  }
  res.end(jsonStr);
}

// 5. Strict Input Sanitization & Pagination Helpers
export function sanitizeText(val, maxLen = 500) {
  return String(val ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/[<>]/g, "")
    .trim()
    .slice(0, maxLen);
}

export function parsePagination(req, defaultLimit = 20, maxLimit = 100) {
  const q = (req && req.query) || {};
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(q.limit, 10) || defaultLimit));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

// 6. Hardened Session Cookie Builder (HttpOnly, Secure, SameSite=Lax)
export function buildSessionCookie(token, maxAgeSeconds, req) {
  const isHttps =
    (req.headers && req.headers["x-forwarded-proto"] === "https") ||
    Boolean(process.env.VERCEL) ||
    process.env.NODE_ENV === "production";
  const secureFlag = isHttps ? " Secure;" : "";
  return `session=${token}; HttpOnly;${secureFlag} SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}
