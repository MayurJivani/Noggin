/**
 * The public Question Pool and Community Boards: the rules, with no I/O.
 *
 * Everything here is pure so it can be tested without a database: what counts
 * as the same question, how a board's clues become pool candidates, what a
 * user-supplied field is allowed to contain. The SQL lives in
 * `store/community.js`, the routes in `community.js`.
 */
import { randomBytes } from "node:crypto"

export const CATEGORIES = [
  "General Knowledge",
  "History",
  "Geography",
  "Science & Nature",
  "Technology",
  "Entertainment",
  "Movies & Television",
  "Music",
  "Sports",
  "Literature",
  "Food & Culture",
  "Politics & Current Affairs",
  "Business & Economics",
  "Internet Culture",
  "Mathematics",
  "Weird & Wonderful",
]

/** Editorial themes. A question can sit in several; they are not categories. */
export const COLLECTIONS = [
  { id: "probably-know", title: "Things You Probably Know", blurb: "Warm-up material. The room should get these." },
  { id: "surprisingly-specific", title: "Surprisingly Specific", blurb: "Exact answers to questions nobody thought to ask." },
  { id: "internet-knows", title: "The Internet Knows", blurb: "Common knowledge, if you are online too much." },
  { id: "actually-true", title: "Wait, That's Actually True?", blurb: "Facts that start an argument at the table." },
  { id: "rich-people", title: "Rich People Problems", blurb: "Money, companies and the people who own them." },
  { id: "history-weird", title: "History Is Weird", blurb: "The past, at its strangest." },
  { id: "pop-culture", title: "Pop Culture Brain Rot", blurb: "Films, music and everything you watched instead of revising." },
  { id: "sounds-fake", title: "Sounds Fake, Is Real", blurb: "True. Check the source if you do not believe it." },
  { id: "deep-cuts", title: "The Deep Cuts", blurb: "For the person who always wins." },
  { id: "final-round", title: "The Final Round", blurb: "Worth betting everything on." },
]
const COLLECTION_IDS = new Set(COLLECTIONS.map((c) => c.id))

export const STATUSES = ["pending", "published", "flagged", "rejected", "archived"]
export const REPORT_REASONS = {
  incorrect: "Incorrect answer",
  ambiguous: "Ambiguous question",
  outdated: "Outdated information",
  duplicate: "Duplicate",
  inappropriate: "Inappropriate content",
  copyright: "Copyright or attribution concern",
  spam: "Spam",
}
export const EVENT_TYPES = ["Pub quiz", "Office party", "Classroom", "Family night", "Birthday", "Stream", "Other"]

/** 96 random bits. Public board and question ids are never derived from anything guessable. */
export const newPublicId = (prefix = "") => prefix + randomBytes(12).toString("base64url")

// ── Text ─────────────────────────────────────────────────────────────────────

/**
 * User text as plain text: no control characters, trimmed, bounded. It is
 * rendered by React as text everywhere, so markup in it stays inert; this is
 * about keeping the stored value sane, not about escaping.
 */
export function clean(value, max) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max)
}

