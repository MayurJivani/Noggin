import test from "node:test"
import assert from "node:assert/strict"

import { candidateFrom, TEMPLATES } from "../server/discovery.js"
import { normaliseBoard } from "../server/game.js"
import { boardDerived, classifyDuplicate, cleanPublishMeta, cleanUrl, copyOfPublic, guessCategory, normalise, prefixQuery, publicSnapshot, questionsFromBoard, validateCandidate } from "../server/pool.js"
import { addPoolQuestions, makeBoard, poolIdsOf } from "../src/lib/board.js"

test("normalising ignores case, accents, punctuation and a leading article", () => {
  assert.equal(normalise("  The Café, São Paulo! "), "cafe sao paulo")
  assert.equal(normalise("Rock & Roll"), "rock and roll")
})

test("duplicates: exact, near, similar, and a different question on the same answer", () => {
  const pool = [{ id: "q_1", prompt: "Which city is the capital of Australia?", answer: "Canberra" }]
  assert.equal(classifyDuplicate({ prompt: "which city is the CAPITAL of australia", answer: "canberra." }, pool).kind, "exact")
  assert.equal(classifyDuplicate({ prompt: "Which city is Australia's capital city?", answer: "Canberra" }, pool).kind, "near")
  // Same answer, genuinely different question: kept, at most a hint.
  const other = classifyDuplicate({ prompt: "Walter Burley Griffin designed which planned city in 1913?", answer: "Canberra" }, pool)
  assert.ok(!other || other.kind === "similar")
  assert.equal(classifyDuplicate({ prompt: "What is the capital of Peru?", answer: "Lima" }, pool), null)
  // One template, two facts: not duplicates of each other.
  const tpl = [{ id: "q_2", prompt: "Kenya runs the country from which city?", answer: "Nairobi" }]
  assert.equal(classifyDuplicate({ prompt: "Kenya runs the country from which city?", answer: "Santiago" }, tpl).kind, "similar", "a conflicting answer is held")
  assert.equal(classifyDuplicate({ prompt: "Chile runs the country from which city?", answer: "Santiago" }, tpl), null)
})

test("a board's clues become pool candidates, without media or blanks", () => {
  const b = normaliseBoard({
    title: "T",
    rounds: [
      {
        values: [200, 400, 600],
        categories: [
          {
            id: "cat1",
            title: "Pop Music",
            clues: [
              { prompt: "Which band released Abbey Road?", answer: "The Beatles", poolId: "q_abc" },
              { prompt: "Who sang this?", answer: "Adele", media: { kind: "audio", url: "/files/a.mp3" } },
              { prompt: "Unfinished", answer: "" },
            ],
          },
        ],
      },
    ],
    final: { enabled: true, category: "History", prompt: "In which year did the Berlin Wall fall?", answer: "1989" },
  })
  const qs = questionsFromBoard(b)
  assert.equal(qs.length, 2)
  assert.deepEqual(qs.map((q) => q.category), ["Music", "History"])
  assert.equal(qs[0].poolId, "q_abc", "a pool id survives normalising")
  assert.equal(qs[0].difficulty, 1)
  assert.equal(qs[1].difficulty, 3)
  assert.equal(questionsFromBoard(b, { cat1: "Entertainment" })[0].category, "Entertainment")
  assert.equal(guessCategory("Random stuff"), "Weird & Wonderful")
  assert.equal(guessCategory("Whatever"), "General Knowledge")
})

test("normaliseBoard drops a pool id that is not one", () => {
  const b = normaliseBoard({ rounds: [{ categories: [{ clues: [{ prompt: "x", poolId: "<script>" }, { prompt: "y" }] }] }] })
  assert.equal("poolId" in b.rounds[0].categories[0].clues[0], false)
  assert.equal("poolId" in b.rounds[0].categories[0].clues[1], false, "older boards keep their exact shape")
})

test("validation keeps bad candidates out", () => {
  const ok = { prompt: "Kenya runs the country from which city?", answer: "Nairobi", category: "Geography", sources: [{ url: "https://www.wikidata.org/wiki/Q114" }] }
  assert.deepEqual(validateCandidate(ok, { needsSource: true }), [])
  assert.ok(validateCandidate({ ...ok, answer: "Q123" }).includes("unresolved entity id"))
  assert.ok(validateCandidate({ ...ok, prompt: "Nairobi is in which country, Nairobi?" }).includes("answer given away in the question"))
  assert.ok(validateCandidate({ ...ok, sources: [{ url: "javascript:alert(1)" }] }, { needsSource: true }).includes("no source"))
  assert.ok(validateCandidate({ ...ok, category: "Nope" }).includes("unknown category"))
})

