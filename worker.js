const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const TOKEN_START = 20;
const SOLO_REWARD = 5;
const ONLINE_WINDOW_SECONDS = 120;
const NO_EXPIRATION_SENTINEL = 0; // Legacy DB field only; challenges never expire.
const MIN_GUESS_INTERVAL_MS = 350;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

function randomId() {
  return crypto.randomUUID();
}

function randomCode(length) {
  let result = "";
  const ceiling = 256 - (256 % ALPHABET.length);
  while (result.length < length) {
    const bytes = new Uint8Array(Math.max(16, length - result.length));
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte >= ceiling) continue;
      result += ALPHABET[byte % ALPHABET.length];
      if (result.length === length) break;
    }
  }
  return result;
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function getBearer(request) {
  const value = request.headers.get("authorization") || "";
  const match = value.match(/^Bearer\s+([a-f0-9-]{32,160})$/i);
  return match ? match[1] : null;
}

async function requirePlayer(request, env) {
  const key = getBearer(request);
  if (!key) return null;
  const authHash = await sha256(key);
  return env.DB.prepare(
    "SELECT id, name, tokens, last_seen FROM players WHERE auth_hash = ?"
  ).bind(authHash).first();
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function cleanName(value) {
  if (typeof value !== "string") return null;
  const name = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 18) return null;
  if (!/^[\p{L}\p{N}_ -]+$/u.test(name)) return null;
  return name;
}

