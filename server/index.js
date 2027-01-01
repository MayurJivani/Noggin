/**
 * Noggin relay — one process serving both:
 *   HTTP :  POST /upload            raw body -> uploads/, returns { url: "/files/<name>" }
 *           GET  /files/<name>      range-capable image/audio streaming
 *           GET  /boards            saved board summaries
 *           GET  /boards/:id        one board
 *           PUT  /boards/:id        save (the builder autosaves here)
 *           DELETE /boards/:id
 *           GET  /net               LAN addresses, so the host can hand phones a link
 *   WS   :  room-scoped game sync — host desk, big screen, player phones
 *
 * The relay is the referee. Clients never decide who buzzed first or what a
 * clue is worth; they send intent and render whatever comes back. That is the
 * only way a race between five phones has a defensible answer.
 */
import { createServer } from "node:http"
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync } from "node:fs"
import { networkInterfaces } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { WebSocket, WebSocketServer } from "ws"

import * as G from "./game.js"
import { Throttle, clientIp } from "./throttle.js"
import { getStore, initStore, safeKey } from "./store/index.js"
import { handleCommunity, scheduleDiscovery, seedPool } from "./community.js"
import { createMailer, layout, passwordReset } from "./mail/mailer.js"
import { STATE_COOKIE, createClubSso } from "./club-sso.js"
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  CLUB_NEXT_COOKIE,
  clubNext,
  clubStateCookie,
  findOrLinkClubUser,
  hashPassword,
  hashRecoveryCode,
  hashToken,
  newControllerKey,
  newRecoveryCode,
  newSessionToken,
  parseCookies,
  publicUser,
  sessionCookie,
  validateCredentials,
  validatePassword,
  verifyPassword,
  verifyRecoveryCode,
} from "./auth.js"

const PORT = Number(process.env.NOGGIN_PORT ?? 4332)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const UPLOAD_DIR = path.resolve(process.env.NOGGIN_UPLOAD_DIR ?? path.join(ROOT, "uploads"))
// Joins and leaves push the roster at most this often. See `broadcastRoster`.
const ROSTER_MS = 250

/**
 * How long a saved game is kept before it is swept up.
 *
 * Saved rooms were kept forever: a machine that has hosted a hundred quizzes
 * accumulated a hundred rows, the front page showed the most recent, and the
 * rest sat there being backed up and migrated for no reason. Thirty days is
 * long enough that "we'll finish it next week" works and short enough that the
 * pile does not grow without end.
 *
 * Zero disables it, for anyone who wants to keep everything.
 */
const ROOM_TTL_MS = Number(process.env.NOGGIN_ROOM_TTL_MS ?? 30 * 24 * 60 * 60_000)
const ROOM_SWEEP_MS = 6 * 60 * 60_000
const MAX_UPLOAD_BYTES = Number(process.env.NOGGIN_MAX_UPLOAD ?? 25 * 1024 * 1024)
/** How often the relay times a player's round trip, and how many it remembers. */
const LAG_PING_MS = 5_000
const LAG_TICK_MS = 1_000
const LAG_SAMPLES = 5

/** Middle sample, so one wifi hiccup does not become someone's handicap. */
function median(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}
/**
 * Signups are open only until the first account exists.
 *
 * This box is reachable from the internet. Leaving registration open forever
 * would mean anyone who found the URL could make an account, open rooms and
 * burn disk — so the first person through the door gets in, and after that it
 * takes an explicit opt-in to let anyone else.
 */
const ALLOW_SIGNUP = process.env.NOGGIN_ALLOW_SIGNUP === "1"

const PRODUCTION = process.env.NODE_ENV === "production"
/** Where emailed links point. Never taken from the Host header, which the caller controls. */
const PUBLIC_URL = (process.env.PUBLIC_URL || (PRODUCTION ? "" : "http://localhost:4331")).replace(/\/+$/, "")
const mail = createMailer({ apiKey: process.env.BREVO_API_KEY, from: process.env.MAIL_FROM || undefined, app: "Noggin" })
const LINK_TTL_MS = { reset: 60 * 60_000, magic: 15 * 60_000 }
// Sign in with Futile Club (Club/SSO.md). Needs PUBLIC_URL for the callback address.
const club = PUBLIC_URL ? createClubSso({ client: "noggin", publicUrl: PUBLIC_URL, clubUrl: process.env.CLUB_URL || undefined }) : null

if (!existsSync(UPLOAD_DIR)) mkdirSync(UPLOAD_DIR, { recursive: true })

/**
 * The built site, when there is one.
 *
 * In dev, Astro serves the pages on 4331 and this is absent. In production the
 * relay serves `dist/` as well, so the whole app is one container on one port
 * behind one reverse proxy — which also means the browser can resolve the API
 * and the socket against its own origin instead of guessing a port.
 */
const DIST_DIR = path.resolve(process.env.NOGGIN_DIST_DIR ?? path.join(ROOT, "dist"))
const SERVE_STATIC = existsSync(DIST_DIR)

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  // Both a video and an audio container, and overwhelmingly the former in the
  // wild. `<audio>` plays a video/webm source fine; `<video>` given audio/webm
  // is the pairing browsers are awkward about, so this way round loses less.
  ".webm": "video/webm",
}

const UPLOAD_TYPES = new Set(
  Object.entries(MIME)
    .filter(([, type]) => /^(image|audio|video)\//.test(type) && type !== "image/svg+xml")
    .map(([ext]) => ext),
)

/**
 * Sent with every uploaded file. Whatever got onto the disk before uploads were
 * restricted, a browser renders it as an inert document: no script, no
 * same-origin access, no sniffing a sound file into HTML.
 */
const UPLOAD_HEADERS = { "Content-Security-Policy": "sandbox; default-src 'none'; media-src 'self'; img-src 'self'", "X-Content-Type-Options": "nosniff" }

const CORS_BASE = {
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
}

/**
 * CORS, with credentials.
 *
 * In production the relay serves the site itself, so every request is
 * same-origin and none of this applies. It exists for dev, where Astro is on
 * 4331 and the relay on 4332 — different origins, same machine.
 *
 * A session cookie means `Allow-Origin: *` is off the table: browsers refuse
 * the pairing, and reflecting *any* origin would let any website on the
 * internet make authenticated calls on a logged-in host's behalf. So the origin
 * is echoed only when its hostname matches the one this request arrived on —
 * the cross-port case, and nothing wider.
 */
function corsFor(req) {
  const origin = req.headers.origin
  if (!origin) return { ...CORS_BASE }
  let host
  try {
    host = new URL(origin).hostname
  } catch {
    return { ...CORS_BASE }
  }
  const self = String(req.headers.host ?? "").split(":")[0]
  if (host !== self) return { ...CORS_BASE }
  return { ...CORS_BASE, "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true", Vary: "Origin" }
}

/** Media and static files are public, and are fetched without credentials. */
const CORS = { ...CORS_BASE, "Access-Control-Allow-Origin": "*" }

/** Strip anything that could climb out of uploads/ or confuse a URL. */
function safeName(raw) {
  const base = path.basename(raw || "media")
  return base.replace(/[^\w.\-]+/g, "_").replace(/^\.+/, "").slice(-120) || "media"
}

/**
 * Resolve a request into uploads/, or null. Belt and braces over safeName: the
 * check is on the resolved path, so it holds whatever the sanitiser lets past.
 */
function resolveUploadPath(raw) {
  const full = path.resolve(UPLOAD_DIR, safeName(raw))
  return path.dirname(full) === UPLOAD_DIR ? full : null
}

function lanAddresses() {
  const out = []
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) if (a.family === "IPv4" && !a.internal) out.push(a.address)
  }
  return out
}

/**
 * `req` is threaded through so each reply can carry the right CORS headers for
 * the origin that actually asked.
 */
const jsonFor = (req) => (res, code, body) => {
  res.writeHead(code, { ...corsFor(req), "Content-Type": "application/json" })
  res.end(JSON.stringify(body))
}

// ── HTTP ─────────────────────────────────────────────────────────────────────

function serveFile(req, res, filePath, extra = {}) {
  let stat
  try {
    stat = statSync(filePath)
  } catch {
    res.writeHead(404, CORS).end("not found")
    return
  }
  // A directory stats fine but streams as EISDIR — after the headers are out.
  if (!stat.isFile()) {
    res.writeHead(404, CORS).end("not found")
    return
  }

  const type = MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream"
  const range = req.headers.range

  // Audio scrubbing (and Safari playing audio at all) needs 206 range replies.
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range)
    let start = m?.[1] ? Number(m[1]) : 0
    let end = m?.[2] ? Number(m[2]) : stat.size - 1
    if (Number.isNaN(start) || start < 0) start = 0
    if (Number.isNaN(end) || end >= stat.size) end = stat.size - 1
    if (start > end) {
      res.writeHead(416, { ...CORS, "Content-Range": `bytes */${stat.size}` }).end()
      return
    }
    res.writeHead(206, {
      ...CORS,
      ...extra,
      "Content-Type": type,
      "Content-Length": end - start + 1,
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=31536000, immutable",
    })
    createReadStream(filePath, { start, end }).pipe(res)
    return
  }

  res.writeHead(200, {
    ...CORS,
    ...extra,
    "Content-Type": type,
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=31536000, immutable",
  })
  createReadStream(filePath).pipe(res)
}

function handleUpload(req, res, url) {
  const json = jsonFor(req)
  const name = `${Date.now()}_${safeName(url.searchParams.get("name"))}`
  // Pictures, sound and video only. An .html or .svg here would be served from
  // this origin and run script as whoever opened the link.
  if (!UPLOAD_TYPES.has(path.extname(name).toLowerCase())) return json(res, 415, { error: "not a picture, sound or video" })
  const dest = resolveUploadPath(name)
  if (!dest) return json(res, 400, { error: "bad filename" })

  const out = createWriteStream(dest)
  let written = 0
  let aborted = false

  req.on("data", (chunk) => {
    written += chunk.length
    // Someone dragging a 4GB wav onto a clue should fail fast, not fill the disk.
    if (written > MAX_UPLOAD_BYTES && !aborted) {
      aborted = true
      out.destroy()
      json(res, 413, { error: "file too large" })
      req.destroy()
    }
  })

  req.pipe(out)
  out.on("finish", () => {
    if (aborted) return
    json(res, 200, { url: `/files/${encodeURIComponent(name)}` })
    console.log(`[http] stored ${name} (${(written / 1024).toFixed(0)} KB)`)
  })
  out.on("error", (err) => {
    if (!aborted) json(res, 500, { error: err.message })
  })
  req.on("aborted", () => out.destroy())
}

/**
 * Map a request path onto a file in `dist/`, or null.
 *
 * Astro's static build writes `/host` as `host/index.html`, so a directory hit
 * falls through to its index. The containment check is on the *resolved* path,
 * so no amount of `..` in a URL can read outside the build.
 */
