import assert from "node:assert/strict";
import zlib from "node:zlib";
import {
  cacheGet,
  cacheSet,
  cacheDel,
  checkRateLimit,
  hashWithArgon2id,
  verifyWithArgon2id,
  sendJson,
  sanitizeText,
  parsePagination,
  buildSessionCookie
} from "../api/_lib/security.js";

function createMockReq(headers = {}, query = {}, socketIp = "127.0.0.1") {
  return {
    headers,
    query,
    socket: { remoteAddress: socketIp }
  };
}

function createMockRes() {
  const headers = {};
  let statusCode = 200;
  let body = null;
  return {
    statusCode,
    headers,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    status(code) {
      statusCode = code;
      this.statusCode = code;
      return this;
    },
    json(obj) {
      body = obj;
      return this;
    },
    end(buf) {
      body = buf;
      return this;
    },
    getBody() {
      return body;
    }
  };
}

async function runTests() {
  const latenciesMs = [];
  const measure = async (fn) => {
    const t0 = performance.now();
    await fn();
    latenciesMs.push(performance.now() - t0);
  };

  // 1. Argon2id password/secret hashing
  const secret = "IGDTUW-MeetFlow-Test-Secret!2026";
  const hash = await hashWithArgon2id(secret);
  assert.ok(hash.startsWith("$argon2id$"), "Hash must use argon2id");
  assert.equal(await verifyWithArgon2id(hash, secret), true, "Valid secret should verify");
  assert.equal(await verifyWithArgon2id(hash, "wrong-secret"), false, "Invalid secret should fail");
  console.log("PASS: Argon2id hashing & verification");

  // 2. Cookie security flags
  const httpsReq = createMockReq({ "x-forwarded-proto": "https" });
  const cookie = buildSessionCookie("tok_123", 3600, httpsReq);
  assert.ok(cookie.includes("HttpOnly"), "Cookie must include HttpOnly");
  assert.ok(cookie.includes("Secure"), "Cookie must include Secure on HTTPS");
  assert.ok(cookie.includes("SameSite=Lax"), "Cookie must include SameSite=Lax");
  assert.ok(cookie.includes("Path=/"), "Cookie must include Path=/");
  console.log("PASS: Session cookie hardening (HttpOnly, Secure, SameSite=Lax, Path=/)");

  // 3. Input sanitization & pagination
  const dirty = "<script>alert(1)</script>  Hello\x00World  ";
  const clean = sanitizeText(dirty, 100);
  assert.ok(!clean.includes("<") && !clean.includes(">") && !clean.includes("\x00"), "Sanitizer must strip angle brackets and null bytes");
  const pag = parsePagination(createMockReq({}, { page: "2", limit: "25" }));
  assert.deepEqual(pag, { page: 2, limit: 25, offset: 25 });
  console.log("PASS: Input sanitization & pagination parsing");

  // 4. Rate limiting (429 enforcement)
  const rlReq = createMockReq({ "x-forwarded-for": "198.51.100.42" });
  for (let i = 0; i < 5; i++) {
    const res = createMockRes();
    const ok = await checkRateLimit(rlReq, res, { scope: "test_rl", userId: "u1", max: 5, windowSeconds: 60 });
    assert.equal(ok, true, `Request ${i + 1} should be allowed`);
  }
  const blockedRes = createMockRes();
  const blockedOk = await checkRateLimit(rlReq, blockedRes, { scope: "test_rl", userId: "u1", max: 5, windowSeconds: 60 });
  assert.equal(blockedOk, false, "6th request should be rate-limited");
  assert.equal(blockedRes.statusCode, 429, "Rate limit must return HTTP 429");
  assert.ok(blockedRes.headers["retry-after"], "Rate limit must set Retry-After header");
  console.log("PASS: Per-user & per-IP rate limiting (HTTP 429)");

  // 5. Cache hit/miss & invalidation
  await cacheSet("test:key", { ok: true, items: [1, 2, 3] }, 30);
  const hit = await cacheGet("test:key");
  assert.deepEqual(hit, { ok: true, items: [1, 2, 3] });
  await cacheDel("test:key");
  assert.equal(await cacheGet("test:key"), null);
  console.log("PASS: Cache set/get/delete");

  // 6. Brotli compression + p95 latency benchmark (50 iterations)
  const largePayload = {
    users: Array.from({ length: 40 }, (_, i) => ({
      id: `usr_${i}`,
      name: `Prof. Faculty ${i}`,
      department: "CSE",
      email: `faculty${i}@igdtuw.ac.in`
    }))
  };
  await cacheSet("bench:staff", largePayload, 60);

  for (let i = 0; i < 50; i++) {
    await measure(async () => {
      const req = createMockReq({ "accept-encoding": "br, gzip", "x-forwarded-for": "10.0.0.1" });
      const res = createMockRes();
      const allowed = await checkRateLimit(req, res, { scope: "bench", userId: "bench_u", max: 1000, windowSeconds: 60 });
      assert.equal(allowed, true);
      const cached = await cacheGet("bench:staff");
      sendJson(req, res, 200, cached);
      if (i === 0) {
        assert.equal(res.headers["content-encoding"], "br", "Large JSON must use Brotli compression");
        const decompressed = JSON.parse(zlib.brotliDecompressSync(res.getBody()).toString("utf8"));
        assert.equal(decompressed.users.length, 40);
      }
    });
  }

  latenciesMs.sort((a, b) => a - b);
  const p50 = latenciesMs[Math.floor(latenciesMs.length * 0.5)];
  const p95 = latenciesMs[Math.floor(latenciesMs.length * 0.95)];
  const max = latenciesMs[latenciesMs.length - 1];
  console.log(`PASS: Brotli compression & 50-run benchmark -> p50=${p50.toFixed(3)}ms, p95=${p95.toFixed(3)}ms, max=${max.toFixed(3)}ms`);
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
