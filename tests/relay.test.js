import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { WebSocket } from "ws"

/**
 * The relay, end to end: a host, a big screen and two phones in one room,
 * running a real round over real sockets.
 *
 * `game.test.js` proves the rules; this proves the wiring — join, redaction per
 * role, fan-out, reconnection, and the fact that an unknown room code is
 * refused instead of quietly opening an empty room of its own.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PORT = 4399
const URL = `ws://127.0.0.1:${PORT}`

let server
let dataDir
/** Session cookie for the account every privileged test runs as. */
let cookie = ""

before(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), "noggin-test-"))
  server = spawn(process.execPath, [path.join(ROOT, "server", "index.js")], {
    env: {
      ...process.env,
      NOGGIN_PORT: String(PORT),
      NOGGIN_DATA_DIR: path.join(dataDir, "boards"),
      NOGGIN_ROOM_DIR: path.join(dataDir, "rooms"),
      NOGGIN_USER_DIR: path.join(dataDir, "users"),
      NOGGIN_UPLOAD_DIR: path.join(dataDir, "uploads"),
      // Signups close after the first account on a real deployment. These tests
      // need several, to prove one host cannot reach another's games.
      NOGGIN_ALLOW_SIGNUP: "1",
      // A name claim the host ignores runs out in a second here, not two minutes.
      NOGGIN_REJOIN_MS: "1000",
      // The file backend is the one every machine has. A developer with a
      // DATABASE_URL in their shell must not have their real database used as
      // scratch space by the test suite.
      DATABASE_URL: "",
    },
    stdio: ["ignore", "ignore", "inherit"],
  })
  await waitForRelay()
  cookie = await signUp("host@example.com", "correct horse battery")
})

/** Create an account and return its session cookie. */
async function signUp(email, password) {
  const res = await fetch(`http://127.0.0.1:${PORT}/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, name: email.split("@")[0] }),
  })
  assert.equal(res.status, 200, `signup for ${email} failed`)
  return (res.headers.get("set-cookie") ?? "").split(";")[0]
}

/** fetch, as the signed-in host. */
const asHost = (path, init = {}, jar = cookie) =>
  fetch(`http://127.0.0.1:${PORT}${path}`, { ...init, headers: { ...(init.headers ?? {}), Cookie: jar } })

after(async () => {
  // Wait for it to actually go before removing its directory. The relay writes
  // rooms down on shutdown and sweeps saved games on a timer, so pulling the
  // floor out from under it races those writes — which surfaced as an
  // intermittent ENOTEMPTY that had nothing to do with the test that "failed".
  if (server && server.exitCode === null) {
    await new Promise((resolve) => {
      const done = () => resolve()
      server.once("exit", done)
      server.kill("SIGTERM")
      setTimeout(() => {
        server.kill("SIGKILL")
        resolve()
      }, 3000).unref?.()
    })
  }
  if (dataDir) rmSync(dataDir, { recursive: true, force: true })
})

async function waitForRelay() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/net`)
      if (res.ok) return
    } catch {
      /* not up yet */
    }
    await sleep(100)
  }
  throw new Error("relay never came up")
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** Long enough for a message to reach the relay and the reply to fan back out. */
const settle = (ms = 120) => sleep(ms)

function client(role, joinExtra = {}, jar) {
  const privileged = role === "host" || role === "controller"
  const auth = jar ?? (privileged ? cookie : null)
  const ws = new WebSocket(URL, auth ? { headers: { Cookie: auth } } : undefined)
  const c = { ws, state: null, effects: [], identity: null, errors: [], reacts: [] }
  c.ready = new Promise((resolve) => {
    ws.on("open", () => ws.send(JSON.stringify({ type: "join", role, ...joinExtra })))
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString())
      if (m.type === "state") {
        c.state = m.state
        c.effects.push(...(m.effects ?? []))
        resolve(c)
      } else if (m.type === "joined") c.identity = m
      else if (m.type === "react") c.reacts.push(m.emoji)
      else if (m.type === "error") {
        c.errors.push(m)
        resolve(c)
      }
    })
  })
  c.send = (type, payload = {}) => ws.send(JSON.stringify({ type, ...payload }))
  c.drain = () => c.effects.splice(0).map((e) => e.kind)
  return c
}

const BOARD = {
  id: "relay-test-board",
  title: "Relay Night",
  rounds: [
    {
      name: "Round 1",
      values: [200, 400],
      categories: [
        {
          title: "STONE",
          clues: [
            { value: 200, prompt: "Black, veined with gold", answer: "marble" },
            { value: 400, prompt: "Risk it all", answer: "double", nitro: true },
          ],
        },
        {
          title: "GOLD",
          clues: [
            { value: 200, prompt: "Au", answer: "gold" },
            { value: 400, prompt: "Karats in pure gold", answer: "24" },
          ],
        },
      ],
    },
  ],
}

test("/net hides LAN addresses from requests that came through Cloudflare", async () => {
  const json = await (await fetch(`http://127.0.0.1:${PORT}/net`, { headers: { "cf-connecting-ip": "203.0.113.5" } })).json()
  assert.deepEqual(json.ips, [])
})

test("a full round, over the wire", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  assert.match(code, /^[A-Z0-9]{4}$/)

  const screen = client("display", { code })
  const alice = client("player", { code, name: "Alice" })
  const bob = client("player", { code, name: "Bob" })
  await Promise.all([screen.ready, alice.ready, bob.ready])
  const A = alice.identity.playerId
  const B = bob.identity.playerId

  t.after(() => [host, screen, alice, bob].forEach((c) => c.ws.close()))

  await t.test("the board reaches every client, redacted per role", async () => {
    host.send("board:set", { board: BOARD })
    await settle()
    assert.equal(host.state.board.title, "Relay Night")
    assert.equal(screen.state.board.round.categories.length, 2)
    assert.equal(screen.state.board.round.categories[0].clues[0].prompt, undefined)
    assert.equal(screen.state.board.round.categories[0].clues[1].nitro, undefined, "no map of the nitro tiles")
    assert.equal(alice.state.board.round.categories[0].clues[0].answer, undefined)
  })

  await t.test("an unarmed press is punished; a lost race is not", async () => {
    host.send("game:start")
    await settle()
    host.send("clue:select", { catIndex: 1, clueIndex: 0 })
    await settle()
    assert.equal(screen.state.clue.prompt, "Au")
    assert.equal(screen.state.clue.answer, null, "the answer is not on the wire yet")
    assert.equal(host.state.clue.answer, "gold")

    bob.drain()
    bob.send("buzz")
    await settle()
    assert.ok(bob.drain().includes("buzz-early"))

    await sleep(600) // serve out Bob's penalty
    host.send("buzzer:arm")
    await settle()
    alice.send("buzz")
    await settle(80)
    bob.send("buzz")
    await settle()

    assert.equal(host.state.buzzer.winner, A, "Alice got there first")
    assert.equal(host.state.buzzer.order.length, 2, "the close finish is on record")
    assert.equal(host.state.buzzer.order[1].playerId, B)
  })

  await t.test("judging pays, deducts, and reopens", async () => {
    host.send("judge", { correct: false })
    await settle()
    assert.equal(host.state.players.find((p) => p.id === A).score, -200)
    assert.equal(host.state.buzzer.armed, true, "still live for everyone else")

    bob.send("buzz")
    await settle()
    assert.equal(host.state.buzzer.winner, B, "the stale race does not lock Bob out")

    host.send("judge", { correct: true })
    await settle()
    assert.equal(host.state.players.find((p) => p.id === B).score, 200)
    assert.equal(screen.state.clue.answer, "gold", "now the room may see it")

    host.send("clue:close")
    await settle()
    assert.equal(host.state.phase, "board")
    assert.equal(screen.state.board.round.categories[1].clues[0].status, "played")
  })

  await t.test("a nitro tile hides its clue until the wager is in", async () => {
    host.send("clue:select", { catIndex: 0, clueIndex: 1 })
    await settle()
    assert.equal(host.state.phase, "wager")
    assert.equal(screen.state.clue.prompt, "", "no peeking before the bet")

    host.send("wager:set", { playerId: B, amount: 150 })
    await settle()
    assert.equal(host.state.stake, 150)
    assert.equal(screen.state.clue.prompt, "Risk it all")

    host.send("judge", { correct: true })
    await settle()
    // 200 already, staking 150: 350 if it comes off.
    assert.equal(host.state.players.find((p) => p.id === B).score, 350)
    host.send("clue:close")
    await settle()
  })

  await t.test("a lifeline request reaches the host but changes nothing on its own", async () => {
    // Asking before buzzing is ignored: a lifeline is only for the floor.
    host.drain()
    alice.send("lifeline:request", { lifeline: "phone" })
    await settle()
    assert.ok(!host.drain().includes("lifeline-request"), "nobody has the floor yet")

    host.send("clue:select", { catIndex: 0, clueIndex: 0 })
    host.send("buzzer:arm")
    await settle()
    alice.send("buzz")
    await settle()
    host.drain()
    assert.ok(host.state.timer?.endsAt, "the answer clock is running")
    alice.send("lifeline:request", { lifeline: "phone" })
    await settle()
    assert.ok(host.drain().includes("lifeline-request"))
    assert.equal(host.state.lifeline, null, "asking is not taking")
    assert.equal(host.state.timer?.endsAt, null, "but asking does stop the clock")
    assert.equal(host.state.players.find((p) => p.id === A).lifelines.phone, 1)

    host.send("lifeline:grant", { playerId: A, lifeline: "phone" })
    await settle()
    assert.equal(screen.state.lifeline.playerId, A)
    assert.equal(host.state.players.find((p) => p.id === A).lifelines.phone, 0)

    host.send("lifeline:end")
    await settle()
    assert.equal(host.state.lifeline, null)
    host.send("clue:close")
    await settle()
  })

  await t.test("with timeoutAsk the clock running out asks the host instead of ruling", async () => {
    host.send("settings:set", { settings: { timeoutAsk: true, answerSeconds: 1 } })
    host.send("clue:select", { catIndex: 1, clueIndex: 1 })
    host.send("buzzer:arm")
    await settle()
    alice.send("buzz")
    await settle()
    const before = host.state.players.find((p) => p.id === A).score
    await settle(1300)
    assert.equal(host.state.timedOut, true)
    assert.equal(host.state.buzzer.winner, A, "still has the floor")
    assert.equal(host.state.players.find((p) => p.id === A).score, before, "nothing deducted yet")
    host.send("judge", { correct: false })
    await settle()
    assert.equal(host.state.timedOut, false)
    // Put the ledger back: later tests count on Alice's score.
    host.send("judge:undo")
    await settle()
    assert.equal(host.state.players.find((p) => p.id === A).score, before)
    host.send("clue:close")
    host.send("settings:set", { settings: { timeoutAsk: false, answerSeconds: 8 } })
    await settle()
  })

  await t.test("a reaction from the fixed set reaches the big screen, and nothing else does", async () => {
    alice.send("react", { index: 2 })
    alice.send("react", { index: 0 }) // inside the rate limit: dropped
    bob.send("react", { index: 99 }) // not in the set: dropped
    await settle()
    assert.deepEqual(screen.reacts, ["🔥"])
    assert.deepEqual(bob.reacts, [], "phones are not the screen while there is a TV")
  })

  /*
    The "Alice 2" bug. A first-time phone joins by name alone; a few seconds
    offline later it reconnects while the relay still holds the old socket open.
    By name alone that is a second Alice. useRoom now resends the seat token the
    relay handed back in `joined`, and this pins that the token keeps the seat.
  */
  await t.test("a reconnect carrying its seat token keeps the seat while the old socket lingers", async () => {
    const carol = client("player", { code, name: "Carol" })
    await carol.ready
    const C = carol.identity.playerId
    const back = client("player", { code, name: "Carol", token: carol.identity.token })
    await back.ready
    await settle()
    assert.equal(back.identity.playerId, C)
    assert.ok(!host.state.players.some((p) => p.name === "Carol 2"), "no second Carol")
    carol.ws.close()
    back.ws.close()
    await settle()
    host.send("player:kick", { playerId: C })
    await settle()
  })

  await t.test("a player who drops off wifi comes back to the same seat", async () => {
    alice.ws.close()
    await settle(200)

    const alice2 = client("player", { code, name: "Alice", token: alice.identity.token })
    await alice2.ready
    await settle()
    assert.equal(alice2.identity.playerId, A)
    assert.equal(alice2.state.players.find((p) => p.id === A).score, -200, "the score survived")
    alice2.ws.close()
  })

  await t.test("a phone cannot conjure a room out of a wrong code", async () => {
    const stray = client("player", { code: "ZZZZ", name: "Nobody" })
    await stray.ready
    assert.ok(stray.errors.some((e) => e.code === "no-room"))
    assert.equal(stray.state, null, "and gets no room state")
    stray.ws.close()
  })
})