function resolveStatic(pathname) {
  if (!SERVE_STATIC) return null
  let rel
  try {
    rel = decodeURIComponent(pathname).replace(/^\/+/, "").replace(/\/+$/, "")
  } catch {
    return null
  }
  const full = rel ? path.resolve(DIST_DIR, rel) : DIST_DIR
  if (full !== DIST_DIR && !full.startsWith(DIST_DIR + path.sep)) return null

  try {
    const stat = statSync(full)
    if (stat.isFile()) return full
    if (stat.isDirectory()) {
      const index = path.join(full, "index.html")
      return statSync(index).isFile() ? index : null
    }
  } catch {
    /* not there */
  }
  return null
}

function serveStatic(req, res, file, status = 200) {
  const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream"
  // Astro fingerprints everything under _astro/, so those can be cached hard.
  // HTML must not be, or a deploy leaves stale pages pinned in browsers.
  const immutable = file.includes(`${path.sep}_astro${path.sep}`)
  let size
  try {
    size = statSync(file).size
  } catch {
    res.writeHead(404, CORS).end("not found")
    return
  }
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": size,
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
  })
  createReadStream(file).pipe(res)
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on("data", (c) => {
      size += c.length
      if (size > limit) {
        req.destroy()
        reject(new Error("body too large"))
        return
      }
      chunks.push(c)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

/**
 * Every request is wrapped, because an async handler that rejects sends no
 * response at all — the socket simply hangs until the browser gives up, which
 * looks like a dead server rather than a failed request. One bad store call
 * should cost one request, not the appearance of the whole relay being down.
 */
const http = createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error("[noggin] request failed:", err.stack ?? err.message)
    if (res.headersSent) return res.destroy()
    res.writeHead(500, { ...corsFor(req), "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: "server error" }))
  })
})

// A full room pressing play is a burst of identical lookups; Deezer rate-limits
// at 50 per 5 seconds. Kept well inside the 15-minute signature.
const deezerCache = new Map()
const DEEZER_TTL_MS = 10 * 60 * 1000

async function deezerPreview(id, now = Date.now()) {
  const hit = deezerCache.get(id)
  if (hit && now - hit.at < DEEZER_TTL_MS) return hit.url
  const res = await fetch(`https://api.deezer.com/track/${id}`, { signal: AbortSignal.timeout(5000) })
  const preview = (await res.json())?.preview
  if (typeof preview !== "string" || !preview.startsWith("https://")) return null
  if (deezerCache.size > 2000) deezerCache.clear()
  deezerCache.set(id, { url: preview, at: now })
  return preview
}

async function handleRequest(req, res) {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
  const json = jsonFor(req)

  if (req.method === "OPTIONS") {
    res.writeHead(204, corsFor(req)).end()
    return
  }

  /*
    Liveness, and enough to tell whether the relay is struggling.

    `/net` is LAN discovery, not health — it answers even while rooms are
    wedged. This is the one a monitor should watch, and the numbers are the
    ones that go wrong first: sockets and rooms climbing without players is a
    leak, and the heap is what a long night eats.

    No room codes and no names: this is unauthenticated, and a list of live
    codes is exactly what someone would want it for.
  */
  if (req.method === "GET" && url.pathname === "/health") {
    const live = [...rooms.values()]
    const players = live.reduce((n, r) => n + r.players.size, 0)
    const sockets = live.reduce((n, r) => n + r.sockets.size, 0)
    const mem = process.memoryUsage()
    return json(res, 200, {
      ok: true,
      uptimeSeconds: Math.round(process.uptime()),
      rooms: live.length,
      players,
      sockets,
      heapUsedMb: Math.round(mem.heapUsed / 1048576),
      rssMb: Math.round(mem.rss / 1048576),
      store: getStore().describe(),
    })
  }

  if (req.method === "GET" && url.pathname === "/net") {
    // Through Cloudflare the box's LAN addresses help nobody and map the network for anyone.
    return json(res, 200, { ips: req.headers["cf-connecting-ip"] ? [] : lanAddresses(), port: PORT })
  }

  const store = getStore()
  const me = await currentUser(req)

  if (url.pathname.startsWith("/auth/")) return handleAuth(req, res, url, me)

  // Only the board editor uploads, and it is signed in. Open, this was free
  // disk and free hosting on this origin for anyone.
  if (req.method === "POST" && url.pathname === "/upload") {
    if (!me) return json(res, 401, { error: "sign in" })
    return handleUpload(req, res, url)
  }

  // Everything below is somebody's own material. Without a session there is
  // nothing to show, and saying so plainly beats returning an empty list that
  // looks like "you have no games".
  const community = await handleCommunity(req, res, url, me, {
    store,
    json,
    readBody,
    tooMany,
    uid: G.uid,
    isAdmin: (u) => u?.email === ADMIN_EMAIL,
  })
  if (community) return

  if (url.pathname === "/boards" && req.method === "GET") {
    if (!me) return json(res, 401, { error: "sign in" })
    return json(res, 200, { boards: await store.listBoards(me.id) })
  }

  if (url.pathname.startsWith("/boards/")) {
    const id = decodeURIComponent(url.pathname.slice("/boards/".length))
    if (req.method === "GET") {
      const board = await store.loadBoard(id)
      if (!board) return json(res, 404, { error: "no such board" })
      if (!ownsRecord(board, me)) return json(res, 403, { error: "not yours" })
      return json(res, 200, { board })
    }
    if (req.method === "PUT") {
      if (!me) return json(res, 401, { error: "sign in" })
      try {
        const existing = await store.loadBoard(id)
        if (existing && !ownsRecord(existing, me)) return json(res, 403, { error: "not yours" })
        const board = G.normaliseBoard(JSON.parse(await readBody(req)))
        board.ownerId = me.id
        // The URL wins over whatever the body claims, but only once it has been
        // through the same sanitiser the storage layer uses — so what comes back
        // is an id the client can actually fetch again.
        board.id = safeKey(id)
        if (!board.id) return json(res, 400, { error: "bad board id" })
        const saved = await store.saveBoard(board)
        return saved ? json(res, 200, { board: saved }) : json(res, 400, { error: "bad board id" })
      } catch (err) {
        return json(res, 400, { error: err.message })
      }
    }
    if (req.method === "DELETE") {
      const board = await store.loadBoard(id)
      if (!board) return json(res, 200, { deleted: false })
      if (!ownsRecord(board, me)) return json(res, 403, { error: "not yours" })
      // Off the directory and out of the pool's usage counts first.
      await store.community?.unpublish(id, me.id)
      return json(res, 200, { deleted: await store.deleteBoard(id) })
    }
  }

  // Saved rooms — games put down mid-flight and picked up another night.
  /*
    The clue bank. Owner-scoped, like everything else a host owns.

    A source rather than a dependency — `bankClue` explains why — so there is no
    route to "update everywhere". Saving the same clue twice makes two entries,
    which is correct: they are copies from the moment they are taken.
  */
  if (url.pathname === "/clues" && req.method === "GET") {
    if (!me) return json(res, 401, { error: "sign in" })
    const q = String(url.searchParams.get("q") ?? "").trim().toLowerCase()
    const all = await store.listClues(me.id)
    const hit = (c) =>
      !q || `${c.category} ${c.prompt} ${c.answer}`.toLowerCase().includes(q)
    return json(res, 200, { clues: all.filter(hit).slice(0, 200) })
  }

  if (url.pathname === "/clues" && req.method === "POST") {
    if (!me) return json(res, 401, { error: "sign in" })
    let payload
    try {
      payload = JSON.parse(await readBody(req, 64 * 1024))
    } catch {
      return json(res, 400, { error: "Bad request." })
    }
    const entry = G.bankClue(payload?.clue, { category: payload?.category, ownerId: me.id })
    if (!entry) return json(res, 400, { error: "A clue with no question is not a clue." })
    const saved = await store.saveClue(entry)
    return json(res, 200, { clue: saved })
  }

  if (url.pathname.startsWith("/clues/") && req.method === "DELETE") {
    if (!me) return json(res, 401, { error: "sign in" })
    const id = decodeURIComponent(url.pathname.slice("/clues/".length))
    // Ownership before deletion, so one host cannot clear another's bank by
    // guessing ids.
    const mine = await store.listClues(me.id)
    if (!mine.some((c) => c.id === id)) return json(res, 404, { error: "no such clue" })
    return json(res, 200, { deleted: await store.deleteClue(id) })
  }

  /*
    Finished games. Owner-scoped, like boards and rooms.

    A summary list, then one game in full, then the same game as a spreadsheet
    — which is what most people actually want to do with a scoreboard.
  */
  if (url.pathname === "/results" && req.method === "GET") {
    if (!me) return json(res, 401, { error: "sign in" })
    return json(res, 200, { results: await store.listResults(me.id) })
  }

  if (url.pathname.startsWith("/results/") && req.method === "GET") {
    if (!me) return json(res, 401, { error: "sign in" })
    const raw = decodeURIComponent(url.pathname.slice("/results/".length))
    const csv = raw.endsWith(".csv")
    const result = await store.loadResult(csv ? raw.slice(0, -4) : raw)
    if (!result) return json(res, 404, { error: "no such result" })
    if (!ownsRecord(result, me)) return json(res, 403, { error: "not yours" })

    if (!csv) return json(res, 200, { result })
    const body = G.resultsCsv(result)
    res.writeHead(200, {
      ...corsFor(req),
      "Content-Type": "text/csv; charset=utf-8",
      // Named for the game rather than the id, because the id is for us and
      // the filename is for whoever opens it.
      "Content-Disposition": `attachment; filename="${(result.title || "noggin").replace(/[^\w -]/g, "")} scores.csv"`,
    })
    return res.end(body)
  }

  if (url.pathname === "/rooms" && req.method === "GET") {
    if (!me) return json(res, 401, { error: "sign in" })
    const saved = await store.listRooms(me.id)
    const live = [...rooms.values()]
      .filter((r) => r.ownerId === me.id)
      .map((r) => ({
        code: r.code,
        title: r.board.title,
        phase: r.phase,
        players: [...r.players.values()].filter((p) => p.connected).length,
      }))
    return json(res, 200, { rooms: saved, live })
  }

  if (url.pathname.startsWith("/rooms/")) {
    const code = decodeURIComponent(url.pathname.slice("/rooms/".length)).toUpperCase()
    if (req.method === "GET") {
      const room = await store.loadRoom(code)
      if (!room) return json(res, 404, { error: "no such saved room" })
      if (!ownsRecord(room, me)) return json(res, 403, { error: "not yours" })
      return json(res, 200, { room })
    }
    if (req.method === "DELETE") {
      const live = rooms.get(code)
      const saved = await store.loadRoom(code)
      if (!live && !saved) return json(res, 200, { deleted: false })
      // Either copy establishes who it belongs to; a room that is live but was
      // never saved still has an owner in memory.
      const owner = live ? live.ownerId === me?.id : ownsRecord(saved, me)
      if (!owner) return json(res, 403, { error: "not yours" })
      const closed = closeLiveRoom(code)
      return json(res, 200, { deleted: (await store.deleteRoom(code)) || closed })
    }
  }

  /*
    The survey endpoint: the one door here that is open to the internet by design.

    Under `/api/` because the *page* is `/survey`, and API routes are matched
    before static files — so sharing the name meant the endpoint answered "no
    survey with that code" to anyone opening the link, and the page never
    loaded at all.

    No account, no room code typed, no seat taken — it is handed to people who
    are not playing, days before the game, and the whole conceit of the round is
    that the board came from them. So it answers about the question and takes an
    answer, and nothing else: it never reveals the board, the scores, or who is
    in the room.

    It only works on a *live* room, which is the rate limit that matters — a
    room that is not open collects nothing.
  */
  if (url.pathname === "/api/survey") {
    const code = String(url.searchParams.get("code") ?? "").toUpperCase()
    const room = rooms.get(code) ?? (await resumeRoom(code))
    const survey = room?.board?.survey

    if (!room || !survey?.enabled) return json(res, 404, { error: "No survey is open with that code." })

    if (req.method === "GET") {
      return json(res, 200, {
        title: room.board.title,
        open: !!survey.collecting,
        // Just enough to ask them. No answers, no scores, no room.
        questions: (survey.questions ?? [])
          .filter((q) => q.prompt.trim())
          .map((q) => ({ id: q.id, category: q.category, prompt: q.prompt })),
      })
    }

    if (req.method === "POST") {
      let payload
      try {
        payload = JSON.parse(await readBody(req, 4 * 1024))
      } catch {
        return json(res, 400, { error: "Bad request." })
      }
      if (!survey.collecting) return json(res, 403, { error: "This survey has closed." })
      const added = G.addResponse(room, String(payload?.question ?? ""), payload?.text)
      if (!added) return json(res, 400, { error: "That answer was empty, or the survey is full." })
      markDirty(room)
      // The host desk shows the count climbing while people answer.
      broadcast(room)
      return json(res, 200, added)
    }
  }

  /*
    What a phone needs to know before it takes a seat.

    On team night a player should be able to pick their side as they join
    rather than be dealt one and have to ask the host to move them — and the
    join screen has no socket yet, so there is nowhere else this could come
    from. Deliberately thin: the sides and how full they are, which is what
    choosing between them needs, and nothing about the board or the scores.

    Anyone typing a code here could simply join the room and read the same
    names off the big screen, so this gives nothing away that holding the code
    did not already give.
  */
  if (req.method === "GET" && url.pathname === "/api/lobby") {
    const code = String(url.searchParams.get("code") ?? "").toUpperCase()
    const room = rooms.get(code) ?? (await resumeRoom(code))
    if (!room) return json(res, 404, { error: "No game with that code." })
    return json(res, 200, {
      title: room.board.title,
      teams: room.settings.teams
        ? [...room.teams.values()].map((t) => ({
            id: t.id,
            name: t.name,
            color: t.color,
            size: G.membersOf(room, t.id).length,
          }))
        : [],
    })
  }

  if (req.method === "GET" && url.pathname.startsWith("/files/")) {
    let raw
    try {
      raw = decodeURIComponent(url.pathname.slice("/files/".length))
    } catch {
      res.writeHead(400, CORS).end("bad request")
      return
    }
    const file = resolveUploadPath(raw)
    if (!file) {
      res.writeHead(404, CORS).end("not found")
      return
    }
    return serveFile(req, res, file, UPLOAD_HEADERS)
  }

  // A Deezer 30-second preview. Its URL is signed for 15 minutes, so boards keep
  // the track id and every play is redirected to a fresh one.
  const track = req.method === "GET" && url.pathname.match(/^\/deezer\/(\d{1,15})$/)
  if (track) {
    const preview = await deezerPreview(track[1]).catch(() => null)
    if (!preview) {
      res.writeHead(404, CORS).end("no preview")
      return
    }
    res.writeHead(302, { ...CORS, Location: preview, "Cache-Control": "no-store" }).end()
    return
  }

  // Last: the built site. Checked after the API routes so a page can never
  // shadow /upload, /files, /boards, /rooms or /net.
  if (req.method === "GET" || req.method === "HEAD") {
    const page = resolveStatic(url.pathname)
    if (page) return serveStatic(req, res, page)

    // A person who mistyped a room link gets the page; still with a 404 status,
    // so a crawler or a health check is not told the URL was fine. Only for
    // navigations — an API call or a missing image wants the terse reply, and
    // handing a stylesheet request a lump of HTML is how you get a page that
    // looks broken instead of a request that failed.
    const wantsHtml = (req.headers.accept ?? "").includes("text/html")
    const notFound = wantsHtml && resolveStatic("/404.html")
    if (notFound) return serveStatic(req, res, notFound, 404)
  }

  res.writeHead(404, CORS).end("not found")
}