export function cleanTags(raw, max = 8) {
  const list = Array.isArray(raw) ? raw : String(raw ?? "").split(",")
  const out = []
  for (const t of list) {
    const tag = String(t ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9 &'-]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 24)
    if (tag && !out.includes(tag)) out.push(tag)
    if (out.length >= max) break
  }
  return out
}

/** Only absolute http(s) links survive, so a `javascript:` source can never become a link. */
export function cleanUrl(raw) {
  try {
    const url = new URL(String(raw ?? ""))
    return url.protocol === "https:" || url.protocol === "http:" ? url.href.slice(0, 500) : null
  } catch {
    return null
  }
}

const ARTICLES = /^(the|a|an) /

/** The comparable form of a question or answer: case, accents, punctuation and a leading article gone. */
export function normalise(text) {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(ARTICLES, "")
}

const STOP = new Set(
  "a an the of in on at to is was what which who whom whose this that these those for by with from and or as it its be are were did does do how many much".split(" "),
)
const tokens = (s) => new Set(normalise(s).split(" ").filter((w) => w && !STOP.has(w)))
function bigrams(s) {
  const t = normalise(s).replace(/ /g, "")
  const out = new Map()
  for (let i = 0; i < t.length - 1; i++) out.set(t.slice(i, i + 2), (out.get(t.slice(i, i + 2)) ?? 0) + 1)
  return out
}
function dice(a, b) {
  if (!a.size && !b.size) return 1
  let shared = 0
  for (const x of a) if (b.has(x)) shared++
  return (2 * shared) / (a.size + b.size || 1)
}
function bigramDice(a, b) {
  const A = bigrams(a)
  const B = bigrams(b)
  let total = 0
  let shared = 0
  for (const n of A.values()) total += n
  for (const n of B.values()) total += n
  for (const [k, n] of A) shared += Math.min(n, B.get(k) ?? 0)
  return total ? (2 * shared) / total : 1
}

/** 0..1. Word overlap and character overlap averaged, so reordering and typos both register. */
export function similarity(a, b) {
  return (dice(tokens(a), tokens(b)) + bigramDice(a, b)) / 2
}

/**
 * How a candidate relates to questions already in the pool.
 *
 * - `exact`: same question, same answer once normalised. The same thing.
 * - `near`: same answer and nearly the same wording. A rewording, not a new question.
 * - `similar`: worth a moderator's glance, but a different question can share a
 *   subject or even an answer, so it is never merged automatically.
 */
export function classifyDuplicate(candidate, existing) {
  const np = normalise(candidate.prompt)
  const na = normalise(candidate.answer)
  let best = null
  for (const q of existing) {
    const sameAnswer = normalise(q.answer) === na
    if (normalise(q.prompt) === np && sameAnswer) return { kind: "exact", id: q.id, score: 1 }
    const score = similarity(candidate.prompt, q.prompt)
    // Same wording with an unrelated answer is a template asked about something else ("capital of Kenya" vs "of Chile"), not a duplicate.
    // The very same question with another answer is a conflict a moderator should see.
    const closeAnswer = sameAnswer || normalise(q.prompt) === np || similarity(candidate.answer, q.answer) >= 0.5
    const kind = sameAnswer && score >= 0.75 ? "near" : (sameAnswer && score >= 0.5) || (closeAnswer && score >= 0.85) ? "similar" : null
    if (kind && (!best || score > best.score)) best = { kind, id: q.id, score }
  }
  return best
}

// ── Boards into questions ────────────────────────────────────────────────────

const KEYWORDS = [
  ["History", /histor|war|ancient|empire|king|queen|centur|decade|year|era|medieval/],
  ["Geography", /geograph|countr|capital|map|world|travel|cit(y|ies)|flag|river|mountain|continent/],
  ["Science & Nature", /scien|nature|animal|biolog|chemi|physic|space|planet|element|body|plant/],
  ["Technology", /tech|computer|gadget|software|code|robot|phone|gaming|video game/],
  ["Movies & Television", /movie|film|cinema|tv|television|telly|sitcom|series|netflix|oscar/],
  ["Music", /music|song|band|album|lyric|singer|pop|rock|hip hop|rap/],
  ["Sports", /sport|football|soccer|cricket|tennis|olymp|golf|rugby|nba|nfl|f1/],
  ["Literature", /book|literat|novel|author|poet|read|shakespeare/],
  ["Food & Culture", /food|drink|cook|cuisine|culture|recipe|beer|wine|tradition/],
  ["Politics & Current Affairs", /politic|news|current|government|election|president|prime minister/],
  ["Business & Economics", /business|econom|money|brand|compan|logo|market|rich|billion/],
  ["Internet Culture", /internet|meme|viral|online|tiktok|youtube|emoji|social media/],
  ["Mathematics", /math|number|maths|algebra|geometr|count/],
  ["Entertainment", /entertain|celebr|famous|showbiz|game show|cartoon|anime/],
  ["Weird & Wonderful", /weird|odd|strange|wonder|bizarre|random|fake|true or false/],
]

/** A pool category for a free-text board column title. */
export function guessCategory(title) {
  const t = String(title ?? "").toLowerCase()
  if (CATEGORIES.includes(title)) return title
  return KEYWORDS.find(([, re]) => re.test(t))?.[0] ?? "General Knowledge"
}

/** The tile's place on the ladder as 1 (easy), 2 or 3 (hard). */
export const difficultyFor = (index, count) => (count <= 1 ? 2 : 1 + Math.round((2 * index) / (count - 1)))

export function suggestCollections({ category, difficulty, final = false }) {
  const out = []
  if (difficulty === 1) out.push("probably-know")
  if (difficulty === 3) out.push("deep-cuts")
  if (final) out.push("final-round")
  const byCategory = {
    "Internet Culture": "internet-knows",
    "Business & Economics": "rich-people",
    History: "history-weird",
    Entertainment: "pop-culture",
    "Movies & Television": "pop-culture",
    Music: "pop-culture",
    "Weird & Wonderful": "sounds-fake",
  }[category]
  if (byCategory) out.push(byCategory)
  return out
}

export const cleanCollections = (raw) => (Array.isArray(raw) ? raw.filter((c) => COLLECTION_IDS.has(c)).slice(0, 6) : [])
export const cleanCategory = (raw) => (CATEGORIES.includes(raw) ? raw : null)
export const cleanDifficulty = (raw) => ([1, 2, 3].includes(Number(raw)) ? Number(raw) : null)

/**
 * The clues of a board that can stand alone in the pool.
 *
 * Clues with media are left out: "who sang this?" means nothing without the
 * clip, and the clip is the host's upload, not ours to republish. So are clues
 * with no answer, which are unfinished rather than questions.
 */
export function questionsFromBoard(board, categoryMap = {}) {
  const out = []
  for (const round of board?.rounds ?? []) {
    for (const cat of round.categories ?? []) {
      const clues = cat.clues ?? []
      const category = cleanCategory(categoryMap[cat.id]) ?? guessCategory(cat.title)
      clues.forEach((cl, i) => {
        if (cl.media || cl.answerMedia || !cl.prompt?.trim() || !cl.answer?.trim()) return
        const difficulty = difficultyFor(i, clues.length)
        out.push({ clueId: cl.id, poolId: cl.poolId ?? null, prompt: clean(cl.prompt, 600), answer: clean(cl.answer, 300), category, difficulty })
      })
    }
  }
  const f = board?.final
  if (f?.enabled && f.prompt?.trim() && f.answer?.trim() && !f.media && !f.answerMedia) {
    const category = cleanCategory(categoryMap.final) ?? guessCategory(f.category)
    out.push({ clueId: "final", poolId: f.poolId ?? null, prompt: clean(f.prompt, 600), answer: clean(f.answer, 300), category, difficulty: 3, final: true })
  }
  return out
}

/** What is wrong with a candidate, if anything. An empty list means it may enter the pool. */
export function validateCandidate(q, { needsSource = false } = {}) {
  const problems = []
  const prompt = String(q?.prompt ?? "")
  const answer = String(q?.answer ?? "")
  if (prompt.length < 10) problems.push("question too short")
  if (prompt.length > 600) problems.push("question too long")
  if (!answer.trim()) problems.push("no answer")
  if (answer.length > 120) problems.push("answer too long")
  // An unlabelled Wikidata entity: the label service fell through.
  if (/^Q\d+$/.test(answer.trim()) || /\bQ\d{2,}\b/.test(prompt)) problems.push("unresolved entity id")
  const na = normalise(answer)
  if (na.length >= 4 && ` ${normalise(prompt)} `.includes(` ${na} `)) problems.push("answer given away in the question")
  if (!CATEGORIES.includes(q?.category)) problems.push("unknown category")
  if (needsSource && !(q?.sources ?? []).some((s) => cleanUrl(s.url))) problems.push("no source")
  return problems
}

/** Publication metadata as typed by a host, made safe to store and show. */
export function cleanPublishMeta(raw) {
  const categoryMap = {}
  for (const [k, v] of Object.entries(raw?.categoryMap ?? {}).slice(0, 80)) {
    const cat = cleanCategory(v)
    if (cat) categoryMap[clean(k, 64)] = cat
  }
  return {
    description: clean(raw?.description, 600),
    credit: clean(raw?.credit, 60),
    eventType: EVENT_TYPES.includes(raw?.eventType) ? raw.eventType : "",
    tags: cleanTags(raw?.tags),
    categoryMap,
  }
}

/** Search words into a prefix tsquery. Only letters and digits reach Postgres. */
export function prefixQuery(q) {
  const words = normalise(q).split(" ").filter(Boolean).slice(0, 8)
  return words.length ? words.map((w) => `${w}:*`).join(" & ") : null
}

/** About 45 seconds a tile once reading, buzzing and judging are counted, plus the final. */
export const estimateMinutes = (questions, final = false) => Math.max(5, Math.round((questions * 45) / 60 + (final ? 4 : 0)))

/**
 * The board as the public will see it.
 *
 * Owner, folder and the private id go; every tile is unplayed again. Survey
 * answers stay: the host wrote them, they are part of the board.
 */
export function publicSnapshot(board, publicId) {
  const rest = structuredClone(board)
  delete rest.ownerId
  delete rest.folder
  delete rest.copiedFrom
  rest.id = publicId
  for (const r of rest.rounds ?? []) for (const c of r.categories ?? []) for (const cl of c.clues ?? []) cl.status = "open"
  return rest
}

/** Columns the directory filters and sorts on, so it never opens a document to list. */
export function boardDerived(board, meta) {
  const qs = questionsFromBoard(board, meta.categoryMap)
  const written = (board.rounds ?? []).reduce(
    (n, r) => n + (r.categories ?? []).reduce((m, c) => m + (c.clues ?? []).filter((cl) => cl.prompt?.trim() || cl.media).length, 0),
    0,
  )
  const final = !!(board.final?.enabled && board.final.prompt?.trim())
  const spread = { easy: 0, medium: 0, hard: 0 }
  for (const q of qs) spread[["easy", "medium", "hard"][q.difficulty - 1]]++
  const categories = [...new Set(qs.map((q) => q.category))]
  const avg = qs.length ? Math.round(qs.reduce((n, q) => n + q.difficulty, 0) / qs.length) : null
  const headings = (board.rounds ?? []).flatMap((r) => (r.categories ?? []).map((c) => c.title)).filter(Boolean)
  return {
    categories,
    questions: written + (final ? 1 : 0),
    difficulty: avg,
    stats: { ...spread, rounds: board.rounds?.length ?? 0, columns: headings.length, final, minutes: estimateMinutes(written, final) },
    text: normalise([board.title, meta.description, meta.tags.join(" "), categories.join(" "), headings.join(" ")].join(" ")),
    candidates: qs,
  }
}

/** A private copy of a public board: every id fresh, so saving it can never touch the original. */
export function copyOfPublic(snapshot, { publicId, title }, uid) {
  const b = structuredClone(snapshot)
  b.id = uid("b")
  b.title = title
  b.copiedFrom = { publicId, title: snapshot.title }
  for (const r of b.rounds ?? []) {
    r.id = uid("r")
    for (const c of r.categories ?? []) {
      c.id = uid("cat")
      for (const cl of c.clues ?? []) cl.id = uid("c")
    }
  }
  return b
}