test("a game can be put down and picked up again", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code

  const alice = client("player", { code, name: "Alice" })
  await alice.ready
  const A = alice.identity.playerId

  host.send("board:set", { board: { ...BOARD, id: "resume-board", title: "Saturday Quiz" } })
  await settle()
  host.send("game:start")
  await settle()
  host.send("clue:select", { catIndex: 0, clueIndex: 0 })
  await settle()
  host.send("buzzer:arm")
  await settle()
  alice.send("buzz")
  await settle()
  host.send("judge", { correct: true })
  await settle()
  host.send("clue:close")
  await settle()
  assert.equal(host.state.players.find((p) => p.id === A).score, 200)

  await t.test("saving reports back to the host", async () => {
    const saved = new Promise((res) => host.ws.once("message", function wait(raw) {
      const m = JSON.parse(raw.toString())
      if (m.type === "saved") res(m)
      else host.ws.once("message", wait)
    }))
    host.send("room:save")
    const ack = await saved
    assert.equal(ack.code, code)
    assert.ok(ack.savedAt > 0)
  })

  await t.test("it shows up in the saved list with its progress", async () => {
    const { rooms: saved } = await (await asHost("/rooms")).json()
    const mine = saved.find((r) => r.code === code)
    assert.ok(mine, "the room is listed")
    assert.equal(mine.title, "Saturday Quiz")
    assert.deepEqual(mine.players, [{ name: "Alice", score: 200 }])
    assert.equal(mine.progress.played, 1, "one tile is spent")
    assert.equal(mine.progress.total, 4)
  })

  await t.test("everyone leaves, and the room comes back with its scores", async () => {
    host.ws.close()
    alice.ws.close()
    await settle(300)

    // A brand-new host, joining by code, must land on the saved game rather
    // than a blank one.
    const host2 = client("host", { code })
    await host2.ready
    await settle()

    assert.equal(host2.state.code, code)
    assert.equal(host2.state.board.title, "Saturday Quiz")
    assert.equal(host2.state.phase, "board", "resumed at rest, not mid-clue")
    assert.equal(host2.state.board.round.categories[0].clues[0].status, "played", "the spent tile stayed spent")

    const alice2 = host2.state.players.find((p) => p.name === "Alice")
    assert.ok(alice2, "Alice kept her seat")
    assert.equal(alice2.score, 200, "and her score")
    assert.equal(alice2.connected, false, "but her phone has to rejoin")

    host2.ws.close()
  })

  await t.test("forgetting a room removes it from the list", async () => {
    const host3 = client("host", { code })
    await host3.ready
    host3.send("room:forget")
    await settle(250)
    const { rooms: saved } = await (await asHost("/rooms")).json()
    assert.ok(!saved.some((r) => r.code === code))
    host3.ws.close()
  })
})

test("a live room is never clobbered by its own older snapshot", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  t.after(() => host.ws.close())

  host.send("board:set", { board: { ...BOARD, id: "live-board", title: "Live" } })
  await settle()
  host.send("room:save")
  await settle(250)

  // Score moves *after* the save. A second client joining by code must see the
  // live room, not the stale one on disk.
  const alice = client("player", { code, name: "Alice" })
  await alice.ready
  await settle()
  host.send("score:adjust", { playerId: alice.identity.playerId, delta: 999 })
  await settle()

  const screen = client("display", { code })
  await screen.ready
  await settle()
  assert.equal(screen.state.players.find((p) => p.name === "Alice").score, 999, "the live room won")
  alice.ws.close()
  screen.ws.close()
})

test("boards persist over HTTP", async () => {
  const board = { ...BOARD, id: "persisted", title: "Saved Game" }
  const put = await asHost("/boards/persisted", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(board),
  })
  assert.equal(put.status, 200)

  const { board: back } = await (await asHost("/boards/persisted")).json()
  assert.equal(back.title, "Saved Game")
  assert.equal(back.rounds[0].categories[0].clues[0].answer, "marble")

  const { boards } = await (await asHost("/boards")).json()
  assert.ok(boards.some((b) => b.id === "persisted"))
})