// ── Accounts ─────────────────────────────────────────────────────────────────

/** Resolve a request's session cookie into a user, or null. Never throws. */
async function currentUser(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE]
  if (!token) return null
  try {
    const session = await getStore().findSession(hashToken(token))
    if (!session) return null
    return await getStore().findUserById(session.userId)
  } catch (err) {
    console.error("[noggin] session lookup failed:", err.message)
    return null
  }
}

/** Ownerless records predate accounts and belong to nobody. */
const ownsRecord = (record, user) => !!user && !!record?.ownerId && record.ownerId === user.id

async function startSession(res, req, userId, body) {
  const token = newSessionToken()
  await getStore().createSession(hashToken(token), userId, Date.now() + SESSION_TTL_MS)
  res.writeHead(200, { ...corsFor(req), "Content-Type": "application/json", "Set-Cookie": sessionCookie(token, req) })
  res.end(JSON.stringify(body))
}

/**
 * What a guesser is allowed, before the expensive hash runs.
 *
 * Two buckets, because neither is sufficient alone. The account bucket is
 * always accurate — the email is the thing being attacked and cannot be
 * spoofed away — but on its own it lets one attacker work through a list of
 * accounts unimpeded. The address bucket catches that, and is deliberately
 * looser, because addresses are shared: an office behind one NAT is many
 * honest people, and `clientIp` returns null rather than lumping everyone
 * together when it cannot tell them apart.
 */
const ADMIN_EMAIL = "mayur@futile.studio"

const loginLimit = new Throttle({ limit: 8, windowMs: 15 * 60_000 })
const addressLimit = new Throttle({ limit: 40, windowMs: 15 * 60_000 })
// One bucket for every link mailed, so a list of emails cannot burn the Brevo quota.
const sendLimit = new Throttle({ limit: Number(process.env.NOGGIN_MAIL_PER_HOUR) || 100, windowMs: 60 * 60_000 })

/**
 * Refuse, and say for how long.
 *
 * `Retry-After` in seconds, because that is what the header means and what a
 * client library will honour. The message says nothing about whether the
 * account exists, for the same reason the failure message does not.
 */
