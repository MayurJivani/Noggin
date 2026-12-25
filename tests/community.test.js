import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import postgres from "postgres"

import { discover } from "../server/discovery.js"
import { createPostgresStore } from "../server/store/postgres.js"

/**
 * Community Boards and the Question Pool against a real Postgres and a real relay.
 *
 * Needs a scratch database it is allowed to wipe:
 *
 *   NOGGIN_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:5499/noggin npm test
 *
 * Skipped without one, so `npm test` still runs on a machine with no Postgres.
 */
const DB = process.env.NOGGIN_TEST_DATABASE_URL
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PORT = 4396
const BASE = `http://127.0.0.1:${PORT}`
const ADMIN = "mayur@futile.studio"

let server
let dataDir
let sql
const jar = {}

const skip = !DB && "set NOGGIN_TEST_DATABASE_URL to run the Postgres integration tests"

before(async () => {
  if (!DB) return
  sql = postgres(DB, { onnotice: () => {} })
  await sql.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public;")
  dataDir = mkdtempSync(path.join(tmpdir(), "noggin-community-"))
  server = spawn(process.execPath, [path.join(ROOT, "server", "index.js")], {
    env: {
      ...process.env,
      NOGGIN_PORT: String(PORT),
      DATABASE_URL: DB,
      NOGGIN_ALLOW_SIGNUP: "1",
      NOGGIN_DISCOVERY: "0",
      NOGGIN_SEED: "0",
      NOGGIN_UPLOAD_DIR: path.join(dataDir, "uploads"),
    },
    stdio: ["ignore", "ignore", "inherit"],
  })
  for (let i = 0; i < 80; i++) {
    if (await fetch(`${BASE}/net`).then((r) => r.ok, () => false)) break
    await new Promise((r) => setTimeout(r, 100))
  }
  for (const [who, email] of [["admin", ADMIN], ["ann", "ann@example.com"], ["bob", "bob@example.com"], ["cat", "cat@example.com"]]) {
    const res = await fetch(`${BASE}/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correct horse battery", name: who }),
    })
    assert.equal(res.status, 200)
    jar[who] = res.headers.get("set-cookie").split(";")[0]
  }
})

after(async () => {
  if (server) {
    await new Promise((resolve) => {
      server.once("exit", resolve)
      server.kill("SIGTERM")
      setTimeout(resolve, 3000).unref()
    })
  }
  await sql?.end({ timeout: 5 })
  if (dataDir) rmSync(dataDir, { recursive: true, force: true })
})

async function call(method, url, { as, body } = {}) {
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: { ...(as ? { Cookie: jar[as] } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, body: await res.json().catch(() => null) }
}

const clue = (id, prompt, answer, extra = {}) => ({ id, value: 200, prompt, answer, ...extra })
function board(id, title, clues, extra = {}) {
  return {
    id,
    title,
    rounds: [{ id: `${id}-r`, name: "Round 1", values: [200, 400, 600], categories: [{ id: `${id}-cat`, title: "World capitals", clues }] }],
    ...extra,
  }
}
const save = (as, b) => call("PUT", `/boards/${b.id}`, { as, body: b })
const publish = (as, id, meta = {}) => call("PUT", `/boards/${id}/publish`, { as, body: { confirm: true, meta } })
const searchPool = (qs) => call("GET", `/api/pool/questions?${new URLSearchParams(qs)}`).then((r) => r.body.questions)
const directory = (qs = {}) => call("GET", `/api/community/boards?${new URLSearchParams(qs)}`).then((r) => r.body)

const ANN = board("ann-board", "Ann's Atlas Night", [
  clue("a1", "Which city is the capital of Australia?", "Canberra"),
  clue("a2", "Which river flows through Baghdad?", "Tigris"),
  clue("a3", "Mount Kosciuszko is the highest peak in which country?", "Australia", { media: { kind: "image", url: "/files/x.png" } }),
])

test("boards are private by default and nothing private reaches the public side", { skip }, async () => {
  assert.equal((await save("ann", ANN)).status, 200)
  assert.equal((await save("ann", board("ann-secret", "Secret Board", [clue("s1", "What is the codename of the secret project?", "Bluebird")]))).status, 200)

  assert.equal((await call("GET", "/boards/ann-board/publish", { as: "ann" })).body.visibility, "private")
  assert.equal((await directory()).total, 0)
  assert.equal((await searchPool({ q: "Canberra" })).length, 0)
  assert.equal((await call("GET", "/api/community/boards/ann-board")).status, 404, "private id is not a public id")
  assert.equal((await call("GET", "/boards/ann-board")).status, 403, "the private route still wants its owner")
})

test("only the owner can publish, and only with explicit consent", { skip }, async () => {
  assert.equal((await call("PUT", "/boards/ann-board/publish", { body: { confirm: true } })).status, 401)
  assert.equal((await publish("bob", "ann-board")).status, 404, "someone else's board looks absent")
  assert.equal((await call("DELETE", "/boards/ann-board/publish", { as: "bob" })).status, 404)
  assert.equal((await call("PUT", "/boards/ann-board/publish", { as: "ann", body: { meta: {} } })).status, 400, "no confirmation, no publish")
  assert.equal((await call("GET", "/boards/ann-board/publish", { as: "ann" })).body.visibility, "private")
  // Bob cannot overwrite it through the plain save route either.
  assert.equal((await save("bob", { ...ANN, title: "Hijacked" })).status, 403)
})

let annPublic
test("publishing lists the board, feeds the pool and counts usage", { skip }, async () => {
  const res = await publish("ann", "ann-board", {
    description: "Capitals <b>and</b> rivers",
    credit: "Ann",
    tags: ["Geography", "<script>alert(1)</script>"],
    eventType: "Pub quiz; DROP TABLE",
    categoryMap: { "ann-board-cat": "Geography" },
  })
  assert.equal(res.status, 200)
  annPublic = res.body.publicId
  assert.match(annPublic, /^[\w-]{16}$/, "random, not derived from the private id")
  assert.notEqual(annPublic, "ann-board")

  const dir = await directory()
  assert.equal(dir.total, 1)
  const card = dir.boards[0]
  assert.equal(card.title, "Ann's Atlas Night")
  assert.equal(card.description, "Capitals <b>and</b> rivers", "stored as text, rendered as text")
  assert.deepEqual(card.tags, ["geography", "scriptalert1script"])
  assert.equal(card.eventType, "", "unknown event types are dropped")
  assert.equal(card.author, "Ann")
  assert.ok(!JSON.stringify(dir).includes("ann@example.com"), "no email in the directory")
  assert.ok(!JSON.stringify(dir).includes("ann-board"), "no private id in the directory")

  assert.equal((await directory({ q: "atlas" })).total, 1, "search by title")
  assert.equal((await directory({ q: "capitals" })).total, 1, "search by description")
  assert.equal((await directory({ category: "Geography" })).total, 1)
  assert.equal((await directory({ category: "Music" })).total, 0)

  const found = await searchPool({ q: "canberra" })
  assert.equal(found.length, 1, "searchable by answer")
  assert.equal(found[0].uses, 1)
  assert.equal(found[0].origin, "community")
  assert.equal(found[0].verification, "community")
  assert.equal(found[0].category, "Geography")
  assert.equal((await searchPool({ q: "baghd" })).length, 1, "prefix search on the question")
  assert.equal((await searchPool({ q: "Kosciuszko" })).length, 0, "media clues stay out of the pool")
  assert.equal((await searchPool({ q: "Bluebird" })).length, 0, "private boards never feed the pool")
  assert.equal((await searchPool({ category: "Geography" })).length, 2)
  assert.equal((await searchPool({ category: "Music" })).length, 0)
  assert.equal((await searchPool({ difficulty: 1 })).length, 1, "first row is easy")
  assert.equal((await searchPool({ difficulty: 2 })).length, 1)

  const detail = (await call("GET", `/api/pool/questions/${found[0].id}`)).body.question
  assert.deepEqual(detail.boards, [{ publicId: annPublic, title: "Ann's Atlas Night", author: "Ann" }])

  const pub = (await call("GET", `/api/community/boards/${annPublic}`)).body.board
  assert.equal(pub.board.id, annPublic)
  assert.equal(pub.board.ownerId, undefined)
  assert.equal(pub.board.rounds[0].categories[0].clues[0].poolId, found[0].id, "the public copy carries pool ids")
})

test("reusing a pool question by id counts as a second use, not a new question", { skip }, async () => {
  const [q] = await searchPool({ q: "canberra" })
  const bob = board("bob-board", "Bob's Travel Quiz", [
    // Reworded slightly, but taken from the pool: the id is what links it.
    clue("b1", "Which city is Australia's capital?", "Canberra", { poolId: q.id }),
    clue("b2", "What is the capital of Peru?", "Lima"),
  ])
  await save("bob", bob)
  assert.equal((await publish("bob", "bob-board", { credit: "" })).status, 200)
  const [again] = await searchPool({ q: "canberra" })
  assert.equal(again.id, q.id)
  assert.equal(again.uses, 2)
  const detail = (await call("GET", `/api/pool/questions/${q.id}`)).body.question
  assert.equal(detail.boards.length, 2)
  assert.ok(detail.boards.some((b) => b.author === "A NOGGIN’ host"), "no credit means no name, never the account name")
  assert.equal((await searchPool({ sort: "most" }))[0].id, q.id)
  assert.equal((await searchPool({ sort: "least" })).at(-1).id, q.id)
})

test("an exact duplicate on another board links to the existing question", { skip }, async () => {
  await save("cat", board("cat-board", "Cat's Quiz", [clue("c1", "  which city is the CAPITAL of australia ", "canberra!")]))
  await publish("cat", "cat-board")
  const hits = await searchPool({ q: "canberra" })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].uses, 3)
})

test("edits stay private until the owner updates the public copy", { skip }, async () => {
  await save("ann", { ...ANN, title: "Ann's Atlas Night II", rounds: [{ ...ANN.rounds[0], categories: [{ ...ANN.rounds[0].categories[0], clues: [...ANN.rounds[0].categories[0].clues, clue("a4", "What is the longest river in Africa?", "Nile")] }] }] })
  assert.equal((await call("GET", `/api/community/boards/${annPublic}`)).body.board.title, "Ann's Atlas Night")
  assert.equal((await searchPool({ q: "nile" })).length, 0)

  const res = await publish("ann", "ann-board", { credit: "Ann" })
  assert.equal(res.body.publicId, annPublic, "the link survives an update")
  assert.equal((await call("GET", `/api/community/boards/${annPublic}`)).body.board.title, "Ann's Atlas Night II")
  assert.equal((await searchPool({ q: "nile" })).length, 1)
})

test("copying a public board makes a private copy and never touches the original", { skip }, async () => {
  assert.equal((await call("POST", `/api/community/boards/${annPublic}/copy`)).status, 401)
  const res = await call("POST", `/api/community/boards/${annPublic}/copy`, { as: "cat", body: { as: "template" } })
  assert.equal(res.status, 200)
  const copy = (await call("GET", `/boards/${res.body.id}`, { as: "cat" })).body.board
  assert.equal(copy.ownerId !== undefined, true)
  assert.notEqual(copy.id, "ann-board")
  assert.equal(copy.copiedFrom.publicId, annPublic)
  assert.ok(copy.rounds[0].categories[0].clues[0].poolId, "attribution kept")
  const ids = (b) => b.rounds.flatMap((r) => [r.id, ...r.categories.flatMap((c) => [c.id, ...c.clues.map((cl) => cl.id)])])
  const original = (await call("GET", "/boards/ann-board", { as: "ann" })).body.board
  assert.equal(ids(copy).filter((id) => ids(original).includes(id)).length, 0, "every id fresh")

  copy.title = "Cat's edit"
  copy.rounds[0].categories[0].clues[0].answer = "Sydney"
  assert.equal((await save("cat", copy)).status, 200)
  assert.equal((await call("GET", "/boards/ann-board", { as: "ann" })).body.board.title, "Ann's Atlas Night II")
  assert.equal((await call("GET", `/api/community/boards/${annPublic}`)).body.board.board.rounds[0].categories[0].clues[0].answer, "Canberra")
  assert.equal((await call("GET", "/boards/ann-board/publish", { as: "cat" })).status, 404, "a copy grants nothing on the original")
})

test("bookmarks and likes need an account and only work on public boards", { skip }, async () => {
  assert.equal((await call("POST", `/api/community/boards/${annPublic}/mark`, { body: { kind: "save" } })).status, 401)
  assert.equal((await call("POST", `/api/community/boards/${annPublic}/mark`, { as: "bob", body: { kind: "save" } })).status, 200)
  assert.equal((await call("POST", `/api/community/boards/${annPublic}/mark`, { as: "bob", body: { kind: "like" } })).status, 200)
  assert.equal((await call("POST", `/api/community/boards/ann-secret/mark`, { as: "bob", body: { kind: "save" } })).status, 404)
  assert.equal((await call("GET", "/api/community/saved", { as: "bob" })).body.boards[0].publicId, annPublic)
  assert.equal((await directory({ sort: "rated" })).boards[0].publicId, annPublic)
})

test("ids cannot be enumerated", { skip }, async () => {
  for (const id of ["ann-secret", "ann-board", "1", "AAAAAAAAAAAAAAAA", "../boards/ann-secret", "' OR 1=1 --"]) {
    const r = await call("GET", `/api/community/boards/${encodeURIComponent(id)}`)
    assert.ok([404].includes(r.status), `${id} -> ${r.status}`)
  }
  assert.equal((await call("GET", "/api/pool/questions/q_nope")).status, 404)
  assert.equal((await call("POST", "/api/reports", { body: { kind: "board", id: "ann-secret", reason: "spam" } })).status, 404, "reporting cannot probe private boards")
})

test("reports flag after three, moderators decide, and only admins can", { skip }, async () => {
  const [q] = await searchPool({ q: "lima" })
  for (const who of ["ann", "bob", "cat"]) {
    assert.equal((await call("POST", "/api/reports", { as: who, body: { kind: "question", id: q.id, reason: "incorrect", note: "<img src=x onerror=alert(1)>" } })).status, 200)
  }
  assert.equal((await searchPool({ q: "lima" })).length, 0, "flagged questions leave the pool")
  assert.equal((await call("GET", "/api/mod/queue", { as: "ann" })).status, 403)
  assert.equal((await call("POST", "/api/mod/action", { as: "ann", body: { kind: "question", id: q.id, to: "published" } })).status, 403)
  assert.equal((await call("POST", "/api/mod/action", { body: { kind: "question", id: q.id, to: "published" } })).status, 403)

  const queue = (await call("GET", "/api/mod/queue", { as: "admin" })).body
  const flagged = queue.questions.find((x) => x.id === q.id)
  assert.equal(flagged.status, "flagged")
  assert.equal(queue.reports.filter((r) => r.targetId === q.id).length, 3)
  assert.equal(queue.reports[0].note, "<img src=x onerror=alert(1)>", "kept as text")

  assert.equal((await call("POST", "/api/mod/action", { as: "admin", body: { kind: "question", id: q.id, to: "bogus" } })).status, 400)
  assert.equal((await call("POST", "/api/mod/action", { as: "admin", body: { kind: "question", id: q.id, to: "published", note: "checked" } })).status, 200)
  assert.equal((await searchPool({ q: "lima" })).length, 1)
  const log = (await call("GET", "/api/mod/log", { as: "admin" })).body.log
  assert.ok(log.some((l) => l.targetId === q.id && l.from === "auto-flag" || (l.targetId === q.id && l.to === "published" && l.note === "checked")))
  assert.ok(log.some((l) => l.action === "auto-flag" && l.targetId === q.id))
})

test("a moderator can take a board down and the owner cannot put it back", { skip }, async () => {
  const bobPublic = (await call("GET", "/boards/bob-board/publish", { as: "bob" })).body.publicId
  assert.equal((await call("POST", "/api/mod/action", { as: "admin", body: { kind: "board", id: bobPublic, to: "archived" } })).status, 200)
  assert.equal((await call("GET", `/api/community/boards/${bobPublic}`)).status, 404)
  assert.equal((await searchPool({ q: "canberra" }))[0].uses, 2, "usage drops with it")
  assert.equal((await publish("bob", "bob-board")).status, 403)
})

test("unpublishing removes the board everywhere and withdraws questions only it used", { skip }, async () => {
  const before = (await searchPool({ q: "canberra" }))[0]
  assert.equal((await call("DELETE", "/boards/ann-board/publish", { as: "ann" })).body.unpublished, true)
  assert.equal((await call("GET", `/api/community/boards/${annPublic}`)).status, 404, "the old link is dead")
  assert.ok(!(await directory()).boards.some((b) => b.publicId === annPublic))
  assert.equal((await call("GET", "/api/community/saved", { as: "bob" })).body.boards.length, 0, "bookmarks go with it")
  assert.equal((await searchPool({ q: "baghdad" })).length, 0, "only Ann used that one")
  const after = (await searchPool({ q: "canberra" }))[0]
  assert.equal(after.id, before.id, "shared questions stay")
  assert.equal(after.uses, before.uses - 1)
  assert.equal((await call("GET", "/boards/ann-board/publish", { as: "ann" })).body.visibility, "private")

  const again = await publish("ann", "ann-board")
  assert.notEqual(again.body.publicId, annPublic, "republishing mints a new link")
})

test("deleting a published board unpublishes it first", { skip }, async () => {
  const { publicId } = (await call("GET", "/boards/cat-board/publish", { as: "cat" })).body
  assert.equal((await call("DELETE", "/boards/cat-board", { as: "cat" })).body.deleted, true)
  assert.equal((await call("GET", `/api/community/boards/${publicId}`)).status, 404)
})

test("reports are rate limited per caller", { skip }, async () => {
  const { boards } = await directory()
  const id = boards[0].publicId
  const statuses = []
  for (let i = 0; i < 12; i++) statuses.push((await call("POST", "/api/reports", { body: { kind: "board", id, reason: "spam" } })).status)
  assert.ok(statuses.includes(429), statuses.join(","))
  assert.equal((await call("POST", "/api/reports", { as: "admin", body: { kind: "board", id, reason: "nonsense" } })).status, 400)
})

// ── Discovery ────────────────────────────────────────────────────────────────

const wd = (rows) => ({ ok: true, json: async () => ({ results: { bindings: rows } }) })
const row = (q, s, a, n = 400) => ({ item: { value: `http://www.wikidata.org/entity/${q}` }, s: { value: s }, a: { value: a }, n: { value: String(n) } })
const TEMPLATES = [
  { id: "t-good", trusted: true, category: "Geography", query: "good", make: (r) => ({ prompt: `${r.s} runs the country from which city?`, answer: r.a, difficulty: 1 }) },
  { id: "t-unsure", trusted: false, category: "Geography", query: "unsure", make: (r) => ({ prompt: `Which peak is the top of ${r.s}?`, answer: r.a, difficulty: 3 }) },
  { id: "t-broken", trusted: true, category: "Geography", query: "broken", make: () => ({}) },
]
const fakeFetch = async (url) => {
  const q = decodeURIComponent(new URL(url).searchParams.get("query"))
  if (q === "broken") throw new Error("connect ECONNREFUSED")
  if (q === "good")
    return wd([
      row("Q1", "Kenya", "Nairobi"),
      row("Q2", "Chile", "Santiago"),
      row("Q3", "Bhutan", "Q999"), // unresolved label
      row("Q4", "Nairobi Republic", "Nairobi"), // answer inside the question
    ])
  return wd([row("Q5", "Nepal", "Mount Everest")])
}

test("discovery survives a failing source, rejects bad candidates and keeps its sources", { skip }, async () => {
  const store = await createPostgresStore(DB)
  try {
    const r = await discover(store.community, { fetchImpl: fakeFetch, templates: TEMPLATES, maxQueries: 3, random: () => 0.5 })
    assert.equal(r.status, "done")
    assert.equal(r.errors.length, 1)
    assert.match(r.errors[0].error, /ECONNREFUSED/)
    assert.equal(r.added, 3)
    assert.equal(r.rejected, 2)

    const live = await searchPool({ origin: "discovered" })
    assert.deepEqual(live.map((q) => q.answer).sort(), ["Nairobi", "Santiago"], "only trusted templates publish")
    assert.equal(live[0].verification, "sourced")
    assert.equal(live[0].sources[0].license, "CC0 1.0 (Wikidata)")
    assert.match(live[0].sources[0].url, /^https:\/\/www\.wikidata\.org\/wiki\/Q\d$/)
    const queue = (await call("GET", "/api/mod/queue", { as: "admin" })).body
    assert.ok(queue.questions.some((q) => q.answer === "Mount Everest" && q.status === "pending"), "unsure templates wait for review")

    const again = await discover(store.community, { fetchImpl: fakeFetch, templates: TEMPLATES, maxQueries: 3 })
    assert.equal(again.added, 0, "a second run does not flood the pool")
    assert.equal(again.duplicates, 3)

    const down = await discover(store.community, { fetchImpl: async () => ({ ok: false, status: 503 }), templates: TEMPLATES.slice(0, 1) })
    assert.equal(down.status, "failed")
    assert.equal((await store.community.recentRuns())[0].status, "failed", "the failure is recorded")
  } finally {
    await store.close()
  }
})

test("a reworded discovery of a community question is held, not published twice", { skip }, async () => {
  const store = await createPostgresStore(DB)
  try {
    const out = await store.community.addDiscovered({
      prompt: "Which city is Australia's capital?",
      answer: "Canberra",
      category: "Geography",
      status: "published",
      verification: "sourced",
      sources: [{ title: "x", url: "https://www.wikidata.org/wiki/Q3114" }],
      discoveryKey: "wd:test:Q3114",
    })
    assert.equal(out, "duplicate")
  } finally {
    await store.close()
  }
})

test("only admins can trigger discovery", { skip }, async () => {
  assert.equal((await call("POST", "/api/mod/discover", { as: "bob" })).status, 403)
  assert.equal((await call("POST", "/api/mod/discover")).status, 403)
})