test("a board id cannot escape the data directory", async () => {
  const res = await asHost(`/boards/${encodeURIComponent("../../escape")}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(BOARD),
  })
  // The id is stripped to something harmless, or refused outright — either way
  // nothing may be written outside the boards directory.
  const { boards } = await (await asHost("/boards")).json()
  assert.ok(!boards.some((b) => String(b.id).includes("..")), "no traversal in the listing")
  assert.ok(res.status === 200 || res.status === 400)
})

// ── Accounts and ownership ───────────────────────────────────────────────────

test("signup, login and logout round-trip", async () => {
  const jar = await signUp("second@example.com", "another good password")

  const me = await (await asHost("/auth/me", {}, jar)).json()
  assert.equal(me.user.email, "second@example.com")

  const bad = await fetch(`http://127.0.0.1:${PORT}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "second@example.com", password: "wrong" }),
  })
  assert.equal(bad.status, 401)

  const good = await fetch(`http://127.0.0.1:${PORT}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "second@example.com", password: "another good password" }),
  })
  assert.equal(good.status, 200)
  const freshJar = (good.headers.get("set-cookie") ?? "").split(";")[0]

  await asHost("/auth/logout", { method: "POST" }, freshJar)
  const after = await (await asHost("/auth/me", {}, freshJar)).json()
  assert.equal(after.user, null, "the session is gone once logged out")
})

test("a stranger cannot see, open or resume your games", async (t) => {
  const mine = client("host")
  await mine.ready
  const code = mine.identity.code
  mine.send("board:set", { board: { ...BOARD, id: "private-board", title: "My Quiz" } })
  await settle()
  mine.send("room:save")
  await settle(250)
  t.after(() => mine.ws.close())

  const strangerJar = await signUp("stranger@example.com", "not your business")

  await t.test("their room list does not contain it", async () => {
    const { rooms: theirs } = await (await asHost("/rooms", {}, strangerJar)).json()
    assert.ok(!theirs.some((r) => r.code === code), "someone else's saved game is not listed")
    const { rooms: ours } = await (await asHost("/rooms")).json()
    assert.ok(ours.some((r) => r.code === code), "but it is listed for its owner")
  })

  await t.test("they cannot read the saved room or the board", async () => {
    assert.equal((await asHost(`/rooms/${code}`, {}, strangerJar)).status, 403)
    assert.equal((await asHost("/boards/private-board", {}, strangerJar)).status, 403)
    assert.equal((await asHost("/boards/private-board")).status, 200, "the owner still can")
  })

  await t.test("they cannot delete it", async () => {
    assert.equal((await asHost(`/rooms/${code}`, { method: "DELETE" }, strangerJar)).status, 403)
    const { rooms } = await (await asHost("/rooms")).json()
    assert.ok(rooms.some((r) => r.code === code), "still there")
  })

  await t.test("they cannot take the host seat", async () => {
    const intruder = client("host", { code }, strangerJar)
    await intruder.ready
    assert.ok(intruder.errors.some((e) => e.code === "forbidden"), "told the game is not theirs")
    assert.equal(intruder.state, null, "and handed no state")
    intruder.ws.close()
  })
})

test("signed-out clients get nothing privileged", async () => {
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/rooms`)).status, 401)
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/boards`)).status, 401)

  const anon = client("host", {}, "")
  await anon.ready
  assert.ok(anon.errors.some((e) => e.code === "auth"), "hosting requires an account")
  assert.equal(anon.state, null)
  anon.ws.close()
})

test("a controller needs the host's key, and the host can revoke it", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  host.send("board:set", { board: BOARD })
  await settle()
  t.after(() => host.ws.close())

  await t.test("without a key it is refused", async () => {
    const nope = client("controller", { code }, "")
    await nope.ready
    assert.ok(nope.errors.some((e) => e.code === "auth"))
    assert.equal(nope.state, null)
    nope.ws.close()
  })

  const key = await new Promise((res) => {
    const onMsg = (raw) => {
      const m = JSON.parse(raw.toString())
      if (m.type === "controller-key") {
        host.ws.off("message", onMsg)
        res(m.key)
      }
    }
    host.ws.on("message", onMsg)
    host.send("controller:invite")
  })
  assert.ok(key && key.length > 6, "the host is handed a key to share")

  await t.test("with the key it gets the host's own view", async () => {
    const ctrl = client("controller", { code, key }, "")
    await ctrl.ready
    await settle()
    assert.equal(ctrl.state.code, code)
    assert.equal(ctrl.state.board.round.categories[0].clues[0].answer, "marble", "unredacted, like the host")

    // And it can actually drive the game.
    ctrl.send("game:start")
    await settle()
    assert.equal(host.state.phase, "board", "the host desk sees what the controller did")
    ctrl.ws.close()
  })

  await t.test("revoking closes the door behind it", async () => {
    host.send("controller:revoke")
    await settle(200)
    const stale = client("controller", { code, key }, "")
    await stale.ready
    assert.ok(stale.errors.some((e) => e.code === "auth"), "the old key is dead")
    stale.ws.close()
  })
})

// ── Multiple rooms, and deleting them ────────────────────────────────────────

test("one host can run several rooms at once", async (t) => {
  const a = client("host")
  await a.ready
  const b = client("host")
  await b.ready
  t.after(() => [a, b].forEach((c) => c.ws.close()))

  assert.notEqual(a.identity.code, b.identity.code, "each host socket opens its own room")

  a.send("board:set", { board: { ...BOARD, id: "room-a", title: "Practice" } })
  b.send("board:set", { board: { ...BOARD, id: "room-b", title: "The Real One" } })
  await settle()

  assert.equal(a.state.board.title, "Practice")
  assert.equal(b.state.board.title, "The Real One", "the two rooms do not bleed into each other")

  // Moving one game on must leave the other exactly where it was.
  a.send("game:start")
  await settle()
  assert.equal(a.state.phase, "board")
  assert.equal(b.state.phase, "lobby")

  const { live } = await (await asHost("/rooms")).json()
  const codes = live.map((l) => l.code)
  assert.ok(codes.includes(a.identity.code) && codes.includes(b.identity.code), "both are listed as live")
})

test("deleting a room ends it for everyone, not just on disk", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  host.send("board:set", { board: BOARD })
  await settle()
  host.send("room:save")
  await settle(250)

  const player = client("player", { code, name: "Alice" })
  const screen = client("display", { code })
  await Promise.all([player.ready, screen.ready])
  t.after(() => [host, player, screen].forEach((c) => c.ws.close()))

  await t.test("a stranger still cannot delete it", async () => {
    const strangerJar = await signUp(`nosy${Date.now()}@example.com`, "let me in please")
    assert.equal((await asHost(`/rooms/${code}`, { method: "DELETE" }, strangerJar)).status, 403)
    const { rooms: mine } = await (await asHost("/rooms")).json()
    assert.ok(mine.some((r) => r.code === code), "still there")
  })

  await t.test("the owner's delete disconnects the room and clears the record", async () => {
    const res = await asHost(`/rooms/${code}`, { method: "DELETE" })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).deleted, true)
    await settle(300)

    assert.ok(player.errors.some((e) => e.code === "closed"), "the player was told, not left hanging")
    assert.equal(player.ws.readyState, WebSocket.CLOSED, "and disconnected")
    assert.equal(screen.ws.readyState, WebSocket.CLOSED)

    const { rooms: mine, live } = await (await asHost("/rooms")).json()
    assert.ok(!mine.some((r) => r.code === code), "gone from the saved list")
    assert.ok(!live.some((l) => l.code === code), "and no longer live")
  })

  await t.test("its code no longer resolves to anything", async () => {
    const ghost = client("player", { code, name: "Late" })
    await ghost.ready
    assert.ok(ghost.errors.some((e) => e.code === "no-room"), "the room is really gone")
    ghost.ws.close()
  })
})

test("room:delete from the desk does the same thing", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  host.send("room:save")
  await settle(250)
  t.after(() => host.ws.close())

  const player = client("player", { code, name: "Bob" })
  await player.ready

  host.send("room:delete")
  await settle(350)

  const { rooms: mine, live } = await (await asHost("/rooms")).json()
  assert.ok(!mine.some((r) => r.code === code))
  assert.ok(!live.some((l) => l.code === code))
  assert.equal(player.ws.readyState, WebSocket.CLOSED, "the player was turned out")
})

test("a failing store errors the request instead of hanging it", async () => {
  // The data directory disappearing under a running relay used to leave every
  // request open until the browser gave up — indistinguishable from the server
  // being down. It must recover, and must never hang.
  rmSync(path.join(dataDir, "boards"), { recursive: true, force: true })

  const res = await Promise.race([
    asHost("/boards"),
    new Promise((_, rej) => setTimeout(() => rej(new Error("request hung")), 4000)),
  ])
  assert.ok(res.status === 200 || res.status >= 500, `answered with ${res.status}`)

  // And the relay is still usable afterwards.
  const me = await (await asHost("/auth/me")).json()
  assert.ok(me.user, "still serving")
})

// ── The final round, over the wire ───────────────────────────────────────────

const FINAL_BOARD = {
  ...BOARD,
  id: "final-board",
  title: "Final Night",
  final: { category: "STONE", prompt: "Black, veined with gold", answer: "marble", seconds: 30, enabled: true },
}

test("the final plays out over real sockets", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code

  const screen = client("display", { code })
  const alice = client("player", { code, name: "Alice" })
  const bob = client("player", { code, name: "Bob" })
  await Promise.all([screen.ready, alice.ready, bob.ready])
  const A = alice.identity.playerId
  const B = bob.identity.playerId
  t.after(() => [host, screen, alice, bob].forEach((c) => c.ws.close()))

  host.send("board:set", { board: FINAL_BOARD })
  await settle()
  host.send("game:start")
  await settle()
  host.send("score:set", { playerId: A, score: 1200 })
  host.send("score:set", { playerId: B, score: 800 })
  await settle()

  await t.test("bets are placed blind, and stay secret", async () => {
    host.send("final:open")
    await settle()
    assert.equal(screen.state.phase, "final")
    assert.equal(screen.state.final.category, "STONE")
    assert.equal(screen.state.final.prompt, "", "the room cannot see the clue while betting")

    alice.send("final:wager", { amount: 500 })
    bob.send("final:wager", { amount: 800 })
    await settle()

    const alicesView = alice.state.final.players
    assert.equal(alicesView.find((p) => p.id === A).wager, 500, "she sees her own bet")
    assert.equal(alicesView.find((p) => p.id === B).wager, null, "and not his")
    assert.equal(alicesView.find((p) => p.id === B).wagered, true, "only that he has bet")
    assert.equal(host.state.final.players.find((p) => p.id === B).wager, 800, "the host sees everything")
  })

  await t.test("the clue goes up and answers are written", async () => {
    host.send("final:start")
    await settle()
    assert.equal(screen.state.final.prompt, "Black, veined with gold")
    assert.equal(screen.state.final.answer, null, "the answer is still not on the wire")

    alice.send("final:answer", { text: "marble" })
    bob.send("final:answer", { text: "granite" })
    await settle()
    assert.equal(alice.state.final.players.find((p) => p.id === B).answer, null, "nor is his answer")
  })

  await t.test("the reveal turns them over poorest first, and pays the bets", async () => {
    host.send("final:reveal")
    await settle()
    assert.deepEqual(host.state.final.order, [B, A], "Bob is behind, so Bob goes first")
    // The reveal does not open on the answer: the room learns it once someone has it (game.test.js).
    assert.equal(screen.state.final.answer, null, "not before somebody has got it")
    assert.equal(screen.state.final.players.find((p) => p.id === A).answer, null, "Alice is still face down")

    host.send("final:judge", { correct: false })
    await settle()
    assert.equal(host.state.players.find((p) => p.id === B).score, 0, "800 staked and lost")
    assert.equal(screen.state.final.answer, null, "a wrong answer is not the reveal")
    assert.equal(screen.state.final.players.find((p) => p.id === A).answer, "marble", "Alice is up now")

    host.send("final:judge", { correct: true })
    await settle()
    assert.equal(host.state.players.find((p) => p.id === A).score, 1700)
    assert.equal(screen.state.final.answer, "marble", "now the room is owed it")
    assert.equal(screen.state.phase, "ended")
  })
})

test("the final is skipped entirely on a board that has none", async (t) => {
  const host = client("host")
  await host.ready
  t.after(() => host.ws.close())

  host.send("board:set", { board: BOARD })
  await settle()
  assert.equal(host.state.final, null, "no final, nothing offered")

  host.send("final:open")
  await settle()
  assert.notEqual(host.state.phase, "final", "and it cannot be forced open")
})

test("auto-arm opens the buzzer on its own, after the reading time", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  const alice = client("player", { code, name: "Alice" })
  await alice.ready
  t.after(() => [host, alice].forEach((c) => c.ws.close()))

  host.send("board:set", { board: BOARD })
  host.send("settings:set", { settings: { autoArm: true, readSeconds: 1 } })
  await settle()
  assert.equal(host.state.settings.autoArm, true, "the setting reaches the room")

  host.send("game:start")
  await settle()
  host.send("clue:select", { catIndex: 0, clueIndex: 0 })
  await settle()

  assert.equal(host.state.buzzer.armed, false, "still shut while the host reads")
  assert.equal(host.state.timer.kind, "arm")

  // The relay's own deadline should arm it without anyone pressing anything.
  await sleep(1400)
  assert.equal(host.state.buzzer.armed, true, "opened by itself")
  assert.equal(host.state.timer, null)

  alice.send("buzz")
  await settle()
  assert.equal(host.state.buzzer.winner, alice.identity.playerId, "and a press now counts")
})

test("a player who reloads gets their own seat back", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  t.after(() => host.ws.close())

  const alice = client("player", { code, name: "Alice" })
  await alice.ready
  const A = alice.identity.playerId
  host.send("score:adjust", { playerId: A, delta: 700 })
  await settle()

  await t.test("a dropped seat is kept, marked away", async () => {
    alice.ws.close()
    await settle(250)
    const seat = host.state.players.find((p) => p.id === A)
    assert.ok(seat, "not deleted")
    assert.equal(seat.connected, false)
    assert.equal(seat.score, 700)
    assert.ok(!("token" in seat) && !("tokenHash" in seat), "the token never leaves the relay")
  })

  await t.test("by token, the way a normal reload does", async () => {
    const again = client("player", { code, name: "Alice", token: alice.identity.token })
    await again.ready
    assert.equal(again.identity.playerId, A)
    assert.equal(again.identity.token, alice.identity.token, "same token handed back")
    assert.equal(again.state.players.length, 1, "no second Alice appeared")
    again.ws.close()
    await settle(250)
  })

  let newToken
  await t.test("by name on a new device only once the host allows it", async () => {
    // A cleared browser, a private tab, or a different phone entirely.
    const fresh = client("player", { code, name: "alice" })
    await fresh.ready
    await settle()
    assert.equal(fresh.errors.at(-1)?.code, "rejoin-wait", "asked, not seated")
    assert.equal(fresh.identity, null, "no seat yet")
    assert.equal(fresh.state, null, "and nothing from the room")
    assert.equal(host.state.players.find((p) => p.id === A).asking, true, "the desk sees the request")

    host.send("rejoin:allow", { playerId: A })
    await settle(250)
    assert.equal(fresh.identity.playerId, A, "same seat")
    assert.notEqual(fresh.identity.token, alice.identity.token, "with a fresh token")
    newToken = fresh.identity.token
    const mine = fresh.state.players.find((p) => p.id === A)
    assert.equal(mine.score, 700, "with her score intact")
    assert.deepEqual(mine.lifelines, host.state.players.find((p) => p.id === A).lifelines)
    assert.equal(fresh.state.players.length, 1, "still one Alice")
    assert.equal(host.state.players.find((p) => p.id === A).asking, false)

    // The old phone's token is dead: it is a stranger now.
    fresh.ws.close()
    await settle(250)
    const old = client("player", { code, name: "Mallory", token: alice.identity.token })
    await old.ready
    await settle()
    assert.notEqual(old.identity?.playerId, A, "the revoked token does not resume")
    old.ws.close()
    await settle(250)
  })

  await t.test("the host can say no", async () => {
    const asker = client("player", { code, name: "Alice" })
    await asker.ready
    await settle()
    host.send("rejoin:deny", { playerId: A })
    await settle()
    assert.equal(asker.errors.at(-1)?.code, "rejoin-denied")
    assert.equal(asker.identity, null)
    assert.equal(asker.state, null)
    assert.equal(host.state.players.find((p) => p.id === A).asking, false)
    // A late Allow after a Deny hands over nothing.
    host.send("rejoin:allow", { playerId: A })
    await settle()
    assert.equal(asker.identity, null)
    asker.ws.close()
  })

  await t.test("one request per seat, and it runs out", async () => {
    const asker = client("player", { code, name: "Alice" })
    await asker.ready
    const second = client("player", { code, name: "Alice" })
    await second.ready
    await settle()
    assert.equal(second.errors.at(-1)?.code, "rejoin-denied", "a second asker is turned away")
    // NOGGIN_REJOIN_MS is short here; two minutes in real life.
    await sleep(1200)
    assert.equal(asker.errors.at(-1)?.code, "rejoin-denied", "nobody answered, so no")
    assert.equal(asker.identity, null)
    assert.equal(host.state.players.find((p) => p.id === A).asking, false)
    for (const c of [asker, second]) c.ws.close()
  })

  await t.test("the owner reconnecting cancels a request", async () => {
    const asker = client("player", { code, name: "Alice" })
    await asker.ready
    await settle()
    // The seat's owner now is the phone that was allowed in above.
    const owner = client("player", { code, name: "Alice", token: newToken })
    await owner.ready
    await settle()
    assert.equal(owner.identity.playerId, A)
    assert.equal(asker.errors.at(-1)?.code, "rejoin-denied")
    host.send("rejoin:allow", { playerId: A })
    await settle()
    assert.equal(asker.identity, null, "an Allow after that changes nothing")
    for (const c of [asker, owner]) c.ws.close()
    await settle(250)
  })

  await t.test("a dropped seat cannot be claimed by name with no host to ask", async () => {
    host.ws.close()
    await settle(250)
    const asker = client("player", { code, name: "Alice" })
    await asker.ready
    await settle()
    assert.equal(asker.errors.at(-1)?.code, "rejoin-denied")
    assert.equal(asker.identity, null)
    asker.ws.close()
  })
})

test("a second person of the same name gets their own seat, not someone else's", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code

  const alice = client("player", { code, name: "Alice" })
  await alice.ready
  host.send("score:adjust", { playerId: alice.identity.playerId, delta: 500 })
  await settle()

  // Alice is still connected, so this is a different person with the same name.
  const other = client("player", { code, name: "Alice" })
  await other.ready
  await settle()
  t.after(() => [host, alice, other].forEach((c) => c.ws.close()))

  assert.notEqual(other.identity.playerId, alice.identity.playerId, "not handed the live seat")
  assert.equal(host.state.players.length, 2)
  const names = host.state.players.map((p) => p.name).sort()
  assert.deepEqual(names, ["Alice", "Alice 2"], "told apart rather than merged")
  assert.equal(host.state.players.find((p) => p.name === "Alice 2").score, 0, "and starts from zero")
})

test("a seat cannot be taken with the player id everyone can see", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  const alice = client("player", { code, name: "Alice" })
  await alice.ready
  const A = alice.identity.playerId
  host.send("score:adjust", { playerId: A, delta: 300 })
  await settle()

  const thief = client("player", { code, name: "Mallory", playerId: A, token: "guess" })
  await thief.ready
  await settle()
  t.after(() => [host, alice, thief].forEach((c) => c.ws.close()))

  assert.notEqual(thief.identity.playerId, A)
  assert.notEqual(thief.identity.token, alice.identity.token)
  assert.equal(host.state.players.find((p) => p.id === A).name, "Alice", "Alice keeps her seat")
  assert.equal(host.state.players.find((p) => p.id === A).score, 300)
})

test("the same Club account reclaims its seat from another device", async (t) => {
  const jar = await signUp("clubber@example.com", "correct horse battery")
  // Link the account the way Club sign-in would, straight in the file store.
  const dir = path.join(dataDir, "users")
  const file = readdirSync(dir).map((f) => path.join(dir, f)).find((f) => JSON.parse(readFileSync(f, "utf8")).email === "clubber@example.com")
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), clubSub: "club-42" }))

  const host = client("host")
  await host.ready
  const code = host.identity.code
  const phone = client("player", { code, name: "Dana" }, jar)
  await phone.ready
  const D = phone.identity.playerId
  host.send("score:adjust", { playerId: D, delta: 400 })
  await settle()

  // Still connected: the account cannot pull the seat out from under itself.
  const early = client("player", { code, name: "Laptop" }, jar)
  await early.ready
  await settle()
  assert.notEqual(early.identity.playerId, D)
  early.ws.close()
  phone.ws.close()
  await settle(250)

  // A page-writable cookie naming the Club account proves nothing, nor does a made-up session.
  const forged = client("player", { code, name: "Dana" }, `noggin_session=forged; club=${Buffer.from(JSON.stringify({ sub: "club-42", name: "Dana" })).toString("base64")}`)
  await forged.ready
  await settle()
  assert.equal(forged.identity, null, "no seat from a forged cookie")
  assert.equal(forged.state, null)
  assert.equal(forged.errors.at(-1)?.code, "rejoin-wait", "only the host can hand it over")
  forged.ws.close()
  await settle()

  const laptop = client("player", { code, name: "Dana on laptop" }, jar)
  await laptop.ready
  await settle()
  t.after(() => [host, laptop].forEach((c) => c.ws.close()))
  assert.equal(laptop.identity.playerId, D, "same seat, found by the Club account")
  assert.equal(host.state.players.find((p) => p.id === D).score, 400)
})

test("presses long after the race is decided are not filed as contenders", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  const alice = client("player", { code, name: "Alice" })
  const bob = client("player", { code, name: "Bob" })
  await Promise.all([alice.ready, bob.ready])
  t.after(() => [host, alice, bob].forEach((c) => c.ws.close()))

  host.send("board:set", { board: BOARD })
  await settle()
  host.send("game:start")
  await settle()
  host.send("clue:select", { catIndex: 0, clueIndex: 0 })
  await settle()
  host.send("buzzer:arm")
  await settle()

  alice.send("buzz")
  await settle()
  assert.equal(host.state.buzzer.order.length, 1)

  // Bob idly presses while the host deliberates. That is not a photo finish.
  await sleep(1800)
  bob.send("buzz")
  await settle()

  assert.equal(host.state.buzzer.order.length, 1, "the stale press is not a race entry")
  assert.ok(
    host.state.buzzer.order.every((e) => e.behind < 1500),
    "and nothing absurd is reported as a margin",
  )
})

test("a team night, over the wire", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  host.send("board:set", { board: BOARD })
  host.send("settings:set", { settings: { teams: true, answerSeconds: 0 } })
  await settle()

  const screen = client("display", { code })
  const alice = client("player", { code, name: "Alice" })
  const bob = client("player", { code, name: "Bob" })
  const cass = client("player", { code, name: "Cass" })
  await Promise.all([screen.ready, alice.ready, bob.ready, cass.ready])
  await settle()

  await t.test("phones are seated on a side as they arrive", () => {
    const teams = host.state.teams
    assert.equal(teams.length, 2, "two sides to start")
    const seated = teams.flatMap((tm) => tm.members)
    assert.equal(seated.length, 3, "everybody is on one")
    assert.equal(host.state.players.filter((p) => !p.teamId).length, 0)
  })

  await t.test("the big screen is shown sides rather than seats", () => {
    assert.ok(Array.isArray(screen.state.teams))
    assert.ok(screen.state.teams.every((tm) => Array.isArray(tm.memberNames)))
  })

  // Put everyone somewhere known: Alice and Bob together, Cass alone.
  const [t1, t2] = host.state.teams.map((tm) => tm.id)
  const idOf = (name) => host.state.players.find((p) => p.name === name).id
  host.send("team:assign", { playerId: idOf("Alice"), teamId: t1 })
  host.send("team:assign", { playerId: idOf("Bob"), teamId: t1 })
  host.send("team:assign", { playerId: idOf("Cass"), teamId: t2 })
  host.send("team:rename", { teamId: t1, name: "The Quizlings" })
  await settle()

  await t.test("the host can move people and name the sides", () => {
    const one = host.state.teams.find((tm) => tm.id === t1)
    assert.equal(one.name, "The Quizlings")
    assert.deepEqual([...one.memberNames].sort(), ["Alice", "Bob"])
  })

  await t.test("a point won by one phone is the team's", async () => {
    host.send("game:start")
    await settle()
    host.send("clue:select", { catIndex: 1, clueIndex: 0 }) // GOLD 200
    host.send("buzzer:arm")
    await settle()
    alice.send("buzz")
    await settle()
    host.send("judge", { correct: true })
    await settle()

    const one = host.state.teams.find((tm) => tm.id === t1)
    assert.equal(one.score, 200)
    // Bob did nothing, and is on 200 — which is the whole point of a team.
    assert.equal(host.state.players.find((p) => p.name === "Bob").score, 200)
    assert.equal(host.state.players.find((p) => p.name === "Cass").score, 0)
  })

  await t.test("a teammate cannot buy the team a second guess", async () => {
    host.send("clue:close")
    await settle()
    host.send("clue:select", { catIndex: 1, clueIndex: 1 }) // GOLD 400
    host.send("buzzer:arm")
    await settle()
    alice.send("buzz")
    await settle()
    host.send("judge", { correct: false })
    await settle()

    bob.drain()
    bob.send("buzz")
    await settle()
    assert.ok(!bob.drain().includes("buzz-in"), "Bob is out with Alice")
    assert.equal(host.state.buzzer.winner, null)
  })

  for (const c of [host, screen, alice, bob, cass]) c.ws.close()
})

test("the room can be held and let go again", async () => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  host.send("board:set", { board: BOARD })
  await settle()
  const alice = client("player", { code, name: "Alice" })
  await alice.ready

  host.send("game:start")
  await settle()
  host.send("clue:select", { catIndex: 0, clueIndex: 0 })
  host.send("buzzer:arm")
  await settle()

  host.send("game:pause")
  await settle()
  assert.equal(host.state.paused, true)
  assert.equal(alice.state.paused, true, "the phones are told too")
  assert.equal(alice.state.buzzer.armed, false)

  alice.drain()
  alice.send("buzz")
  await settle()
  assert.ok(!alice.drain().includes("buzz-in"), "a held room takes no presses")

  host.send("game:resume")
  await settle()
  assert.equal(host.state.paused, false)

  host.ws.close()
  alice.ws.close()
})

test("the soundboard reaches the big screen without changing the game", async () => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  const screen = client("display", { code })
  await screen.ready
  await settle()

  const before = JSON.stringify(screen.state.players)
  screen.drain()
  host.send("sfx:play", { cue: "applause" })
  await settle()

  const fired = screen.effects.find((e) => e.kind === "sfx")
  assert.equal(fired?.cue, "applause")
  assert.equal(JSON.stringify(screen.state.players), before, "a cue is a noise, not a move")

  screen.drain()
  host.send("media:control", { action: "pause" })
  host.send("media:control", { action: "rm -rf" })
  await settle()
  assert.deepEqual(screen.effects.filter((e) => e.kind === "media").map((e) => e.action), ["pause"])

  screen.drain()
  host.send("music:set", { on: true })
  await settle()
  assert.equal(screen.state.music, true, "the bed is state, so a reload comes back to it")

  host.ws.close()
  screen.ws.close()
})

test("an ignored press does not re-broadcast the room", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  host.send("board:set", { board: BOARD })
  await settle()
  const alice = client("player", { code, name: "Alice" })
  const screen = client("display", { code })
  await Promise.all([alice.ready, screen.ready])
  await settle()

  await t.test("a repeat sound-check press is silent", async () => {
    host.send("buzzer:check")
    await settle()

    alice.send("buzz")
    await settle()
    assert.ok(screen.state.check.hits[alice.identity.playerId], "the first one lands")

    let seen = 0
    screen.ws.on("message", (raw) => {
      if (JSON.parse(raw.toString()).type === "state") seen++
    })
    for (let i = 0; i < 8; i++) alice.send("buzz")
    await settle(300)
    assert.equal(seen, 0, "eight more presses tell the room nothing, so it is not told")

    host.send("buzzer:check-stop")
    await settle()
  })

  await t.test("but a real buzz still reaches everyone", async () => {
    host.send("game:start")
    await settle()
    host.send("clue:select", { catIndex: 0, clueIndex: 0 })
    host.send("buzzer:arm")
    await settle()

    screen.drain()
    alice.send("buzz")
    await settle()
    assert.ok(screen.drain().includes("buzz-in"))
    assert.equal(screen.state.buzzer.winner, alice.identity.playerId)
  })

  for (const c of [host, alice, screen]) c.ws.close()
})

test("operators can see each other, and who moved last", async (t) => {
  const host = client("host", { surface: "desk" })
  await host.ready
  const code = host.identity.code
  host.send("board:set", { board: BOARD })
  await settle()

  await t.test("alone, there is nobody to report", () => {
    assert.equal(host.state.operators.length, 1)
    assert.equal(host.state.operators[0].surface, "desk")
  })

  // A second pair of hands, on a key rather than an account.
  host.send("controller:invite")
  await settle()
  const key = await new Promise((resolve) => {
    host.ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString())
      if (m.type === "controller-key") resolve(m.key)
    })
    host.send("controller:invite")
  })

  const cards = client("controller", { code, key, surface: "cards" }, "")
  await cards.ready
  await settle()

  await t.test("both screens see both operators", () => {
    for (const c of [host, cards]) {
      const surfaces = c.state.operators.map((o) => o.surface).sort()
      assert.deepEqual(surfaces, ["cards", "desk"], "each knows the other is there")
    }
    assert.equal(cards.state.operators.find((o) => o.surface === "cards").name, "Guest", "a key-holder has no account name")
  })

  await t.test("a move is attributed to whoever made it", async () => {
    host.send("game:start")
    await settle()
    host.send("clue:select", { catIndex: 0, clueIndex: 0 })
    await settle()
    cards.send("buzzer:arm")
    await settle()

    assert.equal(host.state.lastAction.what, "armed the buzzer")
    assert.equal(host.state.lastAction.surface, "cards", "the desk can see it was the cue cards, not itself")
    assert.equal(host.state.lastAction.by, cards.state.operators.find((o) => o.surface === "cards").id)
  })

  await t.test("players are told none of it", async () => {
    const phone = client("player", { code, name: "Ann" })
    await phone.ready
    await settle()
    assert.equal(phone.state.operators, undefined, "who is driving is not a player's business")
    assert.equal(phone.state.lastAction, undefined)
    phone.ws.close()
  })

  await t.test("leaving empties the seat", async () => {
    cards.ws.close()
    await settle(300)
    assert.deepEqual(host.state.operators.map((o) => o.surface), ["desk"])
  })

  host.ws.close()
})

test("a forgotten password can be recovered without an email server", async (t) => {
  const email = "forgetful@example.com"
  const signup = await fetch(`http://127.0.0.1:${PORT}/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "the first password", name: "Forgetful" }),
  })
  const created = await signup.json()
  assert.equal(signup.status, 200)

  await t.test("signup hands over a recovery code, once", () => {
    assert.match(created.recoveryCode, /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){4}$/, "grouped, and no I O 0 1 to misread")
  })

  const forgot = (body) =>
    fetch(`http://127.0.0.1:${PORT}/auth/forgot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })

  await t.test("a wrong code says the same thing as a wrong email", async () => {
    const bad = await forgot({ email, code: "XXXX-XXXX-XXXX-XXXX-XXXX", password: "a new password" })
    const unknown = await forgot({ email: "nobody@example.com", code: created.recoveryCode, password: "a new password" })
    assert.equal(bad.status, 401)
    assert.equal(unknown.status, 401)
    assert.equal((await bad.json()).error, (await unknown.json()).error, "or this becomes a way to find out who has an account")
  })

  await t.test("a short password is refused before the code is even checked", async () => {
    const res = await forgot({ email, code: created.recoveryCode, password: "short" })
    assert.equal(res.status, 400)
  })

  let second
  await t.test("the right code sets the password and issues a fresh one", async () => {
    // Typed back the way a person would: lowercase, spaces instead of dashes.
    const typed = created.recoveryCode.toLowerCase().replace(/-/g, " ")
    const res = await forgot({ email, code: typed, password: "the second password" })
    assert.equal(res.status, 200)
    second = (await res.json()).recoveryCode
    assert.notEqual(second, created.recoveryCode, "a used code is spent")
    assert.ok(res.headers.get("set-cookie"), "and you are signed in on the spot")
  })

  await t.test("the old code no longer works", async () => {
    assert.equal((await forgot({ email, code: created.recoveryCode, password: "a third password" })).status, 401)
  })

  await t.test("the new password is the one that signs in", async () => {
    const login = (password) =>
      fetch(`http://127.0.0.1:${PORT}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      })
    assert.equal((await login("the first password")).status, 401)
    assert.equal((await login("the second password")).status, 200)
    assert.ok(second)
  })
})