function tooMany(res, req, waitMs) {
  const seconds = Math.ceil(waitMs / 1000)
  res.writeHead(429, {
    ...corsFor(req),
    "Content-Type": "application/json",
    "Retry-After": String(seconds),
  })
  return res.end(JSON.stringify({ error: `Too many attempts. Try again in ${seconds > 60 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`}.` }))
}

/** Keys for one attempt: the account, and the caller if we can identify them. */
function attemptKeys(req, route, email) {
  const ip = clientIp(req)
  return {
    account: `${route}:${email}`,
    address: ip ? `${route}:${ip}` : null,
  }
}

/** The wait, if any, before this attempt may be made at all. */
function throttled(keys, now = Date.now()) {
  const a = loginLimit.retryAfter(keys.account, now)
  const b = keys.address ? addressLimit.retryAfter(keys.address, now) : 0
  return Math.max(a, b)
}

function recordFailure(keys, now = Date.now()) {
  loginLimit.fail(keys.account, now)
  if (keys.address) addressLimit.fail(keys.address, now)
}

function recordSuccess(keys) {
  loginLimit.clear(keys.account)
  if (keys.address) addressLimit.clear(keys.address)
}

/** Mint a link and mail it. Unknown emails get nothing, silently. */
async function sendLink(kind, email) {
  const user = await getStore().findUserByEmail(email)
  if (!user) return
  if (!PUBLIC_URL) return console.error("[mail] PUBLIC_URL is not set, no link sent")
  if (sendLimit.retryAfter("all")) return console.error(`[mail] hourly send cap reached, no ${kind} link for ${user.email}`)
  sendLimit.fail("all")
  const token = newSessionToken()
  await getStore().createEmailToken(user.id, kind, hashToken(token), Date.now() + LINK_TTL_MS[kind])
  const url = `${PUBLIC_URL}/${kind}#${token}`
  const minutes = LINK_TTL_MS[kind] / 60_000
  const message =
    kind === "reset"
      ? passwordReset({ app: "Noggin", url, minutes })
      : layout({
          app: "Noggin",
          subject: "Your Noggin sign-in link",
          title: "Sign in to Noggin",
          lines: ["Use the button below to sign in. No password needed."],
          button: { label: "Sign in", url },
          note: `The link works for ${minutes} minutes and only once. If it was not you, ignore this email.`,
        })
  await mail.send(user.email, message)
  // Links are credentials: only ever printed on a dev machine with no mail key.
  if (!mail.enabled && !PRODUCTION) console.log(`[mail] dev ${kind} link for ${user.email}: ${url}`)
}

async function handleAuth(req, res, url, me) {
  const json = jsonFor(req)
  const store = getStore()
  const route = url.pathname.slice("/auth/".length)

  if (route === "me" && req.method === "GET") {
    // The signup flag travels with this so the sign-in screen knows whether to
    // offer a "create account" tab at all.
    const open = ALLOW_SIGNUP || (await store.countUsers()) === 0
    return json(res, 200, { user: publicUser(me), signupOpen: open })
  }

  if (route === "club/start" && req.method === "GET") {
    if (!club) {
      console.error("[auth] club sign-in needs PUBLIC_URL")
      res.writeHead(302, { Location: "/?club=failed", "Cache-Control": "no-store" })
      return res.end()
    }
    const { url: to, state } = club.start()
    const next = encodeURIComponent(clubNext(url.searchParams.get("next")))
    res.writeHead(302, {
      Location: to,
      "Set-Cookie": [clubStateCookie(state, req), clubStateCookie(next, req, CLUB_NEXT_COOKIE)],
      "Cache-Control": "no-store",
    })
    return res.end()
  }

  if (route === "club/callback" && req.method === "GET") {
    const clear = [clubStateCookie("", req), clubStateCookie("", req, CLUB_NEXT_COOKIE)]
    const cookies = parseCookies(req.headers.cookie)
    try {
      if (!club) throw new Error("PUBLIC_URL is not set")
      const player = await club.finish(Object.fromEntries(url.searchParams), cookies[STATE_COOKIE])
      const open = ALLOW_SIGNUP || (await store.countUsers()) === 0
      const user = await findOrLinkClubUser(store, player, me, { canCreate: open })
      const token = newSessionToken()
      await store.createSession(hashToken(token), user.id, Date.now() + SESSION_TTL_MS)
      console.log(`[auth] club sign-in for ${user.email}`)
      res.writeHead(302, { Location: clubNext(cookies[CLUB_NEXT_COOKIE]), "Set-Cookie": [...clear, sessionCookie(token, req)], "Cache-Control": "no-store" })
    } catch (err) {
      console.error(`[auth] club sign-in failed: ${err.message}`)
      res.writeHead(302, { Location: "/?club=failed", "Set-Cookie": clear, "Cache-Control": "no-store" })
    }
    return res.end()
  }

  if (route === "signup" && req.method === "POST") {
    const open = ALLOW_SIGNUP || (await store.countUsers()) === 0
    if (!open) return json(res, 403, { error: "Signups are closed on this server." })

    let payload
    try {
      payload = JSON.parse(await readBody(req, 8 * 1024))
    } catch {
      return json(res, 400, { error: "Bad request." })
    }
    const check = validateCredentials(payload)
    if (check.error) return json(res, 400, { error: check.error })

    // Handed over once, here, and never recoverable again — only its hash is
    // kept. See `newRecoveryCode`.
    const recoveryCode = newRecoveryCode()
    const user = {
      id: `u_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`,
      email: check.email,
      name: check.name,
      passwordHash: await hashPassword(check.password),
      recoveryHash: await hashRecoveryCode(recoveryCode),
      createdAt: Date.now(),
    }
    const created = await store.createUser(user)
    if (!created) return json(res, 409, { error: "That email is already registered." })
    console.log(`[auth] account created for ${user.email}`)
    return startSession(res, req, user.id, { user: publicUser(user), recoveryCode })
  }

  /**
   * Back in without an email server.
   *
   * Deliberately one step: the code proves who you are and sets the new
   * password in the same request, so there is no intermediate token to leak or
   * expire. Every existing session is turned out, because a reset that leaves
   * the old ones alive has not reset anything.
   */
  if (route === "forgot" && req.method === "POST") {
    let payload
    try {
      payload = JSON.parse(await readBody(req, 8 * 1024))
    } catch {
      return json(res, 400, { error: "Bad request." })
    }

    const password = String(payload?.password ?? "")
    if (password.length < 8) return json(res, 400, { error: "The new password needs at least 8 characters." })

    const email = String(payload?.email ?? "").trim().toLowerCase()
    const keys = attemptKeys(req, "forgot", email)
    const wait = throttled(keys)
    if (wait) return tooMany(res, req, wait)

    const user = await store.findUserByEmail(email)
    const ok = user?.recoveryHash && (await verifyRecoveryCode(payload?.code, user.recoveryHash))
    // One message for both failures, so this cannot be used to work out which
    // emails have accounts — the same reason the login route says one thing.
    if (!ok) {
      recordFailure(keys)
      return json(res, 401, { error: "That email and recovery code don't match." })
    }
    recordSuccess(keys)

    // A code is spent once used. Minting the replacement in the same breath is
    // what stops a reset leaving the account with no way back in next time.
    const next = newRecoveryCode()
    await store.updateUser(user.id, {
      passwordHash: await hashPassword(password),
      recoveryHash: await hashRecoveryCode(next),
    })
    const killed = await store.deleteSessionsForUser(user.id)
    console.log(`[auth] password reset for ${user.email} (${killed} session(s) ended)`)

    return startSession(res, req, user.id, { user: publicUser(user), recoveryCode: next })
  }

  /**
   * Ask for a reset or sign-in link by email. The answer is the same whether or
   * not the account exists, and the lookup and the send happen after it, so the
   * timing says nothing either.
   */
  if ((route === "reset-request" || route === "magic-request") && req.method === "POST") {
    let payload
    try {
      payload = JSON.parse(await readBody(req, 8 * 1024))
    } catch {
      return json(res, 400, { error: "Bad request." })
    }
    const email = String(payload?.email ?? "").trim().toLowerCase().slice(0, 200)
    if (!email) return json(res, 400, { error: "Enter your email." })
    // Every request counts: each one can send an email.
    const keys = attemptKeys(req, route, email)
    const wait = throttled(keys)
    if (wait) return tooMany(res, req, wait)
    recordFailure(keys)

    sendLink(route === "reset-request" ? "reset" : "magic", email).catch((err) => console.error(`[mail] ${route} failed:`, err.message))
    return json(res, 200, { ok: true })
  }

  if ((route === "reset" || route === "magic") && req.method === "POST") {
    let payload
    try {
      payload = JSON.parse(await readBody(req, 8 * 1024))
    } catch {
      return json(res, 400, { error: "Bad request." })
    }
    const token = String(payload?.token ?? "")
    if (!token || token.length > 100) return json(res, 400, { error: "That link is not valid." })
    // Checked before the token is spent, so a short password does not burn the link.
    const pw = route === "reset" ? validatePassword(payload?.password) : null
    if (pw?.error) return json(res, 400, { error: pw.error })

    const userId = await store.consumeEmailToken(hashToken(token), route)
    const user = userId && (await store.findUserById(userId))
    if (!user) return json(res, 400, { error: "That link has expired or was already used." })

    if (route === "reset") {
      await store.updateUser(user.id, { passwordHash: await hashPassword(pw.password) })
      const killed = await store.deleteSessionsForUser(user.id)
      console.log(`[auth] password reset by email for ${user.email} (${killed} session(s) ended)`)
    }
    return startSession(res, req, user.id, { user: publicUser(user) })
  }

  if (route === "login" && req.method === "POST") {
    let payload
    try {
      payload = JSON.parse(await readBody(req, 8 * 1024))
    } catch {
      return json(res, 400, { error: "Bad request." })
    }
    const email = String(payload?.email ?? "").trim().toLowerCase()
    const keys = attemptKeys(req, "login", email)
    // Checked before the lookup and the hash, so being refused is cheap for us
    // and the grinding is expensive for them — the opposite way round is a
    // limiter that is itself the denial of service.
    const wait = throttled(keys)
    if (wait) return tooMany(res, req, wait)

    const user = await store.findUserByEmail(email)
    const ok = user && (await verifyPassword(String(payload?.password ?? ""), user.passwordHash))
    // One message for both failures, so this cannot be used to enumerate who
    // has an account here.
    if (!ok) {
      recordFailure(keys)
      return json(res, 401, { error: "Wrong email or password." })
    }
    recordSuccess(keys)
    return startSession(res, req, user.id, { user: publicUser(user) })
  }

  // Admin-only: mints a fresh recovery code for someone else and hands it back
  // for a reset link. Same effect as scripts/recovery-code.js, without a shell.
  if (route === "reset-link" && req.method === "POST") {
    if (me?.email !== ADMIN_EMAIL) return json(res, 403, { error: "Admins only." })
    let payload
    try {
      payload = JSON.parse(await readBody(req, 8 * 1024))
    } catch {
      return json(res, 400, { error: "Bad request." })
    }
    const user = await store.findUserByEmail(String(payload?.email ?? "").trim().toLowerCase())
    if (!user) return json(res, 404, { error: "No account with that email." })
    const code = newRecoveryCode()
    await store.updateUser(user.id, { recoveryHash: await hashRecoveryCode(code) })
    console.log(`[auth] reset link minted for ${user.email} by ${me.email}`)
    return json(res, 200, { email: user.email, code })
  }

  if (route === "logout" && req.method === "POST") {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE]
    if (token) await store.deleteSession(hashToken(token)).catch(() => {})
    res.writeHead(200, { ...corsFor(req), "Content-Type": "application/json", "Set-Cookie": sessionCookie("", req, { clear: true }) })
    return res.end(JSON.stringify({ ok: true }))
  }

  return json(res, 404, { error: "no such route" })
}

// ── Rooms ────────────────────────────────────────────────────────────────────

/** @type {Map<string, ReturnType<typeof G.createRoom> & { sockets: Map<any, any> }>} */
const rooms = new Map()

/**
 * Unambiguous on a phone keypad and on a projector: no I, O, 0, 1.
 *
 * These are also what the join tone carries, verbatim — four printable ASCII
 * bytes is exactly what Knock's payload wants. Changing the length or admitting
 * a character outside this set breaks joining by sound, so `tests/knock.test.js`
 * asserts the whole alphabet survives a round trip through the modem.
 */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

/**
 * Nonces for joining by sound.
 *
 * The TTL is long relative to how often the screen rotates, on purpose. One
 * frame takes about a second to play and repeats every 1.4, so a phone that
 * starts listening at the wrong moment needs several seconds to catch a whole
 * one — and a nonce that expires while it is still being transmitted is a phone
 * that hears the room perfectly and is turned away. Rotating every six seconds
 * against a fifteen-second life leaves two or three valid at once, which is the
 * overlap that makes the seam invisible.
 */
function newCode() {
  for (let i = 0; i < 50; i++) {
    const code = Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join("")
    if (!rooms.has(code)) return code
  }
  return `R${Date.now().toString(36).toUpperCase().slice(-3)}`
}

function getRoom(code, { create = false, ownerId = null } = {}) {
  const key = String(code ?? "").toUpperCase()
  let room = rooms.get(key)
  if (!room && create) {
    room = Object.assign(G.createRoom(key), {
      sockets: new Map(),
      ownerId,
      /** Ephemeral, per-night, and never written to disk — see `controller:invite`. */
      controllerKey: null,
    })
    rooms.set(key, room)
    console.log(`[room] ${key} opened by ${ownerId ?? "nobody"}`)
  }
  return room ?? null
}

/**
 * Reopen a saved game under its original code.
 *
 * The code is part of what was saved, because it may already be written on a
 * whiteboard — but if that room happens to be live right now, the live one
 * wins. Clobbering a game in progress with a three-day-old snapshot is the one
 * thing this must never do.
 */
/**
 * Delete saved games nobody has touched in a long time.
 *
 * Live rooms are exempt whatever their age — a quiz that has been running all
 * evening is not stale, and its snapshot is rewritten on every change anyway.
 * Failures are logged and otherwise ignored: housekeeping must never be the
 * reason a room cannot be opened.
 */
async function sweepSavedRooms(now = Date.now()) {
  if (!ROOM_TTL_MS) return 0
  let removed = 0
  try {
    removed = await getStore().sweepRooms(now - ROOM_TTL_MS)
  } catch (err) {
    console.error(`[noggin] room sweep failed: ${err.message}`)
    return 0
  }
  if (removed) console.log(`[noggin] swept ${removed} saved game(s) older than ${Math.round(ROOM_TTL_MS / 86_400_000)}d`)
  return removed
}

async function resumeRoom(code) {
  const key = String(code ?? "").toUpperCase()
  if (rooms.has(key)) return rooms.get(key)

  const snapshot = await getStore().loadRoom(key)
  if (!snapshot) return null

  const room = Object.assign(G.restoreRoom(key, snapshot), {
    sockets: new Map(),
    ownerId: snapshot.ownerId ?? null,
    controllerKey: null,
  })
  rooms.set(key, room)
  console.log(`[room] ${key} resumed (${room.players.size} seats, ${room.phase})`)
  return room
}

/** Freeze the room to storage. Returns the summary the host desk shows back. */
async function persistRoom(room) {
  const saved = await getStore().saveRoom({ ...G.snapshotRoom(room), ownerId: room.ownerId ?? null })
  if (saved) room.savedAt = saved.savedAt
  return saved
}

const send = (ws, payload) => {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload))
}

