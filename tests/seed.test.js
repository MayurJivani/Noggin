import test from "node:test"
import assert from "node:assert/strict"
import { seedQuestions } from "../server/community.js"
import { CATEGORIES } from "../server/pool.js"

test("the starter pool has at least 100 valid questions in every category", () => {
  const qs = seedQuestions()
  for (const c of CATEGORIES) assert.ok(qs.filter((q) => q.category === c).length >= 100, c)
  assert.equal(new Set(qs.map((q) => q.discoveryKey)).size, qs.length, "no duplicate questions")
})