test("a reset turns out the sessions that were already open", async () => {
  const email = "compromised@example.com"
  const signup = await fetch(`http://127.0.0.1:${PORT}/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "original password", name: "Comp" }),
  })
  const { recoveryCode } = await signup.json()
  const jar = (signup.headers.get("set-cookie") ?? "").split(";")[0]

  const me = () => fetch(`http://127.0.0.1:${PORT}/auth/me`, { headers: { Cookie: jar } }).then((r) => r.json())
  assert.equal((await me()).user.email, email, "signed in to begin with")

  await fetch(`http://127.0.0.1:${PORT}/auth/forgot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, code: recoveryCode, password: "replacement password" }),
  })

  assert.equal((await me()).user, null, "a reset that leaves the old session alive has reset nothing")
})

test("only the admin can mint a reset link, and it works", async () => {
  const email = "locked-out@example.com"
  await signUp(email, "lost password")
  const mint = (jar) =>
    asHost("/auth/reset-link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) }, jar)

  assert.equal((await mint(cookie)).status, 403, "a plain host cannot")
  assert.equal((await mint("")).status, 403, "nor can nobody")

  const res = await mint(await signUp("mayur@futile.studio", "admin password"))
  assert.equal(res.status, 200)
  const { code } = await res.json()

  const reset = await fetch(`http://127.0.0.1:${PORT}/auth/forgot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, code, password: "found password" }),
  })
  assert.equal(reset.status, 200)
})

