import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { generateKeyPairSync, sign } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createClubSso } from "../server/club-sso.js"

/**
 * Sign in with Futile Club. Tokens are signed here with a local Ed25519 key and
 * handed to the client through `fetchKeys`, so nothing touches the network.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PORT = 4397
const BASE = `http://127.0.0.1:${PORT}`
const CLUB = "https://club.futile.studio"

const { privateKey, publicKey } = generateKeyPairSync("ed25519")
const club = createClubSso({
  client: "noggin",
  publicUrl: "https://noggin.test",
  fetchKeys: async () => ({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1" }] }),
})

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
function token(claims) {
  const now = Math.floor(Date.now() / 1000)
  const body = `${b64({ alg: "EdDSA", typ: "JWT", kid: "k1" })}.${b64({ iss: CLUB, aud: "noggin", iat: now, exp: now + 120, jti: crypto.randomUUID(), ...claims })}`
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString("base64url")}`
}
const player = (sub, email, name = "Club Name") => {
  const { state } = club.start()
  return club.finish({ state, token: token({ sub, email, name, nonce: state }) }, state)
}

let dataDir
let store
let auth
let server

before(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), "noggin-club-"))
  for (const [k, d] of Object.entries({ DATA: "boards", ROOM: "rooms", RESULT: "results", CLUE: "clues", USER: "users", UPLOAD: "uploads" })) {
    process.env[`NOGGIN_${k}_DIR`] = path.join(dataDir, d)
  }
  store = (await import("../server/store/files.js")).createFileStore()
  auth = await import("../server/auth.js")

  server = spawn(process.execPath, [path.join(ROOT, "server", "index.js")], {
    env: { ...process.env, NOGGIN_PORT: String(PORT), NODE_ENV: "development", PUBLIC_URL: "https://noggin.test", DATABASE_URL: "", CLUB_URL: "" },
    stdio: "ignore",
  })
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

test("finish refuses a wrong state, a foreign signature and a replayed token", async () => {
  const { state } = club.start()
  const good = token({ sub: "s", email: "a@b.c", nonce: state })
  await assert.rejects(club.finish({ state, token: good }, "other-state-value-123"), /state mismatch/)
  const forged = good.replace(/\.[^.]+$/, `.${sign(null, Buffer.from("x"), generateKeyPairSync("ed25519").privateKey).toString("base64url")}`)
  await assert.rejects(club.finish({ state, token: forged }, state), /bad signature/)
  await club.finish({ state, token: good }, state)
  await assert.rejects(club.finish({ state, token: good }, state), /already used/)
})

test("never links by email alone, finds by club_sub; creates only when signups are open", async () => {
  await store.createUser({ id: "u_host", email: "host@example.com", name: "Host", passwordHash: "x", createdAt: Date.now() })

  await assert.rejects(auth.findOrLinkClubUser(store, await player("sub-host", "Host@Example.com"), null, { canCreate: true }), /sign in to it first/)
  assert.equal(await store.findUserByClubSub("sub-host"), null)
  const host = await store.findUserById("u_host")
  assert.equal((await auth.findOrLinkClubUser(store, await player("sub-host", "host@example.com"), host, { canCreate: false })).id, "u_host")
  assert.equal((await auth.findOrLinkClubUser(store, await player("sub-host", "changed@example.com"), null, { canCreate: false })).id, "u_host")

  await assert.rejects(auth.findOrLinkClubUser(store, await player("sub-new", "new@example.com"), null, { canCreate: false }), /signups are closed/)
  const made = await auth.findOrLinkClubUser(store, await player("sub-new", "new@example.com", "Quizzy"), null, { canCreate: true })
  assert.equal(made.name, "Quizzy")
  assert.equal(made.passwordHash, null)
  assert.equal((await store.findUserByClubSub("sub-new")).id, made.id)
})

test("links the account signed in on this browser, never one tied to another Club account", async () => {
  await store.createUser({ id: "u_me", email: "me@example.com", name: "Me", passwordHash: "x", createdAt: Date.now() })
  const me = await store.findUserById("u_me")
  assert.equal((await auth.findOrLinkClubUser(store, await player("sub-me", "elsewhere@example.com"), me, { canCreate: false })).id, "u_me")
  const again = await store.findUserById("u_me")
  await assert.rejects(auth.findOrLinkClubUser(store, await player("sub-other", "x@example.com"), again, { canCreate: false }), /another Club account/)
})

test("relay: start sets the state cookie and sends the browser to Club", async () => {
  const res = await fetch(`${BASE}/auth/club/start`, { redirect: "manual" })
  assert.equal(res.status, 302)
  const to = new URL(res.headers.get("location"))
  assert.equal(to.origin + to.pathname, `${CLUB}/sso/authorize`)
  assert.equal(to.searchParams.get("client"), "noggin")
  assert.equal(to.searchParams.get("redirect_uri"), "https://noggin.test/auth/club/callback")
  const cookie = res.headers.get("set-cookie")
  assert.match(cookie, new RegExp(`^club_sso_state=${to.searchParams.get("state")};`))
  assert.match(cookie, /Path=\/auth\/club; HttpOnly; SameSite=Lax; Max-Age=600/)
})

test("relay: start keeps a same-site return path, never another origin", async () => {
  const res = await fetch(`${BASE}/auth/club/start?next=${encodeURIComponent("/play?code=ABCD")}`, { redirect: "manual" })
  assert.match(res.headers.get("set-cookie"), /club_sso_next=%2Fplay%3Fcode%3DABCD; Path=\/auth\/club;/)
  for (const bad of ["//evil.test", "/\\evil.test", "https://evil.test", "/a\r\nX: y", undefined]) assert.equal(auth.clubNext(bad), "/")
})

test("relay: a callback with a bad state goes home flagged, cookie cleared, no session", async () => {
  const res = await fetch(`${BASE}/auth/club/callback?state=aaaaaaaaaaaaaaaaaaaa&token=x.y.z&error=%3Cscript%3E`, {
    redirect: "manual",
    headers: { Cookie: "club_sso_state=bbbbbbbbbbbbbbbbbbbb" },
  })
  assert.equal(res.status, 302)
  assert.equal(res.headers.get("location"), "/?club=failed")
  const cookie = res.headers.get("set-cookie")
  assert.match(cookie, /^club_sso_state=; Path=\/auth\/club;.*Max-Age=0/)
  assert.doesNotMatch(cookie, /noggin_session/)
})
