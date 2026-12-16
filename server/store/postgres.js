/**
 * The Postgres backend. Same driver Chorus uses (postgres-js), no ORM — the
 * whole schema is two tables of jsonb, and `server/schema.sql` is short enough
 * to read in one sitting.
 *
 * Boards and rooms are documents: always read and written whole, by one host at
 * a time. Shredding them into category and clue tables would buy joins nobody
 * performs and cost a migration every time a clue grows a field. The columns
 * beside `data` exist so the pickers can list without parsing every document.
 */
import { readFileSync } from "node:fs"
import postgres from "postgres"
import { boardSummary, roomSummary, safeKey } from "./files.js"
import { createCommunityStore } from "./community.js"

export async function createPostgresStore(url, sql = postgres(url, { max: 8, onnotice: () => {} })) {
  // The image can ship before deploy.sh reruns schema.sql, and a refused boot
  // falls back to the empty file store. schema.sql is all IF NOT EXISTS, so apply it here.
  try {
    await sql.unsafe(readFileSync(new URL("../schema.sql", import.meta.url), "utf8")).simple()
  } catch (err) {
    console.error(`[noggin] could not apply schema.sql (${err.message})`)
  }

  // Fail here rather than at the first save. A host who set DATABASE_URL and
  // forgot to run schema.sql should be told at boot, not halfway through a game.
  const [{ ok }] = await sql`
    SELECT to_regclass('public.noggin_boards')   IS NOT NULL
       AND to_regclass('public.noggin_rooms')    IS NOT NULL
       AND to_regclass('public.noggin_users')    IS NOT NULL
       AND to_regclass('public.noggin_sessions') IS NOT NULL
       AND to_regclass('public.noggin_results')  IS NOT NULL
       AND to_regclass('public.noggin_clues')    IS NOT NULL
       AND to_regclass('public.noggin_email_tokens') IS NOT NULL AS ok
  `
  if (!ok) {
    await sql.end({ timeout: 5 }).catch(() => {})
    throw new Error('tables missing — run:  psql "$DATABASE_URL" -f server/schema.sql')
  }

  return {
    kind: "postgres",
    community: createCommunityStore(sql),
    describe: () => `postgres (${url.replace(/\/\/[^@]*@/, "//***@")})`,

    async saveBoard(board) {
      const id = safeKey(board?.id)
      if (!id) return null
      const saved = { ...board, id, updatedAt: Date.now() }
      await sql`
        INSERT INTO noggin_boards (id, owner_id, title, data, updated_at)
        VALUES (${id}, ${saved.ownerId ?? null}, ${saved.title ?? "Untitled Game"}, ${sql.json(saved)}, now())
        ON CONFLICT (id) DO UPDATE
          SET owner_id = EXCLUDED.owner_id, title = EXCLUDED.title, data = EXCLUDED.data, updated_at = now()
      `
      return saved
    },

    async loadBoard(id) {
      const key = safeKey(id)
      if (!key) return null
      const rows = await sql`SELECT data FROM noggin_boards WHERE id = ${key}`
      return rows[0]?.data ?? null
    },

    async deleteBoard(id) {
      const key = safeKey(id)
      if (!key) return false
      const rows = await sql`DELETE FROM noggin_boards WHERE id = ${key} RETURNING id`
      return rows.length > 0
    },

    async listBoards(ownerId) {
      if (!ownerId) return []
      const rows = await sql`
        SELECT data, visibility FROM noggin_boards WHERE owner_id = ${ownerId} ORDER BY updated_at DESC LIMIT 200
      `
      return rows.map((r) => ({ ...boardSummary(r.data), visibility: r.visibility }))
    },

    async saveRoom(snapshot) {
      const code = safeKey(snapshot?.code).toUpperCase()
      if (!code) return null
      const saved = { ...snapshot, code, savedAt: Date.now() }
      await sql`
        INSERT INTO noggin_rooms (code, owner_id, title, phase, round_index, players, data, saved_at)
        VALUES (
          ${code},
          ${saved.ownerId ?? null},
          ${saved.title ?? saved.board?.title ?? "Untitled Game"},
          ${saved.phase ?? "lobby"},
          ${saved.roundIndex ?? 0},
          ${saved.players?.length ?? 0},
          ${sql.json(saved)},
          now()
        )
        ON CONFLICT (code) DO UPDATE
          SET owner_id = EXCLUDED.owner_id,
              title = EXCLUDED.title,
              phase = EXCLUDED.phase,
              round_index = EXCLUDED.round_index,
              players = EXCLUDED.players,
              data = EXCLUDED.data,
              saved_at = now()
      `
      return saved
    },

    async loadRoom(code) {
      const key = safeKey(code).toUpperCase()
      if (!key) return null
      const rows = await sql`SELECT data FROM noggin_rooms WHERE code = ${key}`
      return rows[0]?.data ?? null
    },

    async deleteRoom(code) {
      const key = safeKey(code).toUpperCase()
      if (!key) return false
      const rows = await sql`DELETE FROM noggin_rooms WHERE code = ${key} RETURNING code`
      return rows.length > 0
    },

    /** Delete saved games older than `cutoff` (epoch ms). One statement. */
    // ── The clue bank ────────────────────────────────────────────────────────

    async saveClue(clue) {
      await sql`
        INSERT INTO noggin_clues (id, owner_id, category, prompt, answer, data, saved_at)
        VALUES (${clue.id}, ${clue.ownerId ?? null}, ${clue.category ?? ""}, ${clue.prompt ?? ""},
                ${clue.answer ?? ""}, ${sql.json(clue)}, now())
        ON CONFLICT (id) DO UPDATE SET
          category = EXCLUDED.category, prompt = EXCLUDED.prompt,
          answer = EXCLUDED.answer, data = EXCLUDED.data, saved_at = now()
      `
      return clue
    },

    async listClues(ownerId) {
      if (!ownerId) return []
      const rows = await sql`
        SELECT data FROM noggin_clues WHERE owner_id = ${ownerId} ORDER BY saved_at DESC LIMIT 500
      `
      return rows.map((r) => r.data)
    },

    async deleteClue(id) {
      const rows = await sql`DELETE FROM noggin_clues WHERE id = ${id} RETURNING id`
      return rows.length > 0
    },

    // ── Results ──────────────────────────────────────────────────────────────

    async saveResult(summary) {
      const id = `${summary.code}-${summary.endedAt}`
      await sql`
        INSERT INTO noggin_results (id, owner_id, code, title, winner, data, ended_at)
        VALUES (${id}, ${summary.ownerId ?? null}, ${summary.code}, ${summary.title ?? "Untitled Game"},
                ${summary.winner ?? null}, ${sql.json(summary)}, ${new Date(summary.endedAt)})
        ON CONFLICT (id) DO NOTHING
      `
      return { ...summary, id }
    },

    async listResults(ownerId) {
      if (!ownerId) return []
      const rows = await sql`
        SELECT id, code, title, winner, ended_at FROM noggin_results
        WHERE owner_id = ${ownerId} ORDER BY ended_at DESC LIMIT 100
      `
      return rows.map((r) => ({ id: r.id, code: r.code, title: r.title, winner: r.winner, endedAt: +r.ended_at }))
    },

    async loadResult(id) {
      const rows = await sql`SELECT data FROM noggin_results WHERE id = ${id}`
      return rows[0] ? { ...rows[0].data, id } : null
    },

    async sweepRooms(cutoff) {
      const rows = await sql`
        DELETE FROM noggin_rooms WHERE saved_at < ${new Date(cutoff)} RETURNING code
      `
      return rows.length
    },

    async listRooms(ownerId) {
      if (!ownerId) return []
      const rows = await sql`
        SELECT data FROM noggin_rooms WHERE owner_id = ${ownerId} ORDER BY saved_at DESC LIMIT 100
      `
      return rows.map((r) => roomSummary(r.data))
    },

    // ── Accounts ─────────────────────────────────────────────────────────────

    async createUser(user) {
      // ON CONFLICT DO NOTHING rather than a read-then-write: the unique index
      // on email is the only thing that can settle a race between two signups.
      const rows = await sql`
        INSERT INTO noggin_users (id, email, name, password_hash, recovery_hash, club_sub)
        VALUES (${user.id}, ${user.email}, ${user.name}, ${user.passwordHash ?? null}, ${user.recoveryHash ?? null}, ${user.clubSub ?? null})
        ON CONFLICT (email) DO NOTHING
        RETURNING id
      `
      return rows.length ? user : null
    },

    async findUserByEmail(email) {
      const rows = await sql`
        SELECT id, email, name, password_hash, recovery_hash, club_sub FROM noggin_users WHERE email = ${String(email ?? "").toLowerCase()}
      `
      return rows[0]
        ? {
            id: rows[0].id,
            email: rows[0].email,
            name: rows[0].name,
            passwordHash: rows[0].password_hash,
            recoveryHash: rows[0].recovery_hash,
            clubSub: rows[0].club_sub,
          }
        : null
    },

    /** Only the fields a reset touches. Everything else is read-only from here. */
    async updateUser(id, patch) {
      const rows = await sql`
        UPDATE noggin_users SET
          password_hash = COALESCE(${patch.passwordHash ?? null}, password_hash),
          recovery_hash = COALESCE(${patch.recoveryHash ?? null}, recovery_hash),
          name          = COALESCE(${patch.name ?? null}, name),
          club_sub      = COALESCE(${patch.clubSub ?? null}, club_sub)
        WHERE id = ${String(id ?? "")}
        RETURNING id, email, name
      `
      return rows[0] ?? null
    },

    /**
     * Turn out every session this account has.
     *
     * A password reset that leaves the old sessions alive has not reset
     * anything — whoever prompted the reset is still signed in somewhere.
     */
    async deleteSessionsForUser(userId) {
      const rows = await sql`DELETE FROM noggin_sessions WHERE user_id = ${String(userId ?? "")} RETURNING token_hash`
      return rows.length
    },

    async findUserById(id) {
      const rows = await sql`SELECT id, email, name, club_sub AS "clubSub" FROM noggin_users WHERE id = ${String(id ?? "")}`
      return rows[0] ?? null
    },

    async findUserByClubSub(sub) {
      const rows = await sql`SELECT id, email, name, club_sub AS "clubSub" FROM noggin_users WHERE club_sub = ${String(sub ?? "")}`
      return rows[0] ?? null
    },

    async countUsers() {
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM noggin_users`
      return n
    },

    async createSession(tokenHash, userId, expiresAt) {
      await sql`
        INSERT INTO noggin_sessions (token_hash, user_id, expires_at)
        VALUES (${tokenHash}, ${userId}, ${new Date(expiresAt)})
        ON CONFLICT (token_hash) DO NOTHING
      `
      // Opportunistic cleanup — cheap, indexed, and saves needing a cron.
      await sql`DELETE FROM noggin_sessions WHERE expires_at < now()`
      return true
    },

    async findSession(tokenHash) {
      const rows = await sql`
        SELECT user_id, expires_at FROM noggin_sessions
        WHERE token_hash = ${tokenHash} AND expires_at > now()
      `
      return rows[0] ? { userId: rows[0].user_id, expiresAt: new Date(rows[0].expires_at).getTime() } : null
    },

    async deleteSession(tokenHash) {
      const rows = await sql`DELETE FROM noggin_sessions WHERE token_hash = ${tokenHash} RETURNING token_hash`
      return rows.length > 0
    },

    /** A new link of one kind voids the older unused ones, so only the latest email works. */
    async createEmailToken(userId, kind, tokenHash, expiresAt) {
      await sql.begin(async (tx) => {
        await tx`UPDATE noggin_email_tokens SET used_at = now() WHERE user_id = ${userId} AND kind = ${kind} AND used_at IS NULL`
        await tx`
          INSERT INTO noggin_email_tokens (user_id, kind, token_hash, expires_at)
          VALUES (${userId}, ${kind}, ${tokenHash}, ${new Date(expiresAt)})
        `
      })
      return true
    },

    /** Spend a link. One statement, so two clicks racing cannot both win. Returns the user id or null. */
    async consumeEmailToken(tokenHash, kind) {
      const rows = await sql`
        UPDATE noggin_email_tokens SET used_at = now()
        WHERE token_hash = ${tokenHash} AND kind = ${kind} AND used_at IS NULL AND expires_at > now()
        RETURNING user_id
      `
      return rows[0]?.user_id ?? null
    },

    async close() {
      await sql.end({ timeout: 5 }).catch(() => {})
    },
  }
}
