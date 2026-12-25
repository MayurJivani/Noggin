/**
 * HTTP routes for the Question Pool, Community Boards and moderation.
 *
 * Read routes are public and only ever return published material. Every write
 * checks the session here, then the store re-checks ownership in its own
 * WHERE clause, so a bug in one layer is not enough to publish someone
 * else's board.
 */
import { Throttle, clientIp } from "./throttle.js"
import { CATEGORIES, COLLECTIONS, EVENT_TYPES, REPORT_REASONS, clean, cleanCategory, cleanDifficulty, cleanPublishMeta, copyOfPublic, suggestCollections, validateCandidate } from "./pool.js"
import { discover } from "./discovery.js"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"

const readLimit = new Throttle({ limit: 240, windowMs: 60_000, maxKeys: 20_000 })
const reportLimit = new Throttle({ limit: 10, windowMs: 60 * 60_000 })
const writeLimit = new Throttle({ limit: 60, windowMs: 60_000 })
const discoverLimit = new Throttle({ limit: 3, windowMs: 60 * 60_000 })

const ID = /^[\w-]{1,64}$/
const SORTS_Q = ["recent", "trending", "most", "least", "rare", "random"]
const SORTS_B = ["recent", "played", "week", "rated", "updated"]

/** Count one hit against a bucket; returns the wait if it is already full. */
function spend(bucket, key) {
  const wait = bucket.retryAfter(key)
  if (!wait) bucket.fail(key)
  return wait
}

/**
 * @returns {Promise<boolean>} whether the request was one of these routes
 */