test("a tie after the final is played off, over the wire", async (t) => {
  const host = client("host", { surface: "desk" })
  await host.ready
  const code = host.identity.code
  host.send("board:set", { board: { ...BOARD, tiebreak: { prompt: "Name it", answer: "That" } } })
  await settle()

  const screen = client("display", { code })
  const ann = client("player", { code, name: "Ann" })
  const ben = client("player", { code, name: "Ben" })
  const cal = client("player", { code, name: "Cal" })
  await Promise.all([screen.ready, ann.ready, ben.ready, cal.ready])
  await settle()

  const id = (c) => c.identity.playerId
  host.send("score:set", { playerId: id(ann), score: 500 })
  host.send("score:set", { playerId: id(ben), score: 500 })
  host.send("score:set", { playerId: id(cal), score: 100 })
  host.send("game:start")
  await settle()
  // Clear the board so the game is genuinely over.
  for (const [ci, qi] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
    host.send("clue:select", { catIndex: ci, clueIndex: qi })
    host.send("clue:reveal")
    host.send("clue:close")
    await settle(60)
  }
  await settle()

  await t.test("the room is told it is level, and by whom", () => {
    assert.equal(host.state.phase, "ended")
    assert.deepEqual([...(screen.state.tied ?? [])].sort(), [id(ann), id(ben)].sort())
  })

  host.send("tiebreak:open")
  await settle()

  await t.test("only the tied sides can press", async () => {
    assert.equal(screen.state.phase, "tiebreak")
    host.send("buzzer:arm")
    await settle()

    cal.drain()
    cal.send("buzz")
    await settle()
    assert.ok(!cal.drain().includes("buzz-in"), "third place is watching, not playing")

    ann.send("buzz")
    await settle()
    assert.equal(host.state.buzzer.winner, id(ann))
  })

  await t.test("a miss puts that side out and leaves it to the other", async () => {
    host.send("tiebreak:judge", { correct: false })
    await settle()
    assert.deepEqual(host.state.tiebreak.spent, [id(ann)])
    assert.equal(host.state.phase, "tiebreak", "nobody has won it yet")

    host.send("buzzer:arm")
    await settle()
    ann.drain()
    ann.send("buzz")
    await settle()
    assert.ok(!ann.drain().includes("buzz-in"), "and does not get another go")
  })

  await t.test("the winner is crowned without the scores moving", async () => {
    ben.send("buzz")
    await settle()
    host.send("tiebreak:judge", { correct: true })
    await settle()

    assert.equal(screen.state.winner, id(ben))
    assert.equal(screen.state.phase, "ended")
    const scores = Object.fromEntries(screen.state.players.map((p) => [p.name, p.score]))
    assert.deepEqual(scores, { Ann: 500, Ben: 500, Cal: 100 }, "they tied, and they still have")
    assert.equal(screen.state.tied, null, "settled, so not offered again")
  })

  for (const c of [host, screen, ann, ben, cal]) c.ws.close()
})