/**
 * Push the room to everyone, redacted per role. Broadcasting the whole snapshot
 * on every change is more traffic than a diff, but a board is a few KB and a
 * client that can never drift out of sync is worth far more than the bytes.
 */
function broadcast(room, effects = []) {
  // Everything that changes in one turn of the event loop goes out as one
  // state: a burst of buzzes is one push, not one per buzz times every phone.
  ;(room.pendingEffects ??= []).push(...effects)
  if (room.flushQueued) return
  room.flushQueued = true
  setImmediate(() => flush(room))
}

/**
 * A join or a leave: at most one push per ROSTER_MS. A QR code going up in
 * front of a full hall is a thousand joins, and pushing the whole room to
 * every phone on each one is a thousand squared sends.
 */
function broadcastRoster(room) {
  if (room.rosterTimer) return
  const wait = (room.flushedAt ?? 0) + ROSTER_MS - Date.now()
  if (wait <= 0) return broadcast(room)
  room.rosterTimer = setTimeout(() => broadcast(room), wait)
  room.rosterTimer.unref?.()
}

function flush(room) {
  const effects = room.pendingEffects
  room.pendingEffects = []
  room.flushQueued = false
  room.flushedAt = Date.now()
  clearTimeout(room.rosterTimer)
  room.rosterTimer = null
  /*
    Serialise once per distinct view, not once per socket.

    Only the final needs a per-player projection — that is where a wager and an
    answer are private to their author. Everywhere else every player sees the
    same thing, so keying on the viewer meant building and stringifying the
    whole state N times for N phones on every buzz, for N identical results.
  */
  const perViewer = room.phase === G.PHASE.FINAL
  const payloads = new Map()

  for (const [ws, meta] of room.sockets) {
    if (ws.readyState !== ws.OPEN) continue
    const key = perViewer && meta.role === "player" ? `p:${meta.playerId}` : meta.role
    let view = payloads.get(key)
    if (view === undefined) {
      const { serverNow, ...state } = G.projectState(room, meta.role, meta.playerId)
      const body = JSON.stringify(state)
      // serverNow is spliced in after the comparison, or no two pushes would ever match.
      view = { body, payload: `{"type":"state","state":${body.slice(0, -1)}${body.length > 2 ? "," : ""}"serverNow":${serverNow}},"effects":${JSON.stringify(effects)}}` }
      payloads.set(key, view)
    }
    // Nothing changed for this screen and nothing to animate: skip the send.
    if (!effects.length && ws.lastBody === view.body) continue
    ws.lastBody = view.body
    ws.send(view.payload)
  }
}

/**
 * Drop rooms nobody is in, but keep them briefly so a host reload rejoins its
 * game — and write the room down before letting go of it. A quiz that ends
 * because everyone closed their laptop should still be there on Saturday.
 */
function sweep(code) {
  const room = rooms.get(code)
  if (!room || room.sockets.size) return
  persistRoom(room).catch((err) => console.error("[noggin] save on empty failed:", err.message))
  setTimeout(() => {
    const r = rooms.get(code)
    if (r && !r.sockets.size) {
      rooms.delete(code)
      console.log(`[room] ${code} closed`)
    }
  }, 30 * 60_000).unref?.()
}

/**
 * End a live room and turn everyone out of it.
 *
 * Deleting only the saved copy used to leave the game still running in memory,
 * with players still buzzing into a room their host thought was gone. Anything
 * that claims to delete a room has to come through here.
 */
function closeLiveRoom(code, message = "The host closed this game.") {
  const room = rooms.get(code)
  if (!room) return false
  for (const [sock] of room.sockets) {
    send(sock, { type: "error", code: "closed", message })
    sock.close()
  }
  clearTimeout(deadlines.get(code))
  deadlines.delete(code)
  clearTimeout(settles.get(code))
  settles.delete(code)
  clearTimeout(saveTimers.get(code))
  saveTimers.delete(code)
  for (const p of room.players.values()) clearTimeout(p.expire)
  rooms.delete(code)
  console.log(`[room] ${code} deleted`)
  return true
}

/**
 * Autosave, debounced.
 *
 * Every mutation marks the room dirty; the write lands a few seconds later. A
 * host judging six answers in ten seconds should cause one write, not six, and
 * nothing here is urgent enough to be worth blocking a broadcast on.
 */
const saveTimers = new Map()

function markDirty(room) {
  if (saveTimers.has(room.code)) return
  const t = setTimeout(() => {
    saveTimers.delete(room.code)
    if (rooms.has(room.code)) persistRoom(room).catch((err) => console.error("[noggin] autosave failed:", err.message))
  }, 4000)
  t.unref?.()
  saveTimers.set(room.code, t)
}

/**
 * Server-side deadlines. A timer that only lives in the host's tab stops when
 * that tab is backgrounded, which on a phone is most of the time — so the relay
 * holds the clock and tells everyone when it runs out.
 */
const deadlines = new Map()

function scheduleDeadline(room) {
  clearTimeout(deadlines.get(room.code))
  const at = room.timer?.endsAt
  if (!at) return
  const t = setTimeout(() => {
    deadlines.delete(room.code)
    if (!room.timer || room.timer.endsAt !== at) return
    const kind = room.timer.kind
    let effects
    if (kind === "arm") {
      // The reading time is up; the buzzer opens on its own.
      room.timer = null
      effects = G.armBuzzer(room)
    } else if (kind === "final") {
      effects = G.lockFinal(room)
    } else if (kind === "lifeline") {
      effects = G.endLifeline(room)
    } else if (kind === "answer" && room.settings.timeoutAsk) {
      // Time ran out, and the host asked to make the call themselves.
      room.timer = null
      room.timedOut = true
      effects = []
    } else if (kind === "answer") {
      // Time ran out on a buzzed-in player: that counts as a miss.
      effects = G.judge(room, false)
    } else {
      effects = G.stopTimer(room)
    }
    broadcast(room, [{ kind: "time-up", of: kind }, ...effects])
    scheduleDeadline(room)
  }, Math.max(0, at - Date.now()))
  t.unref?.()
  deadlines.set(room.code, t)
}

/**
 * Closing a corrected race.
 *
 * Separate from `deadlines` on purpose: this is a sub-second window that must
 * not appear as a countdown on the big screen, and it has to survive whatever
 * else is using the room's one visible timer slot.
 */
const settles = new Map()

function scheduleSettle(room) {
  clearTimeout(settles.get(room.code))
  settles.delete(room.code)
  const at = room.buzzer?.settleUntil
  if (!at) return
  const t = setTimeout(() => {
    settles.delete(room.code)
    const live = rooms.get(room.code)
    if (!live || live.buzzer.settleUntil !== at) return
    apply(live, G.resolveBuzz(live))
  }, Math.max(0, at - Date.now()))
  t.unref?.()
  settles.set(room.code, t)
}

/** Every mutation funnels through here so nobody forgets to re-broadcast. */
function apply(room, effects) {
  scheduleDeadline(room)
  scheduleSettle(room)
  broadcast(room, effects)
  markDirty(room)
  if (effects?.some((e) => e.kind === "game-end")) recordResult(room)
}

/**
 * Write the night down, once, when it genuinely ends.
 *
 * `game-end` fires more than once in a game with a survey — the final produces
 * one, and so does the round after it — so this waits until the running order
 * has nothing left to offer. Writing on the first would record a winner the
 * survey was about to change.
 *
 * Failures are logged and swallowed. A results row is a nice thing to have
 * afterwards; it is not worth ending anybody's game over.
 */
function recordResult(room) {
  if (G.pending(room)) return
  if (room.resultSaved) return
  room.resultSaved = true
  // Counts only: which public board and which pool questions were played.
  const poolIds = room.board.rounds.flatMap((r) => r.categories.flatMap((c) => c.clues.filter((cl) => cl.poolId && cl.status === "played").map((cl) => cl.poolId)))
  if (getStore().community && (room.board.copiedFrom?.publicId || poolIds.length)) {
    getStore().community.recordPlay({ publicId: room.board.copiedFrom?.publicId, questionIds: poolIds }).catch((err) => console.error(`[community] play not counted: ${err.message}`))
  }
  getStore()
    .saveResult(G.summariseGame(room))
    .then((saved) => saved && console.log(`[noggin] recorded ${room.code} as ${saved.id}`))
    .catch((err) => console.error(`[noggin] could not record ${room.code}: ${err.message}`))
}

// ── WebSocket ────────────────────────────────────────────────────────────────

const wss = new WebSocketServer({
  server: http,
  /**
   * No compression. Every frame here is a few hundred bytes of JSON, and
   * deflating one costs more time than it saves on any network a quiz is
   * played on — this is a race decided in tens of milliseconds, not a
   * bandwidth problem. (`ws` defaults this off; stating it stops a future
   * "let's turn on compression" from quietly taxing the buzzer.)
   */
  perMessageDeflate: false,
  // The default is 100 MiB. The largest real frame is a whole board on
  // board:set, which is bounded the same way an HTTP body is.
  maxPayload: 4 * 1024 * 1024,
  /*
    The host and controller screens are authorized by the session cookie the
    browser sends on the upgrade, and browsers do not apply same-origin rules
    to a WebSocket. Without this, a page on any other site (or a sibling
    subdomain, where SameSite=Lax still sends the cookie) could open a socket
    as a signed-in host. Same rule as corsFor: same hostname, or no Origin at
    all (not a browser).
  */
  verifyClient: ({ req }) => sameHostOrigin(req),
})

function sameHostOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return true
  try {
    return new URL(origin).hostname === String(req.headers.host ?? "").split(":")[0]
  } catch {
    return false
  }
}

/**
 * One bad frame from one phone must never take the game down mid-round. Room
 * state is plain objects, so there is nothing to leave half-written — log and
 * carry on beats ending someone's quiz night on a stack trace.
 */