export async function handleCommunity(req, res, url, me, { store, json, readBody, isAdmin, uid, tooMany }) {
  const p = url.pathname
  const owned = p.startsWith("/boards/") && p.endsWith("/publish")
  if (!p.startsWith("/api/pool") && !p.startsWith("/api/community") && !p.startsWith("/api/reports") && !p.startsWith("/api/mod") && !owned) return false

  const ip = clientIp(req) ?? "unknown"
  const who = me?.id ?? ip
  const wait = spend(req.method === "GET" ? readLimit : writeLimit, who)
  if (wait) return tooMany(res, req, wait), true

  const c = store.community
  if (!c) return json(res, 503, { error: "The community library needs the Postgres store." }), true

  const body = async (limit = 16 * 1024) => {
    try {
      return JSON.parse(await readBody(req, limit))
    } catch {
      return null
    }
  }
  const q = (k) => url.searchParams.get(k) ?? ""
  const page = Math.min(500, Math.max(1, Number(q("page")) || 1))

  // ── Publishing: owner only ────────────────────────────────────────────────
  if (owned) {
    if (!me) return json(res, 401, { error: "sign in" }), true
    const id = decodeURIComponent(p.slice("/boards/".length, -"/publish".length))
    if (!ID.test(id)) return json(res, 400, { error: "bad board id" }), true
    const board = await store.loadBoard(id)
    // The same answer for "not yours" and "not there", so ids cannot be probed.
    if (!board || board.ownerId !== me.id) return json(res, 404, { error: "no such board" }), true

    if (req.method === "GET") return json(res, 200, await c.publishState(id, me.id)), true
    if (req.method === "DELETE") return json(res, 200, { unpublished: await c.unpublish(id, me.id) }), true
    if (req.method === "PUT") {
      const payload = await body()
      if (payload?.confirm !== true) return json(res, 400, { error: "Confirm you have the right to publish this board." }), true
      if (!board.title?.trim() || board.title === "Untitled Game") return json(res, 400, { error: "Give the board a title before publishing it." }), true
      const meta = cleanPublishMeta(payload.meta)
      const out = await c.publish(id, me.id, board, meta, suggestCollections)
      if (!out) return json(res, 404, { error: "no such board" }), true
      if (out.refused) return json(res, 403, { error: out.refused }), true
      console.log(`[community] ${me.email} published ${id} as ${out.publicId}`)
      return json(res, 200, { ...out, state: await c.publishState(id, me.id) }), true
    }
    return json(res, 405, { error: "method" }), true
  }

  // ── The pool ──────────────────────────────────────────────────────────────
  if (p === "/api/pool/meta" && req.method === "GET") {
    return json(res, 200, { categories: CATEGORIES, collections: COLLECTIONS, reasons: REPORT_REASONS, eventTypes: EVENT_TYPES, facets: await c.facets() }), true
  }

  if (p === "/api/pool/questions" && req.method === "GET") {
    const ids = q("ids")
    if (ids) return json(res, 200, { questions: await c.questionsById(ids.split(",").filter((x) => ID.test(x)).slice(0, 60)) }), true
    const sort = SORTS_Q.includes(q("sort")) ? q("sort") : "recent"
    const origin = ["community", "discovered"].includes(q("origin")) ? q("origin") : null
    const collection = COLLECTIONS.some((x) => x.id === q("collection")) ? q("collection") : null
    const exclude = q("exclude").split(",").filter((x) => ID.test(x)).slice(0, 200)
    const out = await c.searchQuestions({
      q: q("q").slice(0, 120),
      category: cleanCategory(q("category")),
      difficulty: cleanDifficulty(q("difficulty")),
      sort,
      origin,
      collection,
      page,
      pageSize: Number(q("size")) || undefined,
      exclude,
    })
    return json(res, 200, out), true
  }

  const qm = p.match(/^\/api\/pool\/questions\/([\w-]{1,64})$/)
  if (qm && req.method === "GET") {
    const out = await c.question(qm[1])
    return out ? json(res, 200, { question: out }) : json(res, 404, { error: "no such question" }), true
  }

  // ── Community boards ──────────────────────────────────────────────────────
  if (p === "/api/community/boards" && req.method === "GET") {
    const size = ["small", "medium", "large"].includes(q("size")) ? q("size") : null
    return json(
      res,
      200,
      await c.listBoards({
        q: q("q").slice(0, 120),
        sort: SORTS_B.includes(q("sort")) ? q("sort") : "recent",
        category: cleanCategory(q("category")),
        difficulty: cleanDifficulty(q("difficulty")),
        size,
        event: EVENT_TYPES.includes(q("event")) ? q("event") : null,
        page,
      }),
    ), true
  }

  if (p === "/api/community/saved" && req.method === "GET") {
    if (!me) return json(res, 401, { error: "sign in" }), true
    return json(res, 200, { boards: await c.savedBoards(me.id) }), true
  }

  const bm = p.match(/^\/api\/community\/boards\/([\w-]{1,64})(\/copy|\/mark)?$/)
  if (bm) {
    const [, publicId, action] = bm
    if (!action && req.method === "GET") {
      const out = await c.publicBoard(publicId, me?.id)
      return out ? json(res, 200, { board: out }) : json(res, 404, { error: "This board is not public." }), true
    }
    if (req.method !== "POST") return json(res, 405, { error: "method" }), true
    if (!me) return json(res, 401, { error: "sign in" }), true

    if (action === "/mark") {
      const payload = await body(1024)
      if (!["save", "like"].includes(payload?.kind)) return json(res, 400, { error: "bad mark" }), true
      const ok = await c.mark(publicId, me.id, payload.kind, payload.on !== false)
      return ok ? json(res, 200, { ok }) : json(res, 404, { error: "This board is not public." }), true
    }

    // A copy in the caller's own workspace. The original is only ever read.
    const pub = await c.publicBoard(publicId)
    if (!pub) return json(res, 404, { error: "This board is not public." }), true
    const payload = (await body(1024)) ?? {}
    const title = payload.as === "play" ? pub.title : `${pub.title} (from Community)`
    const copy = copyOfPublic(pub.board, { publicId, title: clean(title, 80) }, uid)
    copy.ownerId = me.id
    const saved = await store.saveBoard(copy)
    return json(res, 200, { id: saved.id }), true
  }

  // ── Reports: anyone, rate-limited, no identifier kept for visitors ───────
  if (p === "/api/reports" && req.method === "POST") {
    const w = spend(reportLimit, who)
    if (w) return tooMany(res, req, w), true
    const payload = await body(4 * 1024)
    const kind = ["question", "board"].includes(payload?.kind) ? payload.kind : null
    const id = ID.test(payload?.id ?? "") ? payload.id : null
    const reason = Object.hasOwn(REPORT_REASONS, payload?.reason ?? "") ? payload.reason : null
    if (!kind || !id || !reason) return json(res, 400, { error: "Pick what is wrong." }), true
    const ok = await c.report({ kind, id, reason, note: clean(payload.note, 500), reporterId: me?.id })
    return ok ? json(res, 200, { ok }) : json(res, 404, { error: "Nothing to report there." }), true
  }

  // ── Moderation: admins only ───────────────────────────────────────────────
  if (p.startsWith("/api/mod")) {
    if (!isAdmin(me)) return json(res, 403, { error: "Admins only." }), true
    if (p === "/api/mod/queue" && req.method === "GET") return json(res, 200, { ...(await c.modQueue()), runs: await c.recentRuns() }), true
    if (p === "/api/mod/log" && req.method === "GET") return json(res, 200, { log: await c.modLog() }), true
    if (p === "/api/mod/question" && req.method === "GET") {
      const out = ID.test(q("id")) && (await c.question(q("id"), { any: true }))
      return out ? json(res, 200, { question: out }) : json(res, 404, { error: "no such question" }), true
    }
    if (p === "/api/mod/action" && req.method === "POST") {
      const payload = await body(4 * 1024)
      const kind = ["question", "board"].includes(payload?.kind) ? payload.kind : null
      const allowed = kind === "board" ? ["published", "flagged", "archived"] : ["pending", "published", "flagged", "rejected", "archived"]
      if (!kind || !ID.test(payload?.id ?? "") || !allowed.includes(payload?.to)) return json(res, 400, { error: "bad action" }), true
      const ok = await c.moderate({ kind, id: payload.id, to: payload.to, actorId: me.id, note: clean(payload.note, 300) })
      return ok ? json(res, 200, { ok }) : json(res, 404, { error: "not found" }), true
    }
    if (p === "/api/mod/discover" && req.method === "POST") {
      const w = spend(discoverLimit, "all")
      if (w) return tooMany(res, req, w), true
      return json(res, 200, { result: await discover(c, { trigger: `admin:${me.email}` }) }), true
    }
    return json(res, 404, { error: "no such route" }), true
  }

  return json(res, 404, { error: "no such route" }), true
}