test("discovery templates turn a row into a sourced question", () => {
  const capital = TEMPLATES.find((t) => t.id === "capital")
  const c = candidateFrom(capital, { item: "http://www.wikidata.org/entity/Q114", s: "Kenya", a: "Nairobi", n: 350 }, 0)
  assert.equal(c.question.answer, "Nairobi")
  assert.equal(c.question.status, "published")
  assert.equal(c.question.verification, "sourced")
  assert.equal(c.question.discoveryKey, "wd:capital:Q114")
  assert.equal(c.question.sources[0].url, "https://www.wikidata.org/wiki/Q114")
  assert.equal(candidateFrom(capital, { item: "nope", s: "x", a: "y" }).rejected, "no entity")
  const peak = TEMPLATES.find((t) => t.id === "peak")
  assert.equal(candidateFrom(peak, { item: "http://www.wikidata.org/entity/Q1", s: "Niue", a: "Niue Highest Point", n: 200 }).rejected, "template declined")
})

test("publish metadata is cleaned, and urls must be http", () => {
  const m = cleanPublishMeta({ description: "hi\u0000 there", tags: "A, a, <b>B</b>", eventType: "x", categoryMap: { c1: "Music", c2: "Evil" } })
  assert.equal(m.description, "hi there")
  assert.deepEqual(m.tags, ["a", "bbb"])
  assert.equal(m.eventType, "")
  assert.deepEqual(m.categoryMap, { c1: "Music" })
  assert.equal(cleanUrl("javascript:alert(1)"), null)
  assert.equal(prefixQuery("can'; DROP"), "can:* & drop:*")
  assert.equal(prefixQuery("!!!"), null)
})

test("the public snapshot hides the owner and resets play state; a copy gets fresh ids", () => {
  const b = { ...makeBoard(), ownerId: "u_1", folder: "Secret folder", title: "Night" }
  b.rounds[0].categories[0].clues[0] = { ...b.rounds[0].categories[0].clues[0], prompt: "Q?", answer: "A", status: "played" }
  const snap = publicSnapshot(b, "pub123")
  assert.equal(snap.ownerId, undefined)
  assert.equal(snap.folder, undefined)
  assert.equal(snap.id, "pub123")
  assert.equal(snap.rounds[0].categories[0].clues[0].status, "open")
  assert.equal(b.ownerId, "u_1", "the board itself is untouched")

  let n = 0
  const copy = copyOfPublic(snap, { publicId: "pub123", title: "Mine" }, (p) => `${p}_${n++}`)
  assert.equal(copy.copiedFrom.publicId, "pub123")
  assert.notEqual(copy.rounds[0].id, snap.rounds[0].id)
  assert.equal(snap.title, "Night")
  assert.equal(boardDerived(b, cleanPublishMeta({})).questions, 1)
})

test("adding pool questions fills empty tiles, skips ones already on the board, and keeps the rest", () => {
  let b = makeBoard()
  b.rounds[0].categories[0].clues[1] = { ...b.rounds[0].categories[0].clues[1], prompt: "Mine", answer: "kept" }
  const qs = [
    { id: "q_1", prompt: "One?", answer: "1" },
    { id: "q_2", prompt: "Two?", answer: "2" },
  ]
  const r = addPoolQuestions(b, 0, 0, qs)
  assert.equal(r.added, 2)
  const clues = r.board.rounds[0].categories[0].clues
  assert.deepEqual(clues.slice(0, 3).map((c) => c.prompt), ["One?", "Mine", "Two?"])
  assert.equal(clues[0].poolId, "q_1")
  assert.equal(clues[0].value, b.rounds[0].categories[0].clues[0].value, "the tile's value stays")
  assert.equal(r.board.rounds[1], b.rounds[1], "other rounds untouched")
  assert.deepEqual([...poolIdsOf(r.board)], ["q_1", "q_2"])

  const again = addPoolQuestions(r.board, 0, 0, [qs[0]])
  assert.equal(again.added, 0)
  assert.equal(again.skipped, 1, "no duplicates on one board")

  b = r.board
  const fresh = addPoolQuestions(b, 0, null, [{ id: "q_3", prompt: "Three?", answer: "3" }], "Sounds Fake")
  const cats = fresh.board.rounds[0].categories
  assert.equal(cats.length, b.rounds[0].categories.length + 1)
  assert.equal(cats.at(-1).title, "Sounds Fake")
  assert.equal(cats.at(-1).clues[0].poolId, "q_3")

  const full = { ...b, rounds: [{ ...b.rounds[0], categories: [{ ...b.rounds[0].categories[0], clues: b.rounds[0].categories[0].clues.map((c) => ({ ...c, prompt: "x" })) }] }] }
  assert.equal(addPoolQuestions(full, 0, 0, [{ id: "q_9", prompt: "p", answer: "a" }]).overflow, 1)
})