process.on("uncaughtException", (err) => console.error("[noggin] uncaught:", err))
process.on("unhandledRejection", (err) => console.error("[noggin] unhandled rejection:", err))

wss.on("connection", (ws, req) => {
  // ws reports an oversized or malformed frame as an 'error' event and closes the socket itself; unheard, that event crashes the process.
  ws.on("error", () => {})
  /**
   * Nagle's algorithm holds a small write back for up to 40ms waiting for more
   * data to coalesce with. That is a sensible default for bulk transfer and
   * exactly wrong for a buzzer: the whole message *is* the payload, and there
   * is never a second one coming to justify the wait.
   */
  req.socket.setNoDelay(true)

  /** @type {{ code: string|null, role: string, playerId: string|null, user: any }} */
  const meta = { code: null, role: "display", playerId: null, user: null }
  // A browser sends its cookies on the upgrade, so the socket can be identified
  // the same way an HTTP request is — no second token to mint or leak.
  ws.upgradeReq = req
  ws.isAlive = true
  // The interval below needs to know whose socket this is.
  ws.nogginMeta = meta
  /** Recent round-trip samples, newest last. See `lagPings`. */
  ws.lagSamples = []
  ws.lagPingAt = 0

  ws.on("pong", () => {
    ws.isAlive = true
    if (!ws.lagPingAt) return

    /*
      A round trip the *relay* timed, at the protocol level.

      This is the number ping correction runs on, and it has to be measured
      here rather than reported by the phone: correction credits a slow
      connection, so a client that could name its own latency would name a
      generous one. A WebSocket pong is answered by the browser's networking
      stack, which page script does not get to schedule.

      The median of the last few samples, not the latest — wifi produces the
      occasional 900ms outlier and one of those should not decide a race.
    */
    ws.lagSamples.push(Date.now() - ws.lagPingAt)
    ws.lagPingAt = 0
    if (ws.lagSamples.length > LAG_SAMPLES) ws.lagSamples.shift()

    const room = meta.code ? rooms.get(meta.code) : null
    const player = meta.playerId && room?.players.get(meta.playerId)
    if (player) player.lag = median(ws.lagSamples)
  })

  ws.on("message", (raw) => {
    // Fixed window per socket, well above a host driving the board flat out;
    // what it stops is a script hammering joins or buzzes.
    const now = Date.now()
    if (now - (ws.windowStart ?? 0) > 10_000) Object.assign(ws, { windowStart: now, windowCount: 0 })
    if (++ws.windowCount > 200) return ws.close(1008, "Too many messages")
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      return
    }
    // JSON.parse happily returns null, 42 or "hi" — all of which throw on the
    // first property read and would take the relay with them.
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) return

    if (msg.type === "ping") return send(ws, { type: "pong", serverNow: Date.now() })

    if (msg.type === "join") {
      handleJoin(ws, meta, msg, req).catch((err) => {
        console.error("[noggin] join failed:", err.message)
        send(ws, { type: "error", code: "join-failed", message: "Could not open that room." })
      })
      return
    }

    const room = meta.code ? rooms.get(meta.code) : null
    if (!room) return

    // Host and controller share one command surface — the remote controller in
    // phase 2 is a second privileged client, not a second protocol.
    const privileged = meta.role === "host" || meta.role === "controller"
    if (privileged) return handleHostMessage(room, meta, ws, msg)
    return handlePlayerMessage(room, meta, msg)
  })

  ws.on("close", () => {
    if (!meta.code) return
    const room = rooms.get(meta.code)
    if (!room) return
    room.sockets.delete(ws)
    // Someone stopped driving. The others should see the seat empty rather
    // than assume a silent screen is still watching.
    if (meta.opId) room.operators.delete(meta.opId)

    if (meta.role === "player" && meta.playerId) {
      const player = room.players.get(meta.playerId)
      /*
        Only if this socket is still the one sitting in the seat.

        A reload opens the new connection *before* the old one reports itself
        closed, so this handler runs after the player is already back. Marking
        them disconnected then was bad enough — the roster showed them away and
        the grace timer queued their deletion — but the worse case was a phone
        with no stored id: `findSeat` only adopts a seat nobody is sitting in,
        the old seat still looked connected, so the rejoin built a *second*
        seat and the duplicate-name rule christened it "Alice 2".
      */
      // Hold the seat for the whole game. A phone that locks its screen, closes
      // the tab or blips off wifi must come back to the same name and score.
      if (player && player.socket === ws) player.connected = false
      console.log(`[ws] player ${meta.playerId} left ${meta.code}`)
    }
    broadcastRoster(room)
    sweep(meta.code)
  })
})

/** Which screen a privileged client is. See `handleJoin`. */
const SURFACES = new Set(["desk", "cards", "control"])

async function handleJoin(ws, meta, msg, req) {
  const role = ["host", "display", "player", "controller"].includes(msg.role) ? msg.role : "display"
  const wanted = String(msg.code ?? "").toUpperCase()
  const privileged = role === "host" || role === "controller"

  // The two privileged roles can read every clue and answer and can move the
  // game. Neither is reachable without a session — or, for a controller, the
  // key the host handed out for this room tonight.
  // Players too: a Club account can reclaim its own seat from another device.
  const user = await currentUser(req)
  const controllerKey = String(msg.key ?? "")
  if (role === "host" && !user) {
    return send(ws, { type: "error", code: "auth", message: "Sign in to host a game." })
  }

  // A code that isn't live may still be a saved game. Everyone gets the chance
  // to wake one — a player arriving first on resume night shouldn't be told the
  // room doesn't exist just because the host hasn't opened their laptop yet.
  let room = wanted ? rooms.get(wanted) ?? (await resumeRoom(wanted)) : null

  // Only the host desk may conjure a *new* room; a phone typing a wrong code
  // should be told so, not dropped into an empty room of its own.
  if (!room && role === "host") room = getRoom(wanted || newCode(), { create: true, ownerId: user.id })
  if (!room) return send(ws, { type: "error", code: "no-room", message: "No game with that code." })

  if (role === "host") {
    // A room saved before accounts existed has no owner; the first host to open
    // it adopts it. One that is already owned is not up for grabs.
    if (!room.ownerId) room.ownerId = user.id
    else if (room.ownerId !== user.id) {
      return send(ws, { type: "error", code: "forbidden", message: "That game belongs to someone else." })
    }
  }

  if (role === "controller") {
    const owner = user && room.ownerId === user.id
    const invited = !!room.controllerKey && controllerKey === room.controllerKey
    if (!owner && !invited) {
      return send(ws, { type: "error", code: "auth", message: "This controller link is not valid for that game." })
    }
  }

  let seat = null
  if (role === "player") {
    seat = findSeat(room, msg.token, user?.clubSub ?? null)
    // A bare name is not proof: that seat waits for the host, and this socket stays out of the room meanwhile.
    const claim = !seat && [...room.players.values()].find((p) => !occupied(p) && sameName(p.name, playerName(msg)))
    if (claim) return askForSeat(room, claim, ws, msg)
  }

  meta.user = privileged ? user : null

  meta.code = room.code
  meta.role = role
  room.sockets.set(ws, meta)

  /*
    Name the operator, so the other privileged screens can see them.

    The surface matters as much as the person: `/cards` and `/control` both
    join as controllers because they have the same authority, but "Alice on the
    cue cards" and "Alice on the controller" are different facts to the person
    reading it — one is holding a tablet and reading aloud, the other is driving
    the board.
  */
  if (privileged) {
    meta.opId = `op_${Math.random().toString(36).slice(2, 10)}`
    meta.opName = user?.name || user?.email?.split("@")[0] || "Guest"
    meta.surface = SURFACES.has(msg.surface) ? msg.surface : role === "host" ? "desk" : "control"
    room.operators.set(meta.opId, { id: meta.opId, name: meta.opName, surface: meta.surface, since: Date.now() })
  }

  if (role === "player") seatPlayer(room, ws, meta, msg, seat, user?.clubSub ?? null)
  else {
    send(ws, { type: "joined", code: room.code, role })
    console.log(`[ws] ${role} joined ${room.code}`)
  }

  broadcastRoster(room)
}

const playerName = (msg) => String(msg.name ?? "").trim().slice(0, 16) || "Player"

/** Put a player in `seat` (theirs, found by token or Club) or in a new one. */
function seatPlayer(room, ws, meta, msg, seat, clubSub) {
  const role = "player"
  {
    let name = playerName(msg)
    // The token is the seat's secret, handed back so this phone can resume it.
    const token = seat && msg.token && seat.tokenHash === hashToken(msg.token) ? String(msg.token) : newSessionToken()

    if (seat) {
      // Its owner is back, so nobody else's claim on it stands.
      endRequest(room, seat, "That player is back on their own phone.")
      seat.tokenHash = hashToken(token)
      seat.clubSub ??= clubSub
      seat.connected = true
      seat.name = name || seat.name
      /*
        A returning phone keeps the side it is on.

        Only an unseated one is placed by what it asked for. The host can move
        people, and a reload carrying a stale choice would quietly undo that —
        the desk is the authority on who is on which team once the game is
        running, not a phone remembering what it picked twenty minutes ago.
      */
      if (room.settings.teams && !seat.teamId) {
        const wanted = String(msg.teamId ?? "")
        if (wanted && room.teams.has(wanted)) seat.teamId = wanted
      }
      meta.playerId = seat.id
      // Whose socket this seat now belongs to. See the close handler: a reload
      // opens the new connection before the old one reports itself shut.
      seat.socket = ws
    } else {
      // Two people really are called Alice. Distinguishing them beats handing
      // the second one a seat with the first one's score on it.
      if (nameTaken(room, name)) {
        let n = 2
        while (nameTaken(room, `${name} ${n}`) && n < 20) n++
        name = `${name} ${n}`.slice(0, 16)
      }
      const id = `p_${Math.random().toString(36).slice(2, 10)}`
      const player = G.makePlayer(id, name)
      player.lifelines = { ...room.settings.lifelines }
      player.socket = ws
      player.tokenHash = hashToken(token)
      player.clubSub = clubSub
      room.players.set(id, player)
      meta.playerId = id
      /*
        Somewhere to sit.

        Where they asked, if they asked and the side still exists — the join
        screen offers the teams, so a phone that picked one has already made
        this decision and the host should not have to redo it. Otherwise the
        smallest team, which is both the fair answer and the one they would
        have picked: a phone arriving on team night with no side cannot buzz
        for anyone, and the host is busy.
      */
      if (room.settings.teams) {
        const wanted = String(msg.teamId ?? "")
        if (wanted && room.teams.has(wanted)) player.teamId = wanted
        G.seatStragglers(room)
      }
    }
    send(ws, { type: "joined", playerId: meta.playerId, token, code: room.code, role })
    console.log(`[ws] player ${meta.playerId} joined ${room.code} (${room.players.size} seated)`)
  }
}