test("a mistyped link gets the 404 page, and a 404 status with it", async (t) => {
  // Only meaningful against a build. A clean checkout has no dist/, and the
  // relay then serves no static files at all by design.
  if (!existsSync(path.join(ROOT, "dist", "404.html"))) {
    t.skip("no dist/ — run `npm run build` first")
    return
  }

  const page = await fetch(`http://127.0.0.1:${PORT}/no-such-thing`, { headers: { Accept: "text/html" } })
  assert.equal(page.status, 404, "the status must stay 404 — a crawler is not to be told the URL was fine")
  assert.match(page.headers.get("content-type") ?? "", /text\/html/)
  const body = await page.text()
  assert.match(body, /404/)
  assert.match(body, /Join a game/, "a way out, not just an apology")

  // Anything that is not a navigation still gets the terse reply. Handing a
  // stylesheet or an API call a lump of HTML is how a page ends up looking
  // broken instead of a request simply having failed.
  const asset = await fetch(`http://127.0.0.1:${PORT}/nope.css`)
  assert.equal(asset.status, 404)
  assert.equal(await asset.text(), "not found")

  // And a real page is still a real page.
  const real = await fetch(`http://127.0.0.1:${PORT}/play`, { headers: { Accept: "text/html" } })
  assert.equal(real.status, 200)
})

test("streamer mode keeps the code off the screens a camera can see", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.state.code
  const screen = client("display", { code })
  const phone = client("player", { code, name: "Ann" })
  await Promise.all([screen.ready, phone.ready])

  assert.equal(screen.state.code, code, "off by default")
  assert.equal(screen.state.codeHidden, false)

  host.send("settings:set", { settings: { streamer: true } })
  await settle()

  await t.test("the big screen is not sent the code at all", () => {
    // Withheld rather than hidden: an overlay is inspectable in a browser
    // source and readable by a screenshot tool, and the next component to
    // render state.code would leak it again.
    assert.equal(screen.state.code, null)
    assert.equal(screen.state.codeHidden, true)
    assert.ok(!JSON.stringify(screen.state).includes(code), "the code is somewhere else in the projection")
  })

  await t.test("nor is a player's phone, which can also be on camera", () => {
    assert.equal(phone.state.code, null)
    assert.equal(phone.state.codeHidden, true)
  })

  await t.test("but the people driving still have it", () => {
    assert.equal(host.state.code, code)
    assert.equal(host.state.codeHidden, false)
  })

  await t.test("and a phone that already joined keeps working", () => {
    // Identity comes from the `joined` message, not the projection, so hiding
    // the code must not cost a player their seat on reconnect.
    assert.equal(phone.identity.code, code)
  })

  await t.test("turning it off puts the code back", async () => {
    host.send("settings:set", { settings: { streamer: false } })
    await settle()
    assert.equal(screen.state.code, code)
    assert.equal(screen.state.codeHidden, false)
  })

  for (const c of [host, screen, phone]) c.ws.close()
})

test("the running order holds over the wire, end to end", async (t) => {
  const host = client("host")
  await host.ready
  t.after(() => host.ws.close())

  // Two rounds, a final and a survey — the full sequence.
  const board = JSON.parse(JSON.stringify(BOARD))
  // BOARD has one round; the order only means something with two.
  board.rounds.push({ ...JSON.parse(JSON.stringify(BOARD.rounds[0])), name: "Round 2" })
  board.final = { category: "STONE", prompt: "Black, veined with gold", answer: "marble", seconds: 5, enabled: true, media: null, answerMedia: null }
  board.survey = {
    enabled: true,
    collecting: false,
    questions: [{ id: "q1", category: "SURVEY", prompt: "Name a rock", answers: [{ text: "Granite", points: 100 }] }],
  }
  host.send("board:set", { board })
  await settle()

  const ann = client("player", { code: host.state.code, name: "Ann" })
  const ben = client("player", { code: host.state.code, name: "Ben" })
  await Promise.all([ann.ready, ben.ready])
  host.send("game:start")
  await settle()

  const clearBoard = async () => {
    const round = host.state.board.round
    for (let ci = 0; ci < round.categories.length; ci++) {
      for (let qi = 0; qi < round.categories[ci].clues.length; qi++) {
        host.send("clue:select", { catIndex: ci, clueIndex: qi })
        host.send("clue:close")
      }
    }
    await settle(200)
  }

  await t.test("the final cannot be opened while a round is unplayed", async () => {
    assert.equal(host.state.next, "final")
    host.send("final:open")
    await settle()
    assert.notEqual(host.state.phase, "final", "round two is still on the board")
  })

  await t.test("and 'next round' is not a way past it", async () => {
    await clearBoard()
    assert.equal(host.state.phase, "intermission")
    host.send("round:next")
    await settle()
    assert.equal(host.state.roundIndex, 1, "that was a real next round")

    await clearBoard()
    assert.equal(host.state.phase, "intermission", "board done, game not")
    host.send("round:next")
    await settle()
    assert.equal(host.state.phase, "intermission", "refused — the final is owed")
    assert.equal(host.state.next, "final")
  })

  await t.test("everyone plays it, including whoever is on nothing", async () => {
    host.send("final:open")
    await settle()
    assert.equal(host.state.phase, "final")
    const names = host.state.final.players.map((p) => p.name).sort()
    assert.deepEqual(names, ["Ann", "Ben"], "nobody is filtered out for being broke")

    // Both are on zero, and the floor lets them bet anyway.
    // Equal bets, so that losing both leaves them level and the tie-break has
    // something to break.
    ann.send("final:wager", { amount: 99999 })
    ben.send("final:wager", { amount: 1000 })
    await settle()
    const mine = ann.state.final.players.find((p) => p.name === "Ann")
    assert.equal(mine.wager, 1000, "capped at the thousand floor, not at a zero score")
  })

  await t.test("the survey follows the final, and the tie-break follows the survey", async () => {
    host.send("final:start")
    await settle()
    host.send("final:lock")
    host.send("final:reveal")
    await settle()
    host.send("final:judge", { correct: false })
    host.send("final:judge", { correct: false })
    await settle()

    assert.equal(host.state.phase, "ended")
    assert.equal(host.state.next, "survey", "the survey is owed")
    assert.equal(host.state.tied, null, "so no play-off yet, whatever the scores say")
    assert.equal(host.state.survey.offered, true)

    host.send("survey:open")
    await settle()
    assert.equal(host.state.phase, "survey")
    host.send("survey:close")
    await settle()

    assert.equal(host.state.next, null, "nothing left to play")
    assert.deepEqual(host.state.tied?.length, 2, "level on survey points — nil each")
  })

  await t.test("and the play-off after it decides the night", async () => {
    host.send("tiebreak:open")
    await settle()
    assert.equal(host.state.phase, "tiebreak")
    host.send("tiebreak:award", { unitId: host.state.tiebreak.contenders[0] })
    await settle()
    assert.equal(host.state.phase, "ended")
    assert.ok(host.state.winner, "one winner, as the running order promised")
  })

  for (const c of [ann, ben]) c.ws.close()
})

