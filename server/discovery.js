/**
 * Question discovery: facts from Wikidata, turned into original questions.
 *
 * Wikidata is CC0, so a fact taken from it carries no licence condition; each
 * question still cites the item it came from. Nothing here copies question
 * wording from anywhere: the sentence is ours, the fact is public.
 *
 * Deterministic templates, no language model. That keeps it free, offline-
 * testable and provider-agnostic. A model could be added later as another
 * template source; it would go through the same validation and moderation.
 *
 * Every template's output goes through `validateCandidate` and the pool's
 * duplicate check. Only templates marked `trusted` publish at once (labelled
 * "sourced"); the rest land as pending for a moderator.
 */
import { CATEGORIES, cleanUrl, validateCandidate } from "./pool.js"

const ENDPOINT = "https://query.wikidata.org/sparql"
const UA = "NOGGIN-QuestionPool/1.0 (https://noggin.futile.studio; question discovery)"
const LICENSE = "CC0 1.0 (Wikidata)"
const label = (v, o) => `${v} rdfs:label ${o}. FILTER(LANG(${o}) = "en")`
const one = (sel, where) => `SELECT ?item ${sel} (SAMPLE(?links) AS ?n) WHERE { ${where} } GROUP BY ?item HAVING(COUNT(DISTINCT ?ans) = 1) LIMIT 400`

/** Popularity (sitelinks) to difficulty: famous things are easy. */
const tier = (n, easy, hard) => (n >= easy ? 1 : n >= hard ? 2 : 3)

export const TEMPLATES = [
  {
    id: "capital",
    trusted: true,
    category: "Geography",
    query: one(
      `(SAMPLE(?il) AS ?s) (SAMPLE(?al) AS ?a)`,
      `?item wdt:P31 wd:Q6256; wdt:P36 ?ans; wikibase:sitelinks ?links. FILTER(?links > 120) ${label("?item", "?il")} ${label("?ans", "?al")}`,
    ),
    make: (r) => ({
      prompt: `${r.s} runs the country from which city?`,
      answer: r.a,
      difficulty: tier(r.n, 300, 200),
      tags: ["capitals", "countries"],
      collections: r.n >= 300 ? ["probably-know"] : ["surprisingly-specific"],
    }),
  },
  {
    id: "peak",
    trusted: false,
    category: "Geography",
    query: one(
      `(SAMPLE(?il) AS ?s) (SAMPLE(?al) AS ?a)`,
      `?item wdt:P31 wd:Q6256; wdt:P610 ?ans; wikibase:sitelinks ?links. FILTER(?links > 150) ${label("?item", "?il")} ${label("?ans", "?al")}`,
    ),
    make: (r) =>
      /highest point/i.test(r.a)
        ? null
        : { prompt: `Climb to the very top of ${r.s} and you are standing on what?`, answer: r.a, difficulty: 3, tags: ["mountains", "countries"], collections: ["deep-cuts"] },
  },
  {
    id: "best-picture",
    trusted: true,
    category: "Movies & Television",
    query: one(
      `(SAMPLE(?il) AS ?s) (SAMPLE(?al) AS ?a) (YEAR(MIN(?d)) AS ?y)`,
      `?item wdt:P166 wd:Q102427; wdt:P57 ?ans; wdt:P577 ?d; wikibase:sitelinks ?links. ${label("?item", "?il")} ${label("?ans", "?al")}`,
    ),
    make: (r) => ({
      prompt: `The Best Picture winner "${r.s}" (${r.y}) was directed by whom?`,
      answer: r.a,
      difficulty: tier(r.n, 90, 60),
      tags: ["oscars", "directors", "film"],
      collections: ["pop-culture"],
    }),
  },
  {
    id: "founder",
    trusted: false,
    category: "Business & Economics",
    query: one(
      `(SAMPLE(?il) AS ?s) (SAMPLE(?al) AS ?a)`,
      `?item wdt:P31 wd:Q891723; wdt:P112 ?ans; wikibase:sitelinks ?links. ?ans wdt:P31 wd:Q5. FILTER(?links > 60) ${label("?item", "?il")} ${label("?ans", "?al")}`,
    ),
    make: (r) => ({
      prompt: `Before it was worth billions, ${r.s} was started by which one person?`,
      answer: r.a,
      difficulty: tier(r.n, 150, 90),
      tags: ["companies", "founders"],
      collections: ["rich-people"],
    }),
  },
  {
    id: "element",
    trusted: true,
    category: "Science & Nature",
    query: `SELECT ?item (SAMPLE(?il) AS ?a) (SAMPLE(?sym) AS ?s) (SAMPLE(?links) AS ?n) WHERE { ?item wdt:P31 wd:Q11344; wdt:P246 ?sym; wikibase:sitelinks ?links. FILTER(?links > 80) ${label("?item", "?il")} } GROUP BY ?item LIMIT 200`,
    make: (r) => ({
      prompt: `On the periodic table, which element hides behind the symbol ${r.s}?`,
      answer: r.a.replace(/^./, (c) => c.toUpperCase()),
      difficulty: r.s.length === 1 || r.n >= 200 ? 1 : r.n >= 150 ? 2 : 3,
      tags: ["periodic table", "chemistry"],
      collections: r.n >= 200 ? ["probably-know"] : ["surprisingly-specific"],
    }),
  },
]