/** How long a name claim waits for the host before it is turned down. */
const REQUEST_MS = Number(process.env.NOGGIN_REJOIN_MS) || 2 * 60_000

/**
 * A new device asking for a dropped seat by name. The host decides; until then
 * the socket is in no room and is sent nothing from it.
 */
function askForSeat(room, seat, ws, msg) {
  if (![...room.sockets.values()].some((m) => m.role === "host")) {
    return send(ws, { type: "error", code: "rejoin-denied", message: "That seat is taken. Use the phone you joined on, or wait for the host." })
  }
  if (seat.request) return send(ws, { type: "error", code: "rejoin-denied", message: "Someone already asked for that seat." })
  const request = { ws, msg }
  request.timer = setTimeout(() => endRequest(room, seat, "The host did not answer."), REQUEST_MS)
  request.timer.unref?.()
  seat.request = request
  ws.once("close", () => seat.request === request && endRequest(room, seat))
  send(ws, { type: "error", code: "rejoin-wait", message: `Asked the host to give ${seat.name} their seat back…` })
  broadcast(room)
}

/** Drop a seat's pending claim, telling the asker `message` if given. Returns the claim. */
function endRequest(room, seat, message) {
  const r = seat.request
  if (!r) return null
  clearTimeout(r.timer)
  seat.request = null
  if (message) send(r.ws, { type: "error", code: "rejoin-denied", message })
  broadcast(room)
  return r
}

const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase()

const nameTaken = (room, name) => [...room.players.values()].some((p) => sameName(p.name, name))

/**
 * Find the seat a joining player already owns.
 *
 * The seat token in localStorage is the reliable route. It is a secret the
 * relay handed this phone in `joined`, unlike the player id, which every
 * screen in the room can read; matching on the id let anyone take a live seat.
 *
 * The token is gone the moment someone reloads in a private tab, clears their
 * browser, or reconnects from a second device. The same Club account (read
 * from the server session, never from anything the page can write) is treated
 * as that person coming back. A name alone is not: see `askForSeat`.
 *
 * A *connected* seat is never adopted by Club account.
 */
function findSeat(room, token, clubSub) {
  const seats = [...room.players.values()]
  const hash = token ? hashToken(token) : null
  return (
    (hash && seats.find((p) => p.tokenHash === hash)) ||
    (clubSub && seats.find((p) => !occupied(p) && p.clubSub === clubSub)) ||
    null
  )
}

/**
 * Whether somebody is genuinely sitting in this seat right now.
 *
 * `connected` alone is not the question. A reload opens the new socket before
 * the old one's close event fires, so for that moment the flag still says yes
 * while the socket underneath it is already shut — and a phone with no stored
 * id (a private tab, or storage the browser refused to write) was told its own
 * seat was taken, given a new one, and renamed "Alice 2" beside itself.
 *
 * Asking the socket is the honest test: a seat whose connection has gone is
 * empty whatever the bookkeeping says.
 */
const occupied = (p) => p.connected && !!p.socket && p.socket.readyState === WebSocket.OPEN

/**
 * What each command is called, when someone else has to read about it.
 *
 * Only the ones worth reporting. A settings toggle or a score nudge is a fact
 * on screen already; "armed the buzzer" is the one that matters, because it is
 * the one two operators press at once.
 */
const ACTION_LABELS = {
  "game:start": "opened the board",
  "clue:select": "picked a clue",
  "buzzer:arm": "armed the buzzer",
  "buzzer:lock": "locked the buzzer",
  "buzzer:reset": "reset the race",
  "buzzer:reopen": "reopened the buzzer",
  "buzzer:check": "started a buzzer test",
  "buzzer:check-stop": "ended the buzzer test",
  judge: "ruled on an answer",
  "judge:undo": "took back a ruling",
  "clue:reveal": "revealed the answer",
  "clue:close": "closed the clue",
  "round:next": "started the next round",
  "game:pause": "paused the room",
  "game:resume": "let the room go",
  "wager:who": "named who found the nitro",
  "wager:set": "locked a wager",
  "final:open": "opened the final",
  "final:start": "showed the final clue",
  "final:reveal": "started revealing",
  "final:up": "chose who to turn over",
  "final:judge": "ruled on the final",
  "survey:open": "started the survey round",
  "survey:next": "moved to the next survey question",
  "survey:reveal": "opened a survey answer",
  "survey:strike": "gave a strike",
  "survey:turn": "started a survey run",
  "survey:mark": "marked a survey answer",
  "survey:endturn": "ended a survey run",
  "survey:show": "opened the survey board",
  "survey:close": "ended the survey round",
  "tiebreak:open": "started a tie-break",
  "tiebreak:judge": "ruled on the tie-break",
  "tiebreak:again": "reran the tie-break",
  "tiebreak:award": "awarded the tie-break",
  "lifeline:grant": "granted a phone call",
  "lifeline:start": "started the phone clock",
  "timer:hold": "held the clock",
  "timer:release": "restarted the clock",
  "game:reset": "reset the game",
  "room:delete": "deleted the game",
}

function handleHostMessage(room, meta, ws, msg) {
  // Note who moved before doing it, so the effects that go out carry the name
  // of whoever caused them rather than arriving from nowhere.
  const label = ACTION_LABELS[msg.type]
  if (label) {
    room.lastAction = { by: meta.opId, name: meta.opName, surface: meta.surface, what: label, at: Date.now() }
  }

  switch (msg.type) {
    case "board:set": {
      // Replacing the board mid-clue would pull the rug out from under the
      // display, so it is only accepted from a resting state.
      if (room.phase !== G.PHASE.LOBBY && room.phase !== G.PHASE.BOARD && room.phase !== G.PHASE.INTERMISSION) {
        return send(ws, { type: "error", code: "busy", message: "Close the clue before editing the board." })
      }
      room.board = G.normaliseBoard(msg.board)
      // normaliseBoard rebuilds the object from known fields only, so the owner
      // has to be re-stamped or the board comes back belonging to nobody — and
      // its own author is then refused when they try to open it.
      room.board.ownerId = room.ownerId ?? null
      getStore()
        .saveBoard(room.board)
        .catch((err) => console.error("[noggin] board save failed:", err.message))
      return apply(room, [{ kind: "board-set" }])
    }

    // Put the game down and pick it up another night. Explicit, even though
    // autosave already runs — a host wants to be *told* it is safe to close
    // the laptop, not to assume it.
    // A second pair of hands, without an account. The key is minted on demand,
    // lives only in memory, and dies with the room — a link that works tonight
    // and not next Tuesday is the right lifetime for "you drive the board".
    case "controller:invite": {
      if (meta.role !== "host") return
      room.controllerKey = newControllerKey()
      return send(ws, { type: "controller-key", code: room.code, key: room.controllerKey })
    }

    case "controller:revoke": {
      if (meta.role !== "host") return
      room.controllerKey = null
      for (const [sock, m] of room.sockets) {
        if (m.role === "controller" && !(m.user && m.user.id === room.ownerId)) {
          send(sock, { type: "error", code: "revoked", message: "The host ended this controller session." })
          sock.close()
        }
      }
      return send(ws, { type: "controller-key", code: room.code, key: null })
    }

    case "room:save": {
      persistRoom(room)
        .then((saved) => {
          send(ws, { type: "saved", code: room.code, savedAt: saved?.savedAt ?? Date.now() })
          broadcast(room, [{ kind: "room-saved" }])
        })
        .catch((err) => send(ws, { type: "error", code: "save-failed", message: err.message }))
      return
    }

    // Ends the game for everyone and removes every trace of it.
    case "room:delete": {
      if (meta.role !== "host") return
      const doomed = room.code
      getStore()
        .deleteRoom(doomed)
        .catch((err) => console.error("[noggin] delete failed:", err.message))
      send(ws, { type: "deleted", code: doomed })
      closeLiveRoom(doomed)
      return
    }

    case "room:forget": {
      getStore()
        .deleteRoom(room.code)
        .then(() => send(ws, { type: "forgotten", code: room.code }))
        .catch((err) => send(ws, { type: "error", code: "forget-failed", message: err.message }))
      return
    }
    case "settings:set": {
      const next = pick(msg.settings, Object.keys(G.DEFAULTS))
      // Team mode is a rule with consequences — sides to create, stragglers to
      // seat, scores to carry — so it goes through its own mutator rather than
      // being written straight into settings like a number of seconds.
      const wantsTeams = "teams" in next ? !!next.teams : null
      delete next.teams
      // A setting with a fixed vocabulary, arriving from a client. Anything
      // that is not the one alternative is the default.
      if ("teamBuzz" in next) next.teamBuzz = next.teamBuzz === "seat" ? "seat" : "side"
      room.settings = { ...room.settings, ...next }
      const fx = wantsTeams == null ? [] : G.setTeamMode(room, wantsTeams)
      return apply(room, [{ kind: "settings" }, ...fx])
    }

    // ── Teams ──
    case "team:create":
      G.createTeam(room, msg.name)
      return apply(room, [{ kind: "teams" }])
    case "team:rename":
      return apply(room, G.renameTeam(room, msg.teamId, msg.name))
    case "team:delete":
      return apply(room, G.deleteTeam(room, msg.teamId))
    case "team:assign":
      return apply(room, G.assignTeam(room, msg.playerId, msg.teamId))
    case "team:autofill":
      return apply(room, G.autoTeams(room, msg.count))

    // ── Before the first clue ──
    case "buzzer:check":
      return apply(room, G.startCheck(room))
    case "buzzer:check-stop":
      return apply(room, G.stopCheck(room))

    // ── The room, held ──
    case "game:pause":
      return apply(room, G.pauseGame(room))
    case "game:resume":
      return apply(room, G.resumeGame(room))

    /*
      The soundboard.

      Nothing about the game changes, so this is a broadcast rather than a
      mutation — the cue is transient by nature and replaying it to a screen
      that reconnects five seconds later would be a ghost applauding an empty
      room. The big screen is the only client that acts on it; that is where
      the speakers are.
    */
    case "sfx:play":
      return broadcast(room, [{ kind: "sfx", cue: String(msg.cue ?? "").slice(0, 24) }])

    // Play, pause or restart whatever clip the big screen is showing. Transient
    // for the same reason as a cue: a reloaded screen autoplays it anyway.
    case "media:control": {
      const action = ["play", "pause", "restart"].includes(msg.action) ? msg.action : null
      return action && broadcast(room, [{ kind: "media", action }])
    }

    // Music, by contrast, is a state: a display that reloads mid-round should
    // come back with the bed still playing rather than in silence.
    case "music:set": {
      room.music = !!msg.on
      return apply(room, [{ kind: "music", on: room.music }])
    }
    case "join:show": {
      room.showJoin = !!msg.on
      return apply(room, [])
    }
    case "game:start":
      return apply(room, G.startGame(room))
    case "clue:select":
      return apply(room, G.selectClue(room, Number(msg.catIndex), Number(msg.clueIndex)))
    case "wager:who":
      return apply(room, G.setWagerWho(room, String(msg.playerId ?? "")))
    case "wager:set":
      // A side, which on team night is a team id and otherwise a player's.
      return apply(room, G.setWager(room, msg.teamId ?? msg.playerId, msg.amount))
    case "buzzer:arm":
      return apply(room, G.armBuzzer(room))
    case "buzzer:lock":
      return apply(room, G.lockBuzzer(room))
    case "buzzer:reset":
      return apply(room, G.resetBuzzer(room))
    case "buzzer:reopen":
      return apply(room, G.reopenBuzzer(room))
    case "judge":
      return apply(room, G.judge(room, !!msg.correct, msg.playerId))
    case "judge:undo":
      return apply(room, G.undoJudgement(room))
    case "final:open":
      return apply(room, G.openFinal(room))
    case "final:start":
      return apply(room, G.startFinal(room))
    case "final:lock":
      return apply(room, G.lockFinal(room))
    case "final:reveal":
      return apply(room, G.revealFinal(room))
    case "final:up":
      return apply(room, G.setFinalUp(room, msg.unitId))
    case "final:judge":
      return apply(room, G.judgeFinal(room, !!msg.correct))

    // ── The survey round ──
    case "survey:open":
      return apply(room, G.openSurvey(room))
    case "survey:next":
      return apply(room, G.nextQuestion(room, msg.delta))
    case "survey:reveal":
      return apply(room, G.revealSurvey(room, Number(msg.index), msg.unitId))
    case "survey:strike":
      return apply(room, G.strikeSurvey(room, msg.unitId))
    case "survey:turn":
      return apply(room, G.startSurveyTurn(room, msg.unitId))
    case "survey:mark":
      return apply(room, G.markSurvey(room, msg.q, msg.index, msg.unitId))
    case "survey:endturn":
      return apply(room, G.endSurveyTurn(room))
    case "survey:show":
      return apply(room, G.showSurvey(room))
    case "survey:close":
      return apply(room, G.closeSurvey(room))

    // ── Level at the top ──
    case "tiebreak:open":
      return apply(room, G.openTiebreak(room))
    case "tiebreak:judge":
      return apply(room, G.judgeTiebreak(room, !!msg.correct, msg.unitId, !!msg.bonus))
    case "tiebreak:again":
      return apply(room, G.tiebreakAgain(room))
    case "tiebreak:award":
      return apply(room, G.awardTiebreak(room, msg.unitId, !!msg.bonus))
    case "clue:reveal":
      return apply(room, G.revealAnswer(room))
    case "clue:close":
      return apply(room, G.closeClue(room))
    case "round:next":
      return apply(room, G.nextRound(room))
    case "score:adjust":
      return apply(room, G.adjustScore(room, msg.playerId, msg.delta))
    case "score:set":
      return apply(room, G.setScore(room, msg.playerId, msg.score))
    case "timer:start":
      return apply(room, G.startTimer(room, msg.seconds, msg.kind))
    case "timer:stop":
      return apply(room, G.stopTimer(room))
    case "timer:hold":
      return apply(room, G.holdTimer(room))
    case "timer:release":
      return apply(room, G.releaseTimer(room))
    case "lifeline:grant":
      return apply(room, G.grantLifeline(room, msg.playerId, msg.lifeline ?? "phone"))
    case "lifeline:start":
      return apply(room, G.startLifeline(room))
    case "lifeline:end":
      return apply(room, G.endLifeline(room))
    case "lifeline:restore":
      return apply(room, G.restoreLifeline(room, msg.playerId, msg.lifeline ?? "phone"))
    case "player:rename": {
      const p = room.players.get(msg.playerId)
      if (p) p.name = String(msg.name ?? "").trim().slice(0, 16) || p.name
      return apply(room, [])
    }
    case "rejoin:allow":
    case "rejoin:deny": {
      if (meta.role !== "host") return
      const seat = room.players.get(msg.playerId)
      const allow = msg.type === "rejoin:allow"
      const r = seat && endRequest(room, seat, allow ? null : "The host said no.")
      if (!r || !allow) return
      // A fresh token: the one the old phone holds stops working here.
      const m = r.ws.nogginMeta
      m.code = room.code
      m.role = "player"
      room.sockets.set(r.ws, m)
      seatPlayer(room, r.ws, m, { ...r.msg, token: null }, seat, null)
      return broadcastRoster(room)
    }
    case "player:kick": {
      const p = room.players.get(msg.playerId)
      if (p) endRequest(room, p, "That player was removed from the game.")
      room.players.delete(msg.playerId)
      for (const [sock, m] of room.sockets) {
        if (m.playerId === msg.playerId) {
          send(sock, { type: "error", code: "kicked", message: "You were removed from the game." })
          sock.close()
        }
      }
      return apply(room, [{ kind: "kick", playerId: msg.playerId }])
    }
    case "game:reset":
      return apply(room, G.resetGame(room))
  }
}

