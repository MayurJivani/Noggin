/**
 * Community Boards and the Question Pool, in Postgres.
 *
 * Postgres only: a shared library needs one shared database, and the file
 * store is for a single host on a laptop. The routes answer 503 without it.
 *
 * Every read here filters on `visibility = 'public'` and the moderation state
 * itself, rather than trusting the caller to have checked. A private board
 * can only ever be reached through `noggin_boards.id` by its owner, in
 * index.js; nothing in this file takes a private id from the public side.
 */
import { boardDerived, classifyDuplicate, newPublicId, normalise, prefixQuery, publicSnapshot, similarity } from "../pool.js"

const PAGE = 24

const questionOut = (r) => ({
  id: r.id,
  prompt: r.prompt,
  answer: r.answer,
  altAnswers: r.alt_answers,
  explanation: r.explanation,
  category: r.category,
  difficulty: r.difficulty,
  tags: r.tags,
  collections: r.collections,
  origin: r.origin,
  status: r.status,
  verification: r.verification,
  sources: r.sources,
  similarTo: r.similar_to ?? null,
  createdAt: +r.created_at,
  uses: r.uses,
  plays: r.plays,
  reports: r.reports ?? 0,
})

const boardCard = (r) => ({
  publicId: r.public_id,
  // The title as published; the column follows every autosave.
  title: r.public_meta?.title ?? r.title,
  description: r.public_meta?.description ?? "",
  author: r.public_meta?.credit || "A NOGGIN’ host",
  eventType: r.public_meta?.eventType ?? "",
  tags: r.public_meta?.tags ?? [],
  categories: r.pub_categories,
  questions: r.pub_questions,
  difficulty: r.pub_difficulty,
  stats: r.pub_stats,
  publishedAt: +r.published_at,
  updatedAt: +r.public_updated_at,
  plays: r.play_count,
  likes: r.likes ?? 0,
})

const searchText = (q) => normalise([q.prompt, q.answer, ...(q.altAnswers ?? []), ...(q.tags ?? []), q.category, q.explanation].join(" "))