async function handleRegister(request, env) {
  const body = await readJson(request);
  const name = cleanName(body?.name);
  const key = typeof body?.key === "string" ? body.key : "";
  if (!name || !/^[a-f0-9-]{32,160}$/i.test(key)) {
    return json({ error: "نام باید ۲ تا ۱۸ حرف باشد و کلید دستگاه معتبر باشد." }, 400);
  }

  const id = randomId();
  const now = Math.floor(Date.now() / 1000);
  const authHash = await sha256(key);
  const nameKey = name.toLocaleLowerCase("en-US");

  try {
    await env.DB.prepare(
      `INSERT INTO players (id, name, name_key, auth_hash, tokens, created_at, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, name, nameKey, authHash, TOKEN_START, now, now).run();
  } catch (error) {
    const existing = await env.DB.prepare(
      "SELECT id FROM players WHERE name_key = ? OR auth_hash = ?"
    ).bind(nameKey, authHash).first();
    if (existing) {
      return json({ error: "این نام قبلاً ثبت شده است؛ نام دیگری انتخاب کن." }, 409);
    }
    return json({ error: "ثبت نام انجام نشد. دوباره تلاش کن." }, 500);
  }

  return json({ player: { id, name, tokens: TOKEN_START, last_seen: now } }, 201);
}

async function handleMe(request, env) {
  const player = await requirePlayer(request, env);
  if (!player) return json({ error: "نشست معتبر نیست. دوباره نامت را ثبت کن." }, 401);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("UPDATE players SET last_seen = ? WHERE id = ?").bind(now, player.id).run();
  return json({ player: { ...player, last_seen: now } });
}

async function handleHeartbeat(request, env, player) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("UPDATE players SET last_seen = ? WHERE id = ?").bind(now, player.id).run();
  return json({ ok: true, now });
}

async function handleLeaderboard(env) {
  const result = await env.DB.prepare(
    "SELECT name, tokens FROM players ORDER BY tokens DESC, name COLLATE NOCASE ASC LIMIT 100"
  ).all();
  return json({ players: result.results || [] });
}

async function handlePlayers(env, currentPlayerId) {
  const now = Math.floor(Date.now() / 1000);
  const result = await env.DB.prepare(
    `SELECT id, name, tokens, last_seen
     FROM players
     WHERE id <> ? AND last_seen >= ?
     ORDER BY last_seen DESC, name COLLATE NOCASE ASC
     LIMIT 100`
  ).bind(currentPlayerId, now - ONLINE_WINDOW_SECONDS).all();
  return json({ players: result.results || [] });
}

async function handleStartChallenge(request, env, player) {
  const body = await readJson(request);
  const mode = body?.mode === "raid" ? "raid" : body?.mode === "solo" ? "solo" : null;
  if (!mode) return json({ error: "نوع چالش نامعتبر است." }, 400);

  let targetId = null;
  if (mode === "raid") {
    targetId = typeof body?.targetId === "string" ? body.targetId : null;
    if (!targetId || targetId === player.id) {
      return json({ error: "بازیکن هدف معتبر نیست." }, 400);
    }
  }

  // Resume the same unsolved challenge instead of replacing it. This keeps
  // the secret available indefinitely, including after a page refresh.
  const existing = await env.DB.prepare(
    `SELECT id, mode, length
     FROM challenges
     WHERE player_id = ? AND mode = ? AND target_id IS ? AND solved = 0
     ORDER BY created_at DESC
     LIMIT 1`
  ).bind(player.id, mode, targetId).first();
  if (existing) {
    return json({
      challenge: { id: existing.id, mode: existing.mode, length: existing.length },
      resumed: true
    });
  }

  if (mode === "raid") {
    const now = Math.floor(Date.now() / 1000);
    const target = await env.DB.prepare(
      "SELECT id, tokens FROM players WHERE id = ? AND last_seen >= ?"
    ).bind(targetId, now - ONLINE_WINDOW_SECONDS).first();
    if (!target) return json({ error: "این بازیکن دیگر آنلاین نیست." }, 404);
    if (target.tokens <= 1) return json({ error: "این بازیکن فقط یک توکن دارد و توکن قابل انتقالی ندارد." }, 409);
  }

  const id = randomId();
  const now = Math.floor(Date.now() / 1000);
  const length = mode === "solo" ? 20 : 40;
  const secret = randomCode(length);

  // expires_at is retained only for compatibility with databases created by
  // older versions. Zero is a sentinel and is never checked as an expiry.
  await env.DB.prepare(
    `INSERT INTO challenges (id, player_id, mode, target_id, secret, length, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, player.id, mode, targetId, secret, length, now, NO_EXPIRATION_SENTINEL).run();

  return json({ challenge: { id, mode, length }, resumed: false }, 201);
}

function buildMask(guess, secret) {
  let matched = 0;
  let mask = "";
  for (let i = 0; i < secret.length; i++) {
    if (guess[i] === secret[i]) {
      matched++;
      mask += secret[i];
    } else {
      mask += "·";
    }
  }
  return { matched, mask };
}

async function handleGuess(request, env, player) {
  const body = await readJson(request);
  const challengeId = typeof body?.challengeId === "string" ? body.challengeId : "";
  const guess = typeof body?.guess === "string" ? body.guess : "";
  if (!challengeId || !/^[A-Za-z0-9]+$/.test(guess)) {
    return json({ error: "فقط حروف انگلیسی و اعداد مجاز هستند." }, 400);
  }

  const challenge = await env.DB.prepare(
    `SELECT id, mode, target_id, secret, length, attempts, last_attempt, solved
     FROM challenges WHERE id = ? AND player_id = ?`
  ).bind(challengeId, player.id).first();
  if (!challenge) return json({ error: "چالش پیدا نشد. دستور start را دوباره اجرا کن." }, 404);
  if (challenge.solved) return json({ error: "این چالش قبلاً تمام شده است." }, 409);
  if (guess.length > challenge.length) {
    return json({ error: `حداکثر طول حدس ${challenge.length} کاراکتر است.` }, 400);
  }

  const nowMs = Date.now();
  if (challenge.last_attempt && nowMs - challenge.last_attempt < MIN_GUESS_INTERVAL_MS) {
    return json({ error: "کمی آهسته‌تر؛ دوباره تلاش کن." }, 429);
  }

  if (guess !== challenge.secret) {
    const { matched, mask } = buildMask(guess, challenge.secret);
    await env.DB.prepare(
      "UPDATE challenges SET attempts = attempts + 1, last_attempt = ? WHERE id = ? AND solved = 0"
    ).bind(nowMs, challenge.id).run();
    return json({
      solved: false,
      matched,
      length: challenge.length,
      mask,
      attempts: challenge.attempts + 1,
      message: "رمز درست نیست. جایگاه‌های درست در MASK نمایش داده شده‌اند."
    });
  }

  const createdAt = Math.floor(Date.now() / 1000);
  if (challenge.mode === "solo") {
    const results = await env.DB.batch([
      env.DB.prepare(
        "UPDATE challenges SET solved = 1, attempts = attempts + 1, last_attempt = ? WHERE id = ? AND player_id = ? AND solved = 0"
      ).bind(nowMs, challenge.id, player.id),
      env.DB.prepare(
        `INSERT INTO reward_events (challenge_id, player_id, amount, created_at)
         SELECT ?, ?, ?, ? WHERE changes() = 1`
      ).bind(challenge.id, player.id, SOLO_REWARD, createdAt),
      env.DB.prepare(
        "UPDATE players SET tokens = tokens + ? WHERE id = ? AND changes() = 1"
      ).bind(SOLO_REWARD, player.id)
    ]);
    if (!results?.[0]?.meta || results[0].meta.changes !== 1 || results?.[1]?.meta?.changes !== 1) {
      return json({ error: "این چالش دیگر فعال نیست. start را دوباره وارد کن." }, 409);
    }
    const updated = await env.DB.prepare("SELECT tokens FROM players WHERE id = ?").bind(player.id).first();
    return json({ solved: true, mode: "solo", earned: SOLO_REWARD, tokens: updated?.tokens ?? player.tokens, message: `ACCESS GRANTED — +${SOLO_REWARD} B` });
  }

  const requestedAmount = 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 10);
  const results = await env.DB.batch([
    env.DB.prepare(
      "UPDATE challenges SET solved = 1, attempts = attempts + 1, last_attempt = ? WHERE id = ? AND player_id = ? AND solved = 0"
    ).bind(nowMs, challenge.id, player.id),
    env.DB.prepare(
      `INSERT INTO raid_events (challenge_id, attacker_id, target_id, amount, created_at)
       SELECT ?, ?, ?, MIN(?, tokens - 1), ?
       FROM players
       WHERE id = ? AND tokens > 1 AND changes() = 1`
    ).bind(challenge.id, player.id, challenge.target_id, requestedAmount, createdAt, challenge.target_id),
    env.DB.prepare(
      `UPDATE players
       SET tokens = tokens - (SELECT amount FROM raid_events WHERE challenge_id = ?)
       WHERE id = ? AND EXISTS (SELECT 1 FROM raid_events WHERE challenge_id = ?)`
    ).bind(challenge.id, challenge.target_id, challenge.id),
    env.DB.prepare(
      `UPDATE players
       SET tokens = tokens + (SELECT amount FROM raid_events WHERE challenge_id = ?)
       WHERE id = ? AND EXISTS (SELECT 1 FROM raid_events WHERE challenge_id = ?)`
    ).bind(challenge.id, player.id, challenge.id)
  ]);

  if (!results?.[0]?.meta || results[0].meta.changes !== 1) {
    return json({ error: "این چالش دیگر فعال نیست. start را دوباره وارد کن." }, 409);
  }
  const transfer = await env.DB.prepare(
    "SELECT amount FROM raid_events WHERE challenge_id = ?"
  ).bind(challenge.id).first();
  if (!transfer) {
    return json({ solved: true, mode: "raid", earned: 0, tokens: player.tokens, message: "رمز باز شد، اما بازیکن هدف توکن قابل انتقالی نداشت." });
  }
  const updated = await env.DB.prepare("SELECT tokens FROM players WHERE id = ?").bind(player.id).first();
  const target = await env.DB.prepare("SELECT tokens FROM players WHERE id = ?").bind(challenge.target_id).first();
  return json({
    solved: true,
    mode: "raid",
    earned: transfer.amount,
    tokens: updated?.tokens ?? player.tokens,
    targetTokens: target?.tokens ?? null,
    message: `ACCESS GRANTED — TRANSFER +${transfer.amount} B`
  });
}

async function routeApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/register" && method === "POST") return handleRegister(request, env);

  if (path === "/api/leaderboard" && method === "GET") return handleLeaderboard(env);

  const player = await requirePlayer(request, env);
  if (!player) return json({ error: "برای ادامه، نامت را ثبت کن." }, 401);

  if (path === "/api/me" && method === "GET") return handleMe(request, env);
  if (path === "/api/heartbeat" && method === "POST") return handleHeartbeat(request, env, player);
  if (path === "/api/players" && method === "GET") return handlePlayers(env, player.id);
  if (path === "/api/challenge/start" && method === "POST") return handleStartChallenge(request, env, player);
  if (path === "/api/challenge/guess" && method === "POST") return handleGuess(request, env, player);

  return json({ error: "مسیر پیدا نشد." }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-methods": "GET, POST, OPTIONS",
            "access-control-allow-headers": "content-type, authorization",
            "access-control-max-age": "86400"
          }
        });
      }
      try {
        return await routeApi(request, env);
      } catch (error) {
        return json({ error: "خطای سرور رخ داد. دوباره تلاش کن." }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  }
};