/**
 * Background discovery: once shortly after boot, then every few hours, never
 * more than `perDay` runs in 24 hours whatever restarts in between. It only
 * awaits network and database I/O, so a running game never waits on it.
 */
export function scheduleDiscovery(store, { everyMs = 6 * 60 * 60_000, perDay = 4 } = {}) {
  if (!store.community || process.env.NOGGIN_DISCOVERY === "0") return null
  const tick = async () => {
    try {
      if ((await store.community.runsSince(24 * 60 * 60_000)) >= perDay) return
      const r = await discover(store.community)
      console.log(`[discovery] ${r.status}: ${r.added} added, ${r.duplicates} duplicates, ${r.rejected} rejected, ${r.errors.length} source errors`)
      await store.community.sweep()
    } catch (err) {
      console.error(`[discovery] ${err.message}`)
    }
  }
  setTimeout(tick, 2 * 60_000).unref()
  return setInterval(tick, everyMs).unref()
}

/** The starter pool shipped in server/seed/*.json, one file per category. */
export function seedQuestions(dir = new URL("./seed/", import.meta.url)) {
  const out = []
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && !f.endsWith(".draft.json")).sort()) {
    const slug = file.slice(0, -5)
    const category = CATEGORIES.find((c) => c.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-") === slug)
    if (!category) continue
    for (const raw of JSON.parse(readFileSync(new URL(file, dir), "utf8"))) {
      const q = {
        prompt: clean(raw.prompt, 600),
        answer: clean(raw.answer, 120),
        altAnswers: (raw.altAnswers ?? []).map((a) => clean(a, 120)).filter(Boolean).slice(0, 8),
        explanation: clean(raw.explanation, 600),
        difficulty: cleanDifficulty(raw.difficulty),
        category,
        status: "published",
        verification: "unverified",
        sources: [],
      }
      q.discoveryKey = `seed:${slug}:${createHash("sha1").update(`${q.prompt}|${q.answer}`).digest("hex").slice(0, 16)}`
      if (!validateCandidate(q).length) out.push(q)
    }
  }
  return out
}

/**
 * Loads the starter pool once per boot. Already-seeded questions are skipped on
 * their discovery key, so a restart adds only what is new in the files.
 * shortcut: one lookup per question each boot (~1600), fine at this size; mark the seed version in the DB if it grows 10x.
 */
export async function seedPool(store) {
  if (!store.community || process.env.NOGGIN_SEED === "0") return
  let added = 0
  for (const q of seedQuestions()) if ((await store.community.addDiscovered(q)) !== "duplicate") added++
  if (added) console.log(`[pool] seeded ${added} starter questions`)
}