function handlePlayerMessage(room, meta, msg) {
  if (!meta.playerId) return
  switch (msg.type) {
    case "buzz": {
      const effects = G.buzz(room, meta.playerId)
      /*
        No effects means the press changed nothing anyone can see — a second
        sound-check press, a player who is already spent, one who is locked
        out, one already in the race. Re-broadcasting the whole room for that
        is pure waste, and worse: it makes every ignored press cost N sends,
        so a phone with a stuck button (or a client that reacts to state by
        pressing) amplifies itself into a storm.
      */
      if (!effects.length) return
      return apply(room, effects)
    }

    /*
      A phone reporting its own round-trip.

      Diagnostic only, and never allowed near the ordering of a race — a client
      that could say "I am fast" eventually would. It exists so the host can see
      *before* the game which phone is on bad wifi, rather than working it out
      from someone losing every buzz.
    */
    case "rtt": {
      const player = room.players.get(meta.playerId)
      if (!player) return
      const ms = Number(msg.ms)
      player.rtt = Number.isFinite(ms) ? Math.max(0, Math.min(Math.round(ms), 9999)) : null
      // No broadcast: this arrives every few seconds from every phone, and
      // nothing on screen is urgent enough to redraw the room for.
      return
    }
    case "final:wager":
      return apply(room, G.setFinalWager(room, meta.playerId, msg.amount))
    case "final:answer":
      return apply(room, G.setFinalAnswer(room, meta.playerId, msg.text))
    case "survey:say":
      return apply(room, G.saySurvey(room, meta.playerId, msg.text))
    /*
      A reaction is noise, not state: it goes straight to the screens that draw
      it, as its own small message, rather than redrawing the whole room for
      every phone. The big screen always; phones only when they are the screen.
    */
    case "react": {
      const emoji = G.react(room, meta.playerId, msg.index)
      if (!emoji) return
      // `from` is the podium it rises out of: the team's on team night.
      const out = JSON.stringify({ type: "react", emoji, id: `${meta.playerId}:${Date.now()}`, from: G.scorer(room, meta.playerId)?.id ?? meta.playerId })
      for (const [sock, m] of room.sockets) {
        if (m.role === "display" || (room.settings.noScreen && m.role === "player")) {
          if (sock.readyState === 1) sock.send(out)
        }
      }
      return
    }
    case "lifeline:request": {
      // The player asks; the host still has to grant it, so this is a signal,
      // not a mutation. Nothing about the game changes until the host acts.
      const player = room.players.get(meta.playerId)
      const type = msg.lifeline ?? "phone"
      const purse = G.scorer(room, meta.playerId) ?? player
      if (!player || (purse.lifelines?.[type] ?? 0) <= 0 || !G.holdsFloor(room, meta.playerId)) return
      // The clock stops the moment they ask: the host still has to grant it,
      // and the seconds that takes are not the player's to lose.
      return apply(room, [{ kind: "lifeline-request", playerId: meta.playerId, type }, ...G.holdTimer(room)])
    }
  }
}

const pick = (obj, keys) => {
  const out = {}
  if (!obj || typeof obj !== "object") return out
  for (const k of keys) if (k in obj) out[k] = obj[k]
  return out
}

/**
 * Time each phone's round trip, often enough to be current.
 *
 * Separate from the liveness heartbeat below, which is deliberately left alone:
 * that one is proven and reaping sockets is not something to risk for a
 * measurement. This only pings sockets that are seated players, and never
 * stacks a second ping on an unanswered one.
 */
const lagPings = setInterval(() => {
  const now = Date.now()
  for (const ws of wss.clients) {
    const meta = ws.nogginMeta
    if (!meta?.playerId || ws.readyState !== ws.OPEN || ws.lagPingAt) continue
    // A fresh phone is sampled every second until its median means something,
    // so evening out is accurate seconds after joining, not half a minute.
    if (ws.lagSamples.length >= LAG_SAMPLES && now - (ws.lagSentAt ?? 0) < LAG_PING_MS) continue
    ws.lagPingAt = ws.lagSentAt = now
    ws.ping()
  }
}, LAG_TICK_MS)
wss.on("close", () => clearInterval(lagPings))

// Reap half-open sockets — phones that sleep or leave wifi never send a close frame.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate()
      continue
    }
    ws.isAlive = false
    ws.ping()
  }
}, 30_000)
wss.on("close", () => clearInterval(heartbeat))

/**
 * Storage first, then the socket. A request that arrives before the store is
 * ready would throw out of `getStore()`, and the window is real — Astro and the
 * relay start together, and the browser is already asking.
 */
await initStore()

/*
  Housekeeping, on a slow timer.

  Once at startup so a long-running box that is restarted occasionally still
  gets tidied, then every few hours. `unref` so this timer never holds the
  process open — a relay that will not shut down because it is waiting to sweep
  is a worse problem than a stale row.
*/
sweepSavedRooms().catch(() => {})
setInterval(() => sweepSavedRooms().catch(() => {}), ROOM_SWEEP_MS).unref?.()
scheduleDiscovery(getStore())
seedPool(getStore()).catch((err) => console.error(`[pool] seed failed: ${err.message}`))

http.listen(PORT, "0.0.0.0", () => {
  const ips = lanAddresses()
  console.log(`[noggin] relay on http://0.0.0.0:${PORT}`)
  if (ips.length) console.log(`[noggin] LAN: ${ips.map((i) => `http://${i}:${PORT}`).join("  ")}`)
})

// Write every live room down before going away, so a Ctrl-C mid-quiz is
// recoverable rather than fatal.
let shuttingDown = false
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    if (shuttingDown) process.exit(0)
    shuttingDown = true
    await Promise.allSettled([...rooms.values()].map(persistRoom))
    await getStore().close()
    process.exit(0)
  })
}