async function runQuery(query, fetchImpl) {
  const res = await fetchImpl(`${ENDPOINT}?format=json&query=${encodeURIComponent(query)}`, {
    headers: { "User-Agent": UA, Accept: "application/sparql-results+json" },
    signal: AbortSignal.timeout(45_000),
  })
  if (!res.ok) throw new Error(`wikidata answered ${res.status}`)
  const body = await res.json()
  if (!Array.isArray(body?.results?.bindings)) throw new Error("wikidata sent something that is not a result set")
  return body.results.bindings.map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, k === "n" || k === "y" ? Number(v.value) : v.value])))
}

/** A row into a candidate, or null with a reason. */
export function candidateFrom(template, row, now = Date.now()) {
  const qid = /\/entity\/(Q\d+)$/.exec(row.item ?? "")?.[1]
  if (!qid) return { rejected: "no entity" }
  const made = template.make(row)
  if (!made) return { rejected: "template declined" }
  const q = {
    ...made,
    prompt: String(made.prompt).slice(0, 600),
    answer: String(made.answer ?? "").trim().slice(0, 300),
    category: template.category,
    status: template.trusted ? "published" : "pending",
    verification: template.trusted ? "sourced" : "unverified",
    explanation: "",
    sources: [{ title: `Wikidata ${qid}`, url: cleanUrl(`https://www.wikidata.org/wiki/${qid}`), license: LICENSE, retrievedAt: now }],
    discoveryKey: `wd:${template.id}:${qid}`,
  }
  const problems = validateCandidate(q, { needsSource: true })
  return problems.length ? { rejected: problems.join(", ") } : { question: q }
}

/**
 * One discovery run. Picks `templates` at random, never more than `maxQueries`
 * external requests, never more than `maxAdd` new questions. A failing source
 * is recorded and skipped; the run still finishes.
 */
export async function discover(pool, { fetchImpl = fetch, templates = TEMPLATES, maxQueries = 3, maxAdd = 25, trigger = "schedule", random = Math.random } = {}) {
  const runId = await pool.startRun(trigger)
  const result = { status: "done", found: 0, added: 0, duplicates: 0, rejected: 0, errors: [] }
  const picked = [...templates].sort(() => random() - 0.5).slice(0, maxQueries)
  try {
    for (const t of picked) {
      let rows
      try {
        rows = await runQuery(t.query, fetchImpl)
      } catch (err) {
        result.errors.push({ template: t.id, error: String(err.message).slice(0, 200) })
        continue
      }
      for (const row of rows.sort(() => random() - 0.5)) {
        if (result.added >= maxAdd) break
        result.found++
        const c = candidateFrom(t, row)
        if (!c.question || !CATEGORIES.includes(c.question.category)) {
          result.rejected++
          continue
        }
        const outcome = await pool.addDiscovered(c.question)
        if (outcome === "duplicate") result.duplicates++
        else result.added++
      }
    }
    if (result.errors.length === picked.length && picked.length) result.status = "failed"
  } catch (err) {
    result.status = "failed"
    result.errors.push({ error: String(err.message).slice(0, 200) })
  }
  await pool.finishRun(runId, result).catch(() => {})
  return result
}
