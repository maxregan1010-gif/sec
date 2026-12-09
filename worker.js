const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const TOKEN_START = 20;
const SOLO_REWARD = 5;
const ONLINE_WINDOW_SECONDS = 120;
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

function randomInt(maxExclusive) {
  const range = 0x100000000;
  const ceiling = Math.floor(range / maxExclusive) * maxExclusive;
  const value = new Uint32Array(1);
  do {
    crypto.getRandomValues(value);
  } while (value[0] >= ceiling);
  return value[0] % maxExclusive;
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

function challengeLength(mode) {
  return mode === "solo" ? 7 + randomInt(5) : 8 + randomInt(8);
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
  } catch {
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

async function handleHeartbeat(env, player) {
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

async function getOrCreateSharedChallenge(env, mode) {
  const existing = await env.DB.prepare(
    "SELECT id, mode, length FROM shared_challenges WHERE mode = ?"
  ).bind(mode).first();
  if (existing) return { challenge: existing, created: false };

  const id = randomId();
  const length = challengeLength(mode);
  const secret = randomCode(length);
  const createdAt = Math.floor(Date.now() / 1000);
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO shared_challenges
       (mode, id, secret, length, attempts, created_at)
     VALUES (?, ?, ?, ?, 0, ?)`
  ).bind(mode, id, secret, length, createdAt).run();

  // A concurrent first request may have inserted the row. Always re-read the
  // canonical row so every player receives exactly the same challenge ID.
  const challenge = await env.DB.prepare(
    "SELECT id, mode, length FROM shared_challenges WHERE mode = ?"
  ).bind(mode).first();
  if (!challenge) throw new Error("Unable to initialize shared challenge");
  return { challenge, created: inserted?.meta?.changes === 1 };
}

async function handleStartChallenge(request, env, player) {
  const body = await readJson(request);
  const mode = body?.mode === "raid" ? "raid" : body?.mode === "solo" ? "solo" : null;
  if (!mode) return json({ error: "نوع چالش نامعتبر است." }, 400);

  if (mode === "raid") {
    const targetId = typeof body?.targetId === "string" ? body.targetId : "";
    if (!targetId || targetId === player.id) {
      return json({ error: "بازیکن هدف معتبر نیست." }, 400);
    }
    const now = Math.floor(Date.now() / 1000);
    const target = await env.DB.prepare(
      "SELECT id, tokens FROM players WHERE id = ? AND last_seen >= ?"
    ).bind(targetId, now - ONLINE_WINDOW_SECONDS).first();
    if (!target) return json({ error: "این بازیکن دیگر آنلاین نیست." }, 404);
    if (target.tokens <= 1) {
      return json({ error: "این بازیکن فقط یک توکن دارد و توکن قابل انتقالی ندارد." }, 409);
    }
  }

  const { challenge, created } = await getOrCreateSharedChallenge(env, mode);
  return json({
    challenge,
    shared: true,
    resumed: !created
  }, created ? 201 : 200);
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

async function checkGuessRate(env, playerId, mode) {
  const nowMs = Date.now();
  const previous = await env.DB.prepare(
    "SELECT last_attempt_ms FROM player_guess_limits WHERE player_id = ? AND mode = ?"
  ).bind(playerId, mode).first();
  if (previous && nowMs - previous.last_attempt_ms < MIN_GUESS_INTERVAL_MS) {
    return { allowed: false, nowMs };
  }
  await env.DB.prepare(
    `INSERT INTO player_guess_limits (player_id, mode, last_attempt_ms)
     VALUES (?, ?, ?)
     ON CONFLICT(player_id, mode) DO UPDATE SET last_attempt_ms = excluded.last_attempt_ms`
  ).bind(playerId, mode, nowMs).run();
  return { allowed: true, nowMs };
}

async function handleWrongGuess(env, player, challenge, guess, nowMs) {
  const updated = await env.DB.prepare(
    "UPDATE shared_challenges SET attempts = attempts + 1 WHERE mode = ? AND id = ?"
  ).bind(challenge.mode, challenge.id).run();
  if (updated?.meta?.changes !== 1) {
    return json({ error: "رمز مشترک توسط بازیکن دیگری حل شد و تغییر کرد. دستور start را دوباره وارد کن." }, 409);
  }
  const current = await env.DB.prepare(
    "SELECT attempts FROM shared_challenges WHERE mode = ? AND id = ?"
  ).bind(challenge.mode, challenge.id).first();
  const { matched, mask } = buildMask(guess, challenge.secret);
  return json({
    solved: false,
    shared: true,
    matched,
    length: challenge.length,
    mask,
    attempts: current?.attempts ?? (challenge.attempts + 1),
    message: "رمز درست نیست. جایگاه‌های درست در MASK نمایش داده شده‌اند."
  });
}

function prepareSharedChallengeRotation(env, challenge) {
  const nextId = randomId();
  const nextLength = challengeLength(challenge.mode);
  const nextSecret = randomCode(nextLength);
  const createdAt = Math.floor(Date.now() / 1000);
  const statement = env.DB.prepare(
    `UPDATE shared_challenges
     SET id = ?, secret = ?, length = ?, attempts = 0, created_at = ?
     WHERE mode = ? AND id = ?`
  ).bind(nextId, nextSecret, nextLength, createdAt, challenge.mode, challenge.id);
  return { nextId, statement };
}

async function handleSoloSolve(env, player, challenge, nowMs) {
  const createdAt = Math.floor(Date.now() / 1000);
  const rotation = prepareSharedChallengeRotation(env, challenge);
  const results = await env.DB.batch([
    rotation.statement,
    env.DB.prepare(
      `INSERT INTO shared_reward_events (challenge_id, player_id, amount, created_at)
       SELECT ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM shared_challenges WHERE mode = 'solo' AND id = ?
       )`
    ).bind(challenge.id, player.id, SOLO_REWARD, createdAt, rotation.nextId),
    env.DB.prepare(
      `UPDATE players SET tokens = tokens + ?
       WHERE id = ? AND EXISTS (
         SELECT 1 FROM shared_reward_events WHERE challenge_id = ? AND player_id = ?
       )`
    ).bind(SOLO_REWARD, player.id, challenge.id, player.id)
  ]);

  if (!results?.[0]?.meta || results[0].meta.changes !== 1 || results?.[1]?.meta?.changes !== 1) {
    return json({ error: "این رمز مشترک را بازیکن دیگری زودتر حل کرد. دستور start را برای رمز جدید وارد کن." }, 409);
  }

  const updated = await env.DB.prepare("SELECT tokens FROM players WHERE id = ?").bind(player.id).first();
  return json({
    solved: true,
    shared: true,
    mode: "solo",
    earned: SOLO_REWARD,
    tokens: updated?.tokens ?? player.tokens,
    message: `ACCESS GRANTED — +${SOLO_REWARD} B · SHARED CODE ROTATED`
  });
}

async function handleRaidSolve(env, player, challenge, targetId) {
  if (!targetId || targetId === player.id) {
    return json({ error: "بازیکن هدف معتبر نیست. این بار یک بازیکن دیگر را انتخاب کن." }, 400);
  }

  const requestedAmount = 1 + randomInt(10);
  const createdAt = Math.floor(Date.now() / 1000);
  const rotation = prepareSharedChallengeRotation(env, challenge);
  const results = await env.DB.batch([
    rotation.statement,
    env.DB.prepare(
      `INSERT INTO shared_raid_events (challenge_id, attacker_id, target_id, amount, created_at)
       SELECT ?, ?, ?, MIN(?, tokens - 1), ?
       FROM players
       WHERE id = ? AND tokens > 1
         AND EXISTS (
           SELECT 1 FROM shared_challenges WHERE mode = 'raid' AND id = ?
         )`
    ).bind(challenge.id, player.id, targetId, requestedAmount, createdAt, targetId, rotation.nextId),
    env.DB.prepare(
      `UPDATE players
       SET tokens = tokens - (SELECT amount FROM shared_raid_events WHERE challenge_id = ?)
       WHERE id = ? AND EXISTS (SELECT 1 FROM shared_raid_events WHERE challenge_id = ?)`
    ).bind(challenge.id, targetId, challenge.id),
    env.DB.prepare(
      `UPDATE players
       SET tokens = tokens + (SELECT amount FROM shared_raid_events WHERE challenge_id = ?)
       WHERE id = ? AND EXISTS (SELECT 1 FROM shared_raid_events WHERE challenge_id = ?)`
    ).bind(challenge.id, player.id, challenge.id)
  ]);

  if (!results?.[0]?.meta || results[0].meta.changes !== 1) {
    return json({ error: "این رمز مشترک را بازیکن دیگری زودتر حل کرد. دستور start را برای رمز جدید وارد کن." }, 409);
  }

  const transfer = await env.DB.prepare(
    "SELECT amount FROM shared_raid_events WHERE challenge_id = ?"
  ).bind(challenge.id).first();
  const updated = await env.DB.prepare("SELECT tokens FROM players WHERE id = ?").bind(player.id).first();
  const target = await env.DB.prepare("SELECT tokens FROM players WHERE id = ?").bind(targetId).first();
  const amount = transfer?.amount ?? 0;

  return json({
    solved: true,
    shared: true,
    mode: "raid",
    earned: amount,
    tokens: updated?.tokens ?? player.tokens,
    targetTokens: target?.tokens ?? null,
    message: amount > 0
      ? `ACCESS GRANTED — TRANSFER +${amount} B · SHARED CODE ROTATED`
      : "ACCESS GRANTED — NO TRANSFER AVAILABLE · SHARED CODE ROTATED"
  });
}

async function handleGuess(request, env, player) {
  const body = await readJson(request);
  const challengeId = typeof body?.challengeId === "string" ? body.challengeId : "";
  const guess = typeof body?.guess === "string" ? body.guess : "";
  const targetId = typeof body?.targetId === "string" ? body.targetId : "";
  if (!challengeId || !/^[A-Za-z0-9]+$/.test(guess)) {
    return json({ error: "فقط حروف انگلیسی و اعداد مجاز هستند." }, 400);
  }

  const challenge = await env.DB.prepare(
    `SELECT id, mode, secret, length, attempts
     FROM shared_challenges WHERE id = ?`
  ).bind(challengeId).first();
  if (!challenge) {
    return json({ error: "رمز مشترک دیگر فعال نیست. دستور start را برای دریافت رمز فعلی وارد کن." }, 409);
  }

  const maxGuessLength = challenge.mode === "solo" ? 11 : 15;
  if (guess.length > maxGuessLength) {
    return json({ error: `حداکثر طول حدس ${maxGuessLength} کاراکتر است.` }, 400);
  }
  if (challenge.mode === "raid" && (!targetId || targetId === player.id)) {
    return json({ error: "بازیکن هدف معتبر نیست." }, 400);
  }

  const rate = await checkGuessRate(env, player.id, challenge.mode);
  if (!rate.allowed) return json({ error: "کمی آهسته‌تر؛ دوباره تلاش کن." }, 429);

  if (guess !== challenge.secret) {
    return handleWrongGuess(env, player, challenge, guess, rate.nowMs);
  }

  if (challenge.mode === "solo") {
    return handleSoloSolve(env, player, challenge, rate.nowMs);
  }
  return handleRaidSolve(env, player, challenge, targetId);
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
  if (path === "/api/heartbeat" && method === "POST") return handleHeartbeat(env, player);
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
        console.error("API error details:", {
          name: error?.name || "Error",
          message: error?.message || String(error),
          code: error?.code || null,
          cause: error?.cause?.message || null,
          stack: error?.stack || null
        });
        return json({ error: "خطای سرور رخ داد. دوباره تلاش کن." }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  }
};