test("the cut is played off before the survey, over the wire", async (t) => {
  const host = client("host")
  await host.ready
  t.after(() => host.ws.close())

  const board = JSON.parse(JSON.stringify(BOARD))
  board.survey = {
    enabled: true,
    collecting: false,
    questions: [{ id: "q1", category: "SURVEY", prompt: "Name a rock", answers: [{ text: "Granite", points: 100 }] }],
  }
  host.send("board:set", { board })
  await settle()

  const ann = client("player", { code: host.state.code, name: "Ann" })
  const ben = client("player", { code: host.state.code, name: "Ben" })
  const cal = client("player", { code: host.state.code, name: "Cal" })
  await Promise.all([ann.ready, ben.ready, cal.ready])
  host.send("game:start")
  await settle()

  const id = (c) => c.identity.playerId
  // Ann clear on top; Ben and Cal level for the one remaining seat.
  host.send("score:adjust", { playerId: id(ann), delta: 500 })
  host.send("score:adjust", { playerId: id(ben), delta: 200 })
  host.send("score:adjust", { playerId: id(cal), delta: 200 })
  await settle()

  // Finish the board so the game is over and the cut is live.
  const round = host.state.board.round
  for (let ci = 0; ci < round.categories.length; ci++) {
    for (let qi = 0; qi < round.categories[ci].clues.length; qi++) {
      host.send("clue:select", { catIndex: ci, clueIndex: qi })
      host.send("clue:close")
    }
  }
  await settle(250)

  await t.test("the survey will not start until the seat is settled", async () => {
    // The board is done but the game is not, so it waits in `intermission`
    // rather than declaring itself over with a round still owed.
    assert.equal(host.state.phase, "intermission")
    assert.equal(host.state.next, "tiebreak-cut")
    assert.equal(host.state.survey.offered, false)
    assert.equal(host.state.tied, null, "this is not the play-off for the game")
    assert.deepEqual(host.state.cut.contested.sort(), [id(ben), id(cal)].sort())

    host.send("survey:open")
    await settle()
    assert.equal(host.state.phase, "intermission", "refused")
  })

  await t.test("winning it buys a seat, not the game and not a point", async () => {
    host.send("tiebreak:open")
    await settle()
    assert.equal(host.state.phase, "tiebreak")
    host.send("tiebreak:award", { unitId: id(cal) })
    await settle()

    assert.equal(host.state.winner, null, "nobody has won anything yet")
    const scores = Object.fromEntries(host.state.players.map((p) => [p.name, p.score]))
    assert.deepEqual(scores, { Ann: 500, Ben: 200, Cal: 200 }, "still level — a seat is not a point")
    assert.equal(host.state.next, "survey")
  })

  await t.test("and only the two who made it can press", async () => {
    host.send("survey:open")
    await settle()
    assert.deepEqual(host.state.survey.contenders.sort(), [id(ann), id(cal)].sort())

    host.send("buzzer:arm")
    await settle()
    ben.send("buzz")
    await settle()
    assert.equal(host.state.buzzer.winner, null, "Ben lost the seat and the buzzer with it")
    cal.send("buzz")
    await settle()
    assert.equal(host.state.buzzer.winner, id(cal))
  })

  await t.test("survey points are their own column", async () => {
    host.send("survey:reveal", { index: 0 })
    await settle()
    assert.equal(host.state.survey.points[id(cal)], 100)
    const scores = Object.fromEntries(host.state.players.map((p) => [p.name, p.score]))
    assert.deepEqual(scores, { Ann: 500, Ben: 200, Cal: 200 }, "the quiz board never moved")

    host.send("survey:close")
    await settle()
    assert.equal(host.state.winner, null)
    assert.equal(host.state.tied, null, "Cal is ahead on survey points")
  })

  for (const c of [ann, ben, cal]) c.ws.close()
})

/**
 * Reloading a phone.
 *
 * A browser opens the new socket *before* the old one reports itself closed,
 * so the relay sees the rejoin first and the disconnect second. Getting that
 * order wrong showed the player as away and queued their seat for deletion —
 * and for a phone with no stored id it built a second seat beside the first
 * and called it "Ann 2".
 */
test("a phone that reloads keeps one seat, not two", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.state.code
  t.after(() => host.ws.close())

  const first = client("player", { code, name: "Ann" })
  await first.ready
  const seat = first.identity.playerId
  host.send("score:adjust", { playerId: seat, delta: 400 })
  await settle()

  await t.test("rejoining with the stored token keeps the seat and the score", async () => {
    // The reload order: new socket up, *then* the old one closes.
    const again = client("player", { code, name: "Ann", token: first.identity.token })
    await again.ready
    first.ws.close()
    await settle(300)

    assert.equal(again.identity.playerId, seat, "same seat")
    assert.equal(host.state.players.length, 1, "and only one of them")
    const me = host.state.players[0]
    assert.equal(me.name, "Ann", "not renamed")
    assert.equal(me.score, 400, "and still holding their score")
    assert.equal(me.connected, true, "the old socket's close must not mark the new one away")
    again.ws.close()
    await settle(300)
  })

  // Note on coverage: this covers the ordinary reconnect, where the old socket
  // has already closed. `occupied()` additionally frees a seat whose socket is
  // shut but whose close event has not been processed yet — a real window, but
  // one I could not pin down deterministically from a test client, so it is a
  // defensive improvement rather than a proven one.
  await t.test("rejoining by name alone, for a private tab or blocked storage, once the host allows it", async () => {
    const back = client("player", { code, name: "Ann" })
    await back.ready
    await settle()
    host.send("rejoin:allow", { playerId: seat })
    await settle(250)
    assert.equal(back.identity.playerId, seat)
    assert.equal(host.state.players.length, 1, "no second seat")
    assert.equal(host.state.players[0].name, "Ann", 'and no "Ann 2"')
    assert.equal(host.state.players[0].score, 400, "the score came back with them")

    // Two people genuinely called Ann still get their own seats.
    const other = client("player", { code, name: "Ann" })
    await other.ready
    await settle()
    assert.equal(host.state.players.length, 2, "a real second Ann is a real second seat")
    assert.ok(
      host.state.players.some((p) => p.name === "Ann 2"),
      "and is told apart rather than handed the first one's score",
    )
    for (const c of [back, other]) c.ws.close()
  })
})

test("guessing a password is slowed down, and getting it right is not", async (t) => {
  const email = "throttled@example.com"
  await signUp(email, "correct horse battery")

  const attempt = (password, extra = {}) =>
    fetch(`http://127.0.0.1:${PORT}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...extra },
      body: JSON.stringify({ email, password }),
    })

  await t.test("eight wrong guesses, then refused", async () => {
    for (let i = 0; i < 8; i++) {
      const res = await attempt(`wrong-${i}`)
      assert.equal(res.status, 401, `guess ${i + 1} should be a plain refusal`)
    }
    const blocked = await attempt("wrong-again")
    assert.equal(blocked.status, 429)
    assert.ok(Number(blocked.headers.get("retry-after")) > 0, "and says how long to wait")
    const body = await blocked.json()
    assert.match(body.error, /Too many attempts/)
    // Still nothing about whether the account exists.
    assert.ok(!/no such|unknown|exist/i.test(body.error))
  })

  await t.test("the right password is refused too, while the budget is spent", async () => {
    // Deliberate: once over the limit the route stops doing work at all, which
    // is the point — the cost of refusing must stay below the cost of trying.
    const res = await attempt("correct horse battery")
    assert.equal(res.status, 429)
  })

  await t.test("a different account is unaffected", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "host@example.com", password: "nope" }),
    })
    assert.equal(res.status, 401, "one account's attacker must not lock out another")
  })

  await t.test("and a fresh account still logs in cleanly", async () => {
    const fresh = "unthrottled@example.com"
    await signUp(fresh, "correct horse battery")
    const res = await fetch(`http://127.0.0.1:${PORT}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: fresh, password: "correct horse battery" }),
    })
    assert.equal(res.status, 200)
  })
})