export function createCommunityStore(sql) {
  /** Usage counts only boards the public can actually see. */
  async function recountUses(tx, ids) {
    if (!ids.length) return
    await tx`
      UPDATE noggin_questions q SET uses = (
        SELECT count(*) FROM noggin_question_usage u JOIN noggin_boards b ON b.id = u.board_id
        WHERE u.question_id = q.id AND b.visibility = 'public' AND b.mod_status = 'published'
      ) WHERE q.id = ANY(${ids})
    `
  }

  async function insertQuestion(tx, q) {
    const id = newPublicId("q_")
    const rows = await tx`
      INSERT INTO noggin_questions (id, prompt, answer, alt_answers, explanation, category, difficulty, tags, collections,
        origin, status, verification, sources, norm_prompt, norm_answer, search_text, similar_to, contributor_id, first_board_id, discovery_key)
      VALUES (${id}, ${q.prompt}, ${q.answer}, ${q.altAnswers ?? []}, ${q.explanation ?? ""}, ${q.category}, ${q.difficulty ?? 2},
        ${q.tags ?? []}, ${q.collections ?? []}, ${q.origin}, ${q.status}, ${q.verification}, ${tx.json(q.sources ?? [])},
        ${normalise(q.prompt)}, ${normalise(q.answer)}, ${searchText(q)}, ${q.similarTo ?? null}, ${q.contributorId ?? null},
        ${q.firstBoardId ?? null}, ${q.discoveryKey ?? null})
      ON CONFLICT DO NOTHING
      RETURNING id
    `
    return rows[0]?.id ?? null
  }

  /** Questions close enough to compare against: same answer, or sharing the question's words. */
  async function neighbours(tx, prompt, answer) {
    const words = prefixQuery(prompt)?.split(" & ").slice(0, 6).join(" | ")
    return tx`
      SELECT id, prompt, answer, status FROM noggin_questions
      WHERE norm_answer = ${normalise(answer)}
         ${words ? tx`OR to_tsvector('simple', search_text) @@ to_tsquery('simple', ${words})` : tx``}
      LIMIT 300
    `
  }

  /**
   * Link one clue of a public board to a pool question, creating it if new.
   * Returns the question id, or null if the clue is kept out of the pool.
   */
  async function resolveClue(tx, c, { ownerId, boardId, collectionsFor }) {
    if (c.poolId) {
      const [hit] = await tx`SELECT id, prompt, norm_answer, status FROM noggin_questions WHERE id = ${c.poolId}`
      // Still the same question if the answer stands or the wording barely moved.
      if (hit && hit.status !== "rejected" && (hit.norm_answer === normalise(c.answer) || similarity(hit.prompt, c.prompt) >= 0.5)) return hit.id
    }
    const [exact] = await tx`
      SELECT id, status FROM noggin_questions WHERE norm_prompt = ${normalise(c.prompt)} AND norm_answer = ${normalise(c.answer)}
    `
    if (exact) return exact.status === "rejected" || exact.status === "archived" ? null : exact.id

    const dup = classifyDuplicate(c, (await neighbours(tx, c.prompt, c.answer)).filter((q) => q.status !== "rejected"))
    return insertQuestion(tx, {
      ...c,
      origin: "community",
      // A rewording waits for a moderator; everything else is public at once, labelled as community.
      status: dup?.kind === "near" ? "pending" : "published",
      verification: "community",
      collections: collectionsFor(c),
      similarTo: dup?.id ?? null,
      contributorId: ownerId,
      firstBoardId: boardId,
    })
  }

  async function syncUsage(tx, boardId, ownerId, candidates, collectionsFor) {
    const before = (await tx`DELETE FROM noggin_question_usage WHERE board_id = ${boardId} RETURNING question_id`).map((r) => r.question_id)
    const links = {}
    for (const c of candidates) {
      const qid = await resolveClue(tx, c, { ownerId, boardId, collectionsFor })
      if (!qid) continue
      links[c.clueId] = qid
      await tx`INSERT INTO noggin_question_usage (question_id, board_id, clue_id) VALUES (${qid}, ${boardId}, ${c.clueId}) ON CONFLICT DO NOTHING`
    }
    await recountUses(tx, [...new Set([...before, ...Object.values(links)])])
    return links
  }

  /** Questions this board brought into the pool that nothing else uses any more. */
  async function dropOrphans(tx, boardId) {
    const gone = await tx`
      DELETE FROM noggin_questions q
      WHERE q.first_board_id = ${boardId} AND q.origin = 'community'
        AND NOT EXISTS (SELECT 1 FROM noggin_question_usage u WHERE u.question_id = q.id)
      RETURNING id
    `
    return gone.length
  }

  async function log(tx, kind, id, action, from, to, actorId, note = "") {
    await tx`
      INSERT INTO noggin_moderation_log (target_kind, target_id, action, from_status, to_status, actor_id, note)
      VALUES (${kind}, ${id}, ${action}, ${from}, ${to}, ${actorId ?? null}, ${note})
    `
  }

  return {
    // ── Publishing (the caller has already checked the session) ──────────────

    async publishState(boardId, ownerId) {
      const [r] = await sql`
        SELECT visibility, public_id, published_at, public_updated_at, public_meta, mod_status, play_count
        FROM noggin_boards WHERE id = ${boardId} AND owner_id = ${ownerId}
      `
      if (!r) return null
      return {
        visibility: r.visibility,
        publicId: r.visibility === "public" ? r.public_id : null,
        publishedAt: r.published_at ? +r.published_at : null,
        updatedAt: r.public_updated_at ? +r.public_updated_at : null,
        meta: r.public_meta,
        modStatus: r.mod_status,
        plays: r.play_count,
      }
    },

    /**
     * Publish, or update what is public, in one transaction: the snapshot, the
     * directory columns and the pool links all move together or not at all.
     * Returns null when the board is not this owner's.
     */
    async publish(boardId, ownerId, board, meta, collectionsFor) {
      return sql.begin(async (tx) => {
        const [row] = await tx`SELECT public_id, mod_status FROM noggin_boards WHERE id = ${boardId} AND owner_id = ${ownerId} FOR UPDATE`
        if (!row) return null
        if (row.mod_status === "archived") return { refused: "A moderator took this board down. It cannot be republished." }
        const publicId = row.public_id ?? newPublicId()
        const d = boardDerived(board, meta)
        const snapshot = publicSnapshot(board, publicId)
        meta = { ...meta, title: board.title }
        await tx`
          UPDATE noggin_boards SET
            visibility = 'public', public_id = ${publicId}, public_data = ${tx.json(snapshot)}, public_meta = ${tx.json(meta)},
            published_at = COALESCE(published_at, now()), public_updated_at = now(),
            pub_categories = ${d.categories}, pub_questions = ${d.questions}, pub_difficulty = ${d.difficulty},
            pub_stats = ${tx.json(d.stats)}, pub_text = ${d.text}
          WHERE id = ${boardId}
        `
        const links = await syncUsage(tx, boardId, ownerId, d.candidates, collectionsFor)
        // Write the pool ids into the public copy, so a copy of it keeps its attribution.
        for (const r of snapshot.rounds ?? []) for (const c of r.categories ?? []) for (const cl of c.clues ?? []) if (links[cl.id]) cl.poolId = links[cl.id]
        if (links.final && snapshot.final) snapshot.final.poolId = links.final
        await tx`UPDATE noggin_boards SET public_data = ${tx.json(snapshot)} WHERE id = ${boardId}`
        return { publicId, linked: Object.keys(links).length }
      })
    },

    /** Private again: off the directory, the link dead, its own pool questions withdrawn. */
    async unpublish(boardId, ownerId) {
      return sql.begin(async (tx) => {
        const [row] = await tx`SELECT id FROM noggin_boards WHERE id = ${boardId} AND (${ownerId}::text IS NULL OR owner_id = ${ownerId}) FOR UPDATE`
        if (!row) return false
        await tx`
          UPDATE noggin_boards SET visibility = 'private', public_id = NULL, public_data = NULL, published_at = NULL, public_updated_at = NULL
          WHERE id = ${boardId}
        `
        const used = (await tx`DELETE FROM noggin_question_usage WHERE board_id = ${boardId} RETURNING question_id`).map((r) => r.question_id)
        await tx`DELETE FROM noggin_board_marks WHERE board_id = ${boardId}`
        await dropOrphans(tx, boardId)
        await recountUses(tx, used)
        return true
      })
    },

    // ── The directory ────────────────────────────────────────────────────────

    async listBoards({ q, sort = "recent", category, difficulty, size, event, page = 1 } = {}) {
      const tsq = prefixQuery(q)
      const order = {
        played: sql`b.play_count DESC, b.published_at DESC`,
        week: sql`(SELECT count(*) FROM noggin_play_events e WHERE e.kind = 'board' AND e.target_id = b.public_id AND e.at > now() - interval '7 days') DESC, b.play_count DESC`,
        rated: sql`likes DESC, b.play_count DESC`,
        updated: sql`b.public_updated_at DESC`,
      }[sort] ?? sql`b.published_at DESC`
      const range = { small: [0, 15], medium: [16, 35], large: [36, 10000] }[size]
      const rows = await sql`
        SELECT b.public_id, b.title, b.public_meta, b.pub_categories, b.pub_questions, b.pub_difficulty, b.pub_stats,
               b.published_at, b.public_updated_at, b.play_count,
               (SELECT count(*)::int FROM noggin_board_marks m WHERE m.board_id = b.id AND m.kind = 'like') AS likes,
               count(*) OVER ()::int AS total
        FROM noggin_boards b
        WHERE b.visibility = 'public' AND b.mod_status = 'published'
          ${tsq ? sql`AND to_tsvector('simple', b.pub_text) @@ to_tsquery('simple', ${tsq})` : sql``}
          ${category ? sql`AND ${category} = ANY(b.pub_categories)` : sql``}
          ${difficulty ? sql`AND b.pub_difficulty = ${difficulty}` : sql``}
          ${range ? sql`AND b.pub_questions BETWEEN ${range[0]} AND ${range[1]}` : sql``}
          ${event ? sql`AND b.public_meta->>'eventType' = ${event}` : sql``}
        ORDER BY ${order}
        LIMIT ${PAGE} OFFSET ${(Math.max(1, page) - 1) * PAGE}
      `
      return { boards: rows.map(boardCard), total: rows[0]?.total ?? 0, page, pageSize: PAGE }
    },

    /** One public board, by its public id only. */
    async publicBoard(publicId, viewerId = null) {
      const [r] = await sql`
        SELECT b.id, b.public_id, b.title, b.public_meta, b.pub_categories, b.pub_questions, b.pub_difficulty, b.pub_stats,
               b.published_at, b.public_updated_at, b.play_count, b.public_data, b.owner_id,
               (SELECT count(*)::int FROM noggin_board_marks m WHERE m.board_id = b.id AND m.kind = 'like') AS likes
        FROM noggin_boards b
        WHERE b.public_id = ${publicId} AND b.visibility = 'public' AND b.mod_status = 'published'
      `
      if (!r) return null
      const marks = viewerId ? (await sql`SELECT kind FROM noggin_board_marks WHERE board_id = ${r.id} AND user_id = ${viewerId}`).map((m) => m.kind) : []
      const related = await sql`
        SELECT b.public_id, b.title, b.public_meta, b.pub_categories, b.pub_questions, b.pub_difficulty, b.pub_stats,
               b.published_at, b.public_updated_at, b.play_count, 0 AS likes
        FROM noggin_boards b
        WHERE b.visibility = 'public' AND b.mod_status = 'published' AND b.id <> ${r.id} AND b.pub_categories && ${r.pub_categories}
        ORDER BY cardinality(ARRAY(SELECT unnest(b.pub_categories) INTERSECT SELECT unnest(${r.pub_categories}::text[]))) DESC, b.play_count DESC
        LIMIT 4
      `
      return {
        ...boardCard(r),
        board: r.public_data,
        mine: !!viewerId && viewerId === r.owner_id,
        saved: marks.includes("save"),
        liked: marks.includes("like"),
        related: related.map(boardCard),
      }
    },

    async mark(publicId, userId, kind, on) {
      const [b] = await sql`SELECT id FROM noggin_boards WHERE public_id = ${publicId} AND visibility = 'public' AND mod_status = 'published'`
      if (!b) return false
      if (on) await sql`INSERT INTO noggin_board_marks (user_id, board_id, kind) VALUES (${userId}, ${b.id}, ${kind}) ON CONFLICT DO NOTHING`
      else await sql`DELETE FROM noggin_board_marks WHERE user_id = ${userId} AND board_id = ${b.id} AND kind = ${kind}`
      return true
    },

    async savedBoards(userId) {
      const rows = await sql`
        SELECT b.public_id, b.title, b.public_meta, b.pub_categories, b.pub_questions, b.pub_difficulty, b.pub_stats,
               b.published_at, b.public_updated_at, b.play_count, 0 AS likes
        FROM noggin_board_marks m JOIN noggin_boards b ON b.id = m.board_id
        WHERE m.user_id = ${userId} AND m.kind = 'save' AND b.visibility = 'public' AND b.mod_status = 'published'
        ORDER BY m.created_at DESC LIMIT 100
      `
      return rows.map(boardCard)
    },

    // ── The pool ─────────────────────────────────────────────────────────────

    async searchQuestions({ q, category, difficulty, sort = "recent", origin, collection, page = 1, pageSize = PAGE, exclude = [] } = {}) {
      const tsq = prefixQuery(q)
      const recent = sql`(
        (SELECT count(*) FROM noggin_play_events e WHERE e.kind = 'question' AND e.target_id = q.id AND e.at > now() - interval '7 days')
        + 3 * (SELECT count(*) FROM noggin_question_usage u WHERE u.question_id = q.id AND u.created_at > now() - interval '7 days'))`
      const order = {
        trending: sql`${recent} DESC, q.uses DESC, q.created_at DESC`,
        most: sql`q.uses DESC, q.plays DESC, q.created_at DESC`,
        least: sql`q.uses ASC, q.plays ASC, q.created_at DESC`,
        rare: sql`q.created_at ASC`,
        random: sql`random()`,
      }[sort] ?? sql`q.created_at DESC`
      const size = Math.min(60, Math.max(1, pageSize))
      const rows = await sql`
        SELECT q.*, count(*) OVER ()::int AS total,
               (SELECT count(*)::int FROM noggin_reports r WHERE r.target_kind = 'question' AND r.target_id = q.id AND r.status = 'open') AS reports
        FROM noggin_questions q
        WHERE q.status = 'published'
          ${tsq ? sql`AND to_tsvector('simple', q.search_text) @@ to_tsquery('simple', ${tsq})` : sql``}
          ${category ? sql`AND q.category = ${category}` : sql``}
          ${difficulty ? sql`AND q.difficulty = ${difficulty}` : sql``}
          ${origin ? sql`AND q.origin = ${origin}` : sql``}
          ${collection ? sql`AND ${collection} = ANY(q.collections)` : sql``}
          ${sort === "rare" ? sql`AND q.uses = 0 AND q.plays = 0` : sql``}
          ${exclude.length ? sql`AND q.id <> ALL(${exclude})` : sql``}
        ORDER BY ${order}
        LIMIT ${size} OFFSET ${sort === "random" ? 0 : (Math.max(1, page) - 1) * size}
      `
      return { questions: rows.map(questionOut), total: rows[0]?.total ?? 0, page, pageSize: size }
    },

    /** One question and the public boards using it. `any` is for moderators. */
    async question(id, { any = false } = {}) {
      const [r] = await sql`
        SELECT q.*, (SELECT count(*)::int FROM noggin_reports r WHERE r.target_kind = 'question' AND r.target_id = q.id AND r.status = 'open') AS reports
        FROM noggin_questions q WHERE q.id = ${id} ${any ? sql`` : sql`AND q.status = 'published'`}
      `
      if (!r) return null
      const boards = await sql`
        SELECT b.public_id, COALESCE(b.public_meta->>'title', b.title) AS title, b.public_meta->>'credit' AS credit
        FROM noggin_question_usage u JOIN noggin_boards b ON b.id = u.board_id
        WHERE u.question_id = ${id} AND b.visibility = 'public' AND b.mod_status = 'published'
        ORDER BY b.play_count DESC LIMIT 50
      `
      return { ...questionOut(r), boards: boards.map((b) => ({ publicId: b.public_id, title: b.title, author: b.credit || "A NOGGIN’ host" })) }
    },

    async questionsById(ids) {
      if (!ids.length) return []
      const rows = await sql`SELECT * FROM noggin_questions WHERE id = ANY(${ids}) AND status = 'published'`
      return rows.map(questionOut)
    },

    async facets() {
      const cats = await sql`SELECT category, count(*)::int AS n FROM noggin_questions WHERE status = 'published' GROUP BY category`
      const cols = await sql`SELECT c, count(*)::int AS n FROM noggin_questions, unnest(collections) c WHERE status = 'published' GROUP BY c`
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM noggin_questions WHERE status = 'published'`
      return {
        total: n,
        categories: Object.fromEntries(cats.map((r) => [r.category, r.n])),
        collections: Object.fromEntries(cols.map((r) => [r.c, r.n])),
      }
    },

    // ── Discovery ────────────────────────────────────────────────────────────

    /** Add one discovered candidate. Returns "added", "pending", "duplicate". */
    async addDiscovered(q) {
      return sql.begin(async (tx) => {
        const [seen] = await tx`SELECT id FROM noggin_questions WHERE discovery_key = ${q.discoveryKey}`
        if (seen) return "duplicate"
        const dup = classifyDuplicate(q, await neighbours(tx, q.prompt, q.answer))
        if (dup && dup.kind !== "similar") return "duplicate"
        const status = dup ? "pending" : q.status
        const id = await insertQuestion(tx, { ...q, origin: "discovered", status, similarTo: dup?.id ?? null })
        return id ? (status === "published" ? "added" : "pending") : "duplicate"
      })
    },

    async startRun(trigger) {
      const [r] = await sql`INSERT INTO noggin_discovery_runs (trigger) VALUES (${trigger}) RETURNING id`
      return r.id
    },

    async finishRun(id, result) {
      await sql`
        UPDATE noggin_discovery_runs SET status = ${result.status}, found = ${result.found}, added = ${result.added},
          duplicates = ${result.duplicates}, rejected = ${result.rejected}, errors = ${sql.json(result.errors)}, finished_at = now()
        WHERE id = ${id}
      `
    },

    async runsSince(ms) {
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM noggin_discovery_runs WHERE started_at > ${new Date(Date.now() - ms)}`
      return n
    },

    async recentRuns() {
      const rows = await sql`SELECT * FROM noggin_discovery_runs ORDER BY started_at DESC LIMIT 10`
      return rows.map((r) => ({ ...r, started_at: +r.started_at, finished_at: r.finished_at ? +r.finished_at : null }))
    },

    // ── Plays ────────────────────────────────────────────────────────────────

    async recordPlay({ publicId, questionIds = [] }) {
      await sql.begin(async (tx) => {
        if (publicId) {
          const hit = await tx`UPDATE noggin_boards SET play_count = play_count + 1 WHERE public_id = ${publicId} AND visibility = 'public' RETURNING id`
          if (hit.length) await tx`INSERT INTO noggin_play_events (kind, target_id) VALUES ('board', ${publicId})`
        }
        const ids = [...new Set(questionIds)].slice(0, 200)
        if (ids.length) {
          const hit = await tx`UPDATE noggin_questions SET plays = plays + 1 WHERE id = ANY(${ids}) RETURNING id`
          for (const { id } of hit) await tx`INSERT INTO noggin_play_events (kind, target_id) VALUES ('question', ${id})`
        }
      })
    },

    // ── Reports and moderation ───────────────────────────────────────────────

    /** Returns false when the target is not something the public can see. */
    async report({ kind, id, reason, note, reporterId }) {
      const visible =
        kind === "question"
          ? (await sql`SELECT 1 FROM noggin_questions WHERE id = ${id} AND status IN ('published', 'flagged')`).length
          : (await sql`SELECT 1 FROM noggin_boards WHERE public_id = ${id} AND visibility = 'public'`).length
      if (!visible) return false
      await sql.begin(async (tx) => {
        await tx`INSERT INTO noggin_reports (target_kind, target_id, reason, note, reporter_id) VALUES (${kind}, ${id}, ${reason}, ${note}, ${reporterId ?? null})`
        const [{ n }] = await tx`SELECT count(*)::int AS n FROM noggin_reports WHERE target_kind = ${kind} AND target_id = ${id} AND status = 'open'`
        // Three open reports take it out of view until a moderator looks.
        if (n < 3) return
        const flipped =
          kind === "question"
            ? await tx`UPDATE noggin_questions SET status = 'flagged', updated_at = now() WHERE id = ${id} AND status = 'published' RETURNING id`
            : await tx`UPDATE noggin_boards SET mod_status = 'flagged' WHERE public_id = ${id} AND mod_status = 'published' RETURNING id`
        if (flipped.length) await log(tx, kind, id, "auto-flag", "published", "flagged", null, `${n} open reports`)
        if (flipped.length && kind === "board") await recountUses(tx, (await tx`SELECT question_id FROM noggin_question_usage WHERE board_id = ${flipped[0].id}`).map((r) => r.question_id))
      })
      return true
    },

    async modQueue() {
      const questions = await sql`
        SELECT q.*, (SELECT count(*)::int FROM noggin_reports r WHERE r.target_kind = 'question' AND r.target_id = q.id AND r.status = 'open') AS reports
        FROM noggin_questions q WHERE q.status IN ('pending', 'flagged')
        ORDER BY (q.status = 'flagged') DESC, q.created_at DESC LIMIT 100
      `
      const reports = await sql`SELECT id, target_kind, target_id, reason, note, created_at FROM noggin_reports WHERE status = 'open' ORDER BY created_at DESC LIMIT 200`
      const boards = await sql`
        SELECT b.public_id, b.title, b.mod_status, b.public_meta, b.pub_categories, b.pub_questions, b.pub_difficulty, b.pub_stats,
               b.published_at, b.public_updated_at, b.play_count, 0 AS likes
        FROM noggin_boards b
        WHERE b.visibility = 'public' AND (b.mod_status <> 'published' OR b.public_id IN (SELECT target_id FROM noggin_reports WHERE target_kind = 'board' AND status = 'open'))
        LIMIT 100
      `
      const similar = questions.map((q) => q.similar_to).filter(Boolean)
      const originals = similar.length ? await sql`SELECT id, prompt, answer FROM noggin_questions WHERE id = ANY(${similar})` : []
      return {
        questions: questions.map(questionOut),
        originals: Object.fromEntries(originals.map((o) => [o.id, { prompt: o.prompt, answer: o.answer }])),
        reports: reports.map((r) => ({ id: Number(r.id), kind: r.target_kind, targetId: r.target_id, reason: r.reason, note: r.note, createdAt: +r.created_at })),
        boards: boards.map((b) => ({ ...boardCard(b), modStatus: b.mod_status })),
      }
    },

    /** Move a question or board to a moderation state, close its reports, and write it down. */
    async moderate({ kind, id, to, actorId, note = "" }) {
      return sql.begin(async (tx) => {
        let from
        if (kind === "question") {
          const [r] = await tx`SELECT status FROM noggin_questions WHERE id = ${id} FOR UPDATE`
          if (!r) return false
          from = r.status
          await tx`
            UPDATE noggin_questions SET status = ${to}, updated_at = now(),
              verification = CASE WHEN ${to} = 'published' AND verification = 'unverified' THEN 'verified' ELSE verification END
            WHERE id = ${id}
          `
        } else {
          const [r] = await tx`SELECT id, mod_status FROM noggin_boards WHERE public_id = ${id} FOR UPDATE`
          if (!r) return false
          from = r.mod_status
          await tx`UPDATE noggin_boards SET mod_status = ${to} WHERE id = ${r.id}`
          await recountUses(tx, (await tx`SELECT question_id FROM noggin_question_usage WHERE board_id = ${r.id}`).map((x) => x.question_id))
        }
        await tx`
          UPDATE noggin_reports SET status = ${to === "published" ? "dismissed" : "resolved"}, resolved_at = now(), resolved_by = ${actorId}
          WHERE target_kind = ${kind} AND target_id = ${id} AND status = 'open'
        `
        await log(tx, kind, id, "status", from, to, actorId, note)
        return true
      })
    },

    async modLog() {
      const rows = await sql`SELECT * FROM noggin_moderation_log ORDER BY created_at DESC LIMIT 100`
      return rows.map((r) => ({ id: Number(r.id), kind: r.target_kind, targetId: r.target_id, action: r.action, from: r.from_status, to: r.to_status, note: r.note, at: +r.created_at }))
    },

    /** Retention: play events after 180 days, closed reports after a year. */
    async sweep() {
      await sql`DELETE FROM noggin_play_events WHERE at < now() - interval '180 days'`
      await sql`DELETE FROM noggin_reports WHERE status <> 'open' AND resolved_at < now() - interval '365 days'`
      await sql`DELETE FROM noggin_discovery_runs WHERE started_at < now() - interval '90 days'`
    },
  }
}
