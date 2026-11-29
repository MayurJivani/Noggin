import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Reset and sign-in links by email, against a real relay with no Brevo key.
 * In development the relay prints the link instead of sending it, which is
 * what these read back.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PORT = 4398
const BASE = `http://127.0.0.1:${PORT}`

let server
let dataDir
let log = ""

before(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), "noggin-mail-"))
  server = spawn(process.execPath, [path.join(ROOT, "server", "index.js")], {
    env: {
      ...process.env,
      NOGGIN_PORT: String(PORT),
      NOGGIN_DATA_DIR: path.join(dataDir, "boards"),
      NOGGIN_ROOM_DIR: path.join(dataDir, "rooms"),
      NOGGIN_RESULT_DIR: path.join(dataDir, "results"),
      NOGGIN_CLUE_DIR: path.join(dataDir, "clues"),
      NOGGIN_USER_DIR: path.join(dataDir, "users"),
      NOGGIN_UPLOAD_DIR: path.join(dataDir, "uploads"),
      NOGGIN_ALLOW_SIGNUP: "1",
      NODE_ENV: "development",
      PUBLIC_URL: "https://noggin.test",
      BREVO_API_KEY: "",
      // Earlier tests send 5 links; the last test needs the 7th refused.
      NOGGIN_MAIL_PER_HOUR: "6",
      DATABASE_URL: "",
    },
    stdio: ["ignore", "pipe", "ignore"],
  })
  server.stdout.on("data", (c) => (log += c))
  for (let i = 0; i < 60; i++) {
    if (await fetch(`${BASE}/net`).then((r) => r.ok, () => false)) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error("relay never came up")
})

after(async () => {
  if (server && server.exitCode === null) {
    await new Promise((resolve) => {
      server.once("exit", resolve)
      server.kill("SIGTERM")
      setTimeout(resolve, 3000).unref?.()
    })
  }
  if (dataDir) rmSync(dataDir, { recursive: true, force: true })
})

const post = (route, body, cookie = "") =>
  fetch(`${BASE}/auth/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(body),
  })
const jarOf = (res) => (res.headers.get("set-cookie") ?? "").split(";")[0]
const me = (cookie) => fetch(`${BASE}/auth/me`, { headers: { Cookie: cookie } }).then((r) => r.json())

/** Ask for a link and wait for the relay to print it. */
async function linkFor(kind, email) {
  const seen = log.length
  const res = await post(`${kind}-request`, { email })
  assert.equal(res.status, 200)
  for (let i = 0; i < 50; i++) {
    const m = log.slice(seen).match(new RegExp(`dev ${kind} link for ${email}: (\\S+)`))
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`no ${kind} link printed`)
}
const tokenOf = (url) => new URL(url).hash.slice(1)

test("an unknown email gets the same answer and no link", async () => {
  await post("signup", { email: "known@example.com", password: "known password" })
  const seen = log.length
  const known = await post("reset-request", { email: "known@example.com" })
  const unknown = await post("reset-request", { email: "nobody@example.com" })
  assert.equal(known.status, 200)
  assert.equal(unknown.status, 200)
  assert.deepEqual(await known.json(), await unknown.json())
  await new Promise((r) => setTimeout(r, 300))
  assert.doesNotMatch(log.slice(seen), /nobody@example\.com/)
})

test("a reset link sets the password once and turns out old sessions", async () => {
  const email = "reset@example.com"
  const old = jarOf(await post("signup", { email, password: "first password" }))
  assert.equal((await me(old)).user.email, email)

  const url = await linkFor("reset", email)
  assert.match(url, /^https:\/\/noggin\.test\/reset#[\w-]{43}$/, "token travels in the fragment")
  const token = tokenOf(url)

  assert.equal((await post("reset", { token, password: "short" })).status, 400)
  const ok = await post("reset", { token, password: "second password" })
  assert.equal(ok.status, 200, "a short password did not burn the link")
  assert.equal((await me(jarOf(ok))).user.email, email, "signed in with the new session")
  assert.equal((await me(old)).user, null, "the old session is gone")

  assert.equal((await post("reset", { token, password: "third password" })).status, 400, "single use")
  assert.equal((await post("login", { email, password: "second password" })).status, 200)
})

test("a newer link voids the older one", async () => {
  const email = "twice@example.com"
  await post("signup", { email, password: "some password" })
  const first = tokenOf(await linkFor("magic", email))
  const second = tokenOf(await linkFor("magic", email))
  assert.equal((await post("magic", { token: first })).status, 400)
  assert.equal((await post("magic", { token: second })).status, 200)
})

test("a magic link signs in once, and is not a reset link", async () => {
  const email = "magic@example.com"
  await post("signup", { email, password: "magic password" })
  const token = tokenOf(await linkFor("magic", email))

  assert.equal((await post("reset", { token, password: "hijacked password" })).status, 400, "kinds do not mix")
  const res = await post("magic", { token })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("set-cookie"), /HttpOnly; SameSite=Lax/, "same cookie as a normal login")
  assert.equal((await me(jarOf(res))).user.email, email)
  assert.equal((await post("magic", { token })).status, 400, "single use")
})

test("links stop once the hourly send cap is reached, with the same answer", async () => {
  const email = "capped@example.com"
  await post("signup", { email, password: "capped password" })
  await linkFor("magic", email)
  const seen = log.length
  const res = await post("magic-request", { email })
  assert.equal(res.status, 200)
  await new Promise((r) => setTimeout(r, 300))
  assert.doesNotMatch(log.slice(seen), /dev magic link/)
})