test("the relay reports its own health", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/health`)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.ok, true)
  for (const k of ["uptimeSeconds", "rooms", "players", "sockets", "heapUsedMb", "rssMb"]) {
    assert.equal(typeof body[k], "number", `${k} should be a number`)
  }
  assert.equal(typeof body.store, "string")
  // Unauthenticated, so it must not hand out the codes of live rooms.
  const live = client("host")
  await live.ready
  const code = live.state.code
  const again = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json()
  assert.ok(again.rooms >= 1, "it counted the room")
  assert.ok(!JSON.stringify(again).includes(code), "but did not name it")
  live.ws.close()
})

test("a finished game is written down and can be taken away as a spreadsheet", async (t) => {
  const host = client("host")
  await host.ready
  t.after(() => host.ws.close())

  // One round, two clues, so the game can be played out quickly.
  const board = JSON.parse(JSON.stringify(BOARD))
  host.send("board:set", { board })
  await settle()

  const ann = client("player", { code: host.state.code, name: "Ann" })
  const ben = client("player", { code: host.state.code, name: "Ben" })
  await Promise.all([ann.ready, ben.ready])
  host.send("game:start")
  await settle()

  // Ann takes the first clue; the last one is closed with nobody taking it.
  host.send("clue:select", { catIndex: 0, clueIndex: 0 })
  host.send("buzzer:arm")
  await settle()
  ann.send("buzz")
  await settle()
  host.send("judge", { correct: true })
  host.send("clue:close")
  await settle()

  const round = host.state.board.round
  for (let ci = 0; ci < round.categories.length; ci++) {
    for (let qi = 0; qi < round.categories[ci].clues.length; qi++) {
      if (round.categories[ci].clues[qi].status === "played") continue
      host.send("clue:select", { catIndex: ci, clueIndex: qi })
      host.send("clue:close")
    }
  }
  await settle(400)
  assert.equal(host.state.phase, "ended")

  await t.test("it appears in the host's results", async () => {
    const res = await asHost("/results")
    assert.equal(res.status, 200)
    const { results } = await res.json()
    assert.ok(results.length >= 1, "the game was recorded")
    const mine = results[0]
    assert.equal(mine.code, host.state.code)
    assert.equal(mine.winner, "Ann", "and says who won")
  })

  await t.test("in full, with what nobody got", async () => {
    const { results } = await (await asHost("/results")).json()
    const res = await asHost(`/results/${encodeURIComponent(results[0].id)}`)
    assert.equal(res.status, 200)
    const { result } = await res.json()

    assert.equal(result.standings[0].name, "Ann")
    assert.equal(result.decidedOn, "score")
    assert.ok(
      result.log.some((e) => e.kind === "clue" && e.by === "Ann"),
      "the clue Ann took",
    )
    assert.ok(
      result.log.some((e) => e.kind === "unanswered"),
      "and the ones nobody did — which scores alone cannot tell you",
    )
  })

  await t.test("and as a CSV", async () => {
    const { results } = await (await asHost("/results")).json()
    const res = await asHost(`/results/${encodeURIComponent(results[0].id)}.csv`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get("content-type"), /text\/csv/)
    assert.match(res.headers.get("content-disposition"), /attachment; filename=/)
    const body = await res.text()
    assert.match(body, /Place,Name,Score/)
    assert.match(body, /1,Ann,/)
    assert.match(body, /nobody got it/)
  })

  await t.test("but not to somebody else", async () => {
    const stranger = await signUp("nosy@example.com", "correct horse battery")
    const { results } = await (await asHost("/results")).json()
    const res = await asHost(`/results/${encodeURIComponent(results[0].id)}`, {}, stranger)
    assert.equal(res.status, 403)
    const theirs = await (await asHost("/results", {}, stranger)).json()
    assert.deepEqual(theirs.results, [], "and their own list is empty")
  })

  for (const c of [ann, ben]) c.ws.close()
})

test("the clue bank keeps clues, finds them, and keeps them to their owner", async (t) => {
  const host = client("host")
  await host.ready
  t.after(() => host.ws.close())

  const keep = (clue, category) =>
    asHost("/clues", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clue, category }),
    })

  await t.test("a clue goes in", async () => {
    const res = await keep({ prompt: "Black, veined with gold", answer: "marble", value: 400 }, "STONE")
    assert.equal(res.status, 200)
    const { clue } = await res.json()
    assert.equal(clue.prompt, "Black, veined with gold")
    assert.equal(clue.category, "STONE")
    assert.ok(clue.id, "with an identity of its own")
  })

  await t.test("one with no question does not", async () => {
    const res = await keep({ prompt: "  ", answer: "marble" }, "STONE")
    assert.equal(res.status, 400)
  })

  await t.test("and can be found again by any part of it", async () => {
    await keep({ prompt: "Au", answer: "gold", value: 200 }, "ELEMENTS")
    await settle()

    const all = await (await asHost("/clues")).json()
    assert.equal(all.clues.length, 2)

    // Prompt, answer and category are all searchable — a host remembers the
    // question sometimes and the answer other times.
    for (const [q, expected] of [["veined", "marble"], ["gold", null], ["ELEMENTS", "gold"], ["stone", "marble"]]) {
      const hit = await (await asHost(`/clues?q=${encodeURIComponent(q)}`)).json()
      assert.ok(hit.clues.length >= 1, `"${q}" found nothing`)
      if (expected) assert.ok(hit.clues.some((c) => c.answer === expected), `"${q}" did not find ${expected}`)
    }

    const none = await (await asHost("/clues?q=zzzznothing")).json()
    assert.deepEqual(none.clues, [])
  })

  await t.test("it belongs to the host who kept it", async () => {
    const stranger = await signUp("magpie@example.com", "correct horse battery")
    const theirs = await (await asHost("/clues", {}, stranger)).json()
    assert.deepEqual(theirs.clues, [], "another host's bank is not yours to read")

    const mine = await (await asHost("/clues")).json()
    const res = await asHost(`/clues/${encodeURIComponent(mine.clues[0].id)}`, { method: "DELETE" }, stranger)
    assert.equal(res.status, 404, "nor to empty by guessing ids")
  })

  await t.test("and can be forgotten", async () => {
    const before = await (await asHost("/clues")).json()
    const res = await asHost(`/clues/${encodeURIComponent(before.clues[0].id)}`, { method: "DELETE" })
    assert.equal(res.status, 200)
    const after = await (await asHost("/clues")).json()
    assert.equal(after.clues.length, before.clues.length - 1)
  })

  await t.test("signed out, there is no bank at all", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/clues`)
    assert.equal(res.status, 401)
  })
})

test("a phone picks its own side on the way in", async (t) => {
  const host = client("host")
  await host.ready
  const code = host.identity.code
  t.after(() => host.ws.close())

  host.send("settings:set", { settings: { teams: true } })
  await settle()
  const teams = host.state.teams
  assert.equal(teams.length, 2, "team mode opens with two sides to choose between")

  await t.test("the sides are readable before anyone takes a seat", async () => {
    // There is no socket on the join screen, so this is the only way the
    // picker could know what to offer.
    const res = await fetch(`http://127.0.0.1:${PORT}/api/lobby?code=${code}`)
    assert.equal(res.status, 200)
    const lobby = await res.json()
    assert.deepEqual(lobby.teams.map((t2) => t2.name).sort(), teams.map((t2) => t2.name).sort())
    assert.equal(lobby.teams[0].size, 0)
    // Thin on purpose: the code buys the sides, not the game.
    assert.equal(lobby.board, undefined)
    assert.equal(lobby.players, undefined)

    const missing = await fetch(`http://127.0.0.1:${PORT}/api/lobby?code=ZZZZ`)
    assert.equal(missing.status, 404)
  })

  const second = teams[1].id
  const ann = client("player", { code, name: "Ann", teamId: second })
  await ann.ready

  await t.test("and is seated where it asked, not where the count fell", async () => {
    await settle()
    const seat = host.state.players.find((p) => p.id === ann.identity.playerId)
    assert.equal(seat.teamId, second, "an empty room would otherwise have dealt them the first side")
    ann.ws.close()
  })

  await t.test("a side that no longer exists falls back to the smallest", async () => {
    const ghost = client("player", { code, name: "Ghost", teamId: "t_nonexistent" })
    await ghost.ready
    await settle()
    const seat = host.state.players.find((p) => p.id === ghost.identity.playerId)
    assert.ok(teams.some((t2) => t2.id === seat.teamId), "nobody is left unseated by a stale pick")
    ghost.ws.close()
  })

  await t.test("the desk outranks a phone that reloads with an old pick", async () => {
    const bob = client("player", { code, name: "Bob", teamId: teams[0].id })
    await bob.ready
    await settle()
    const id = bob.identity.playerId

    // The host moves them, as hosts do.
    host.send("team:assign", { playerId: id, teamId: second })
    await settle()
    assert.equal(host.state.players.find((p) => p.id === id).teamId, second)

    // Then the phone reloads, still remembering the side it chose.
    bob.ws.close()
    await settle(250)
    const back = client("player", { code, name: "Bob", token: bob.identity.token, teamId: teams[0].id })
    await back.ready
    await settle()
    assert.equal(
      host.state.players.find((p) => p.id === id).teamId,
      second,
      "a reload must not quietly undo the host",
    )
    back.ws.close()
  })
})

test("a socket opened from another site is refused, cookie or not", async () => {
  const ws = new WebSocket(URL, { headers: { cookie, origin: "https://evil.example" } })
  const status = await new Promise((resolve) => {
    ws.on("unexpected-response", (_req, res) => resolve(res.statusCode))
    ws.on("open", () => resolve("open"))
    ws.on("error", () => {})
  })
  assert.equal(status, 401)
})

test("uploads need a session, take media only, and are served inert", async () => {
  const up = (name, headers = {}) =>
    fetch(`http://127.0.0.1:${PORT}/upload?name=${name}`, { method: "POST", headers, body: "<script>alert(1)</script>" })
  assert.equal((await up("x.png")).status, 401, "anonymous upload refused")
  assert.equal((await up("x.html", { cookie })).status, 415, "html refused")
  assert.equal((await up("x.svg", { cookie })).status, 415, "svg refused")
  const ok = await up("x.png", { cookie })
  assert.equal(ok.status, 200)
  const served = await fetch(`http://127.0.0.1:${PORT}${(await ok.json()).url}`)
  assert.match(served.headers.get("content-security-policy") ?? "", /sandbox/)
  assert.equal(served.headers.get("x-content-type-options"), "nosniff")
})

test("an oversized socket frame closes that socket, not the server", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { origin: `http://127.0.0.1:${PORT}` } })
  ws.on("error", () => {})
  await new Promise((r) => { ws.on("open", () => ws.send("x".repeat(8 * 1024 * 1024))); ws.on("close", r) })
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/net`)).ok, true)
})
