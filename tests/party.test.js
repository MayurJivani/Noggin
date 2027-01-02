import test from "node:test"
import assert from "node:assert/strict"

import { onParty, partyRows } from "../src/lib/party.js"

function fakeWin(fp) {
  const listeners = {}
  return {
    FutileParty: fp,
    addEventListener: (t, fn) => ((listeners[t] ??= []).push(fn)),
    fire: (t) => (listeners[t] ?? []).forEach((fn) => fn()),
  }
}

test("onParty runs at once when the helper is already there", () => {
  const fp = {}
  let got
  onParty((p) => (got = p), fakeWin(fp), { readyState: "loading" })
  assert.equal(got, fp)
})

test("onParty waits for load, then runs only if the helper arrived", () => {
  const win = fakeWin(undefined)
  let calls = 0
  onParty(() => calls++, win, { readyState: "interactive" })
  assert.equal(calls, 0)
  win.FutileParty = {}
  win.fire("load")
  assert.equal(calls, 1)

  const offline = fakeWin(undefined)
  onParty(() => calls++, offline, { readyState: "complete" })
  offline.fire("load")
  assert.equal(calls, 1)
})

test("partyRows scores players by their team on team night", () => {
  const players = [
    { id: "a", name: "Ada", score: 100 },
    { id: "b", name: "Bo", score: 0 },
  ]
  assert.deepEqual(partyRows({ players }), [
    { name: "Ada", score: 100 },
    { name: "Bo", score: 0 },
  ])
  const teams = [{ id: "t", name: "Reds", members: ["a"], score: 400 }]
  assert.deepEqual(partyRows({ players, teams }), [
    { name: "Ada", score: 400, team: "Reds" },
    { name: "Bo", score: 0 },
  ])
})
