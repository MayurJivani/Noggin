import { useEffect, useState } from "react"
import { Chip, Empty, QuestionCard, QuestionDetail, Skeletons, api, useDebounced } from "./shared"

const SORTS = [
  ["recent", "Recently added"],
  ["trending", "Trending"],
  ["most", "Most used"],
  ["least", "Least used"],
  ["rare", "Undiscovered"],
]

/**
 * Search and browse the pool. The page and the builder's picker both use it;
 * with `onPick` the cards become selectable.
 */
export function PoolBrowser({ meta, onPick, picked, taken, detailAction, compact = false }) {
  const [text, setText] = useState("")
  const [category, setCategory] = useState("")
  const [difficulty, setDifficulty] = useState("")
  const [sort, setSort] = useState("recent")
  const [origin, setOrigin] = useState("")
  const [collection, setCollection] = useState("")
  const [page, setPage] = useState(1)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  const [open, setOpen] = useState(null)
  const q = useDebounced(text.trim())

  const filters = { q, category, difficulty, sort, origin, collection }
  const key = JSON.stringify(filters)
  useEffect(() => setPage(1), [key])

  useEffect(() => {
    let live = true
    const params = new URLSearchParams(Object.entries({ ...filters, page }).filter(([, v]) => v))
    if (page === 1) setResult(null)
    api(`/api/pool/questions?${params}`).then((r) => {
      if (!live) return
      if (!r.ok) return setError(r.status === 503 ? "The Question Pool needs this server to run on Postgres." : r.error ?? "Could not load questions.")
      setError(null)
      setResult((prev) => (page > 1 && prev ? { ...r, questions: [...prev.questions, ...r.questions] } : r))
    })
    return () => {
      live = false
    }
  }, [key, page])

  const random = async () => {
    const params = new URLSearchParams(Object.entries({ category, difficulty, origin, collection, sort: "random", size: 1 }).filter(([, v]) => v))
    const r = await api(`/api/pool/questions?${params}`)
    if (r.questions?.[0]) setOpen(r.questions[0].id)
  }

  const reset = () => {
    setText("")
    setCategory("")
    setDifficulty("")
    setOrigin("")
    setCollection("")
    setSort("recent")
  }

  const facets = meta?.facets
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[220px] flex-1">
          <span className="sr-only">Search questions</span>
          <input
            className="field py-2.5 pl-9"
            type="search"
            placeholder="Search by question, answer, topic or tag"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint">
            ⌕
          </span>
        </label>
        <select className="field w-auto" aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {(meta?.categories ?? []).map((c) => (
            <option key={c} value={c}>
              {c}
              {facets?.categories?.[c] ? ` (${facets.categories[c]})` : ""}
            </option>
          ))}
        </select>
        <select className="field w-auto" aria-label="Difficulty" value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
          <option value="">Any difficulty</option>
          <option value="1">Easy</option>
          <option value="2">Medium</option>
          <option value="3">Hard</option>
        </select>
        <select className="field w-auto" aria-label="Where it came from" value={origin} onChange={(e) => setOrigin(e.target.value)}>
          <option value="">All sources</option>
          <option value="community">From community boards</option>
          <option value="discovered">From internet discovery</option>
        </select>
        <button className="btn py-2" onClick={random} title="Open a random question that matches the filters">
          🎲 Random
        </button>
      </div>

      <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="Sort">
        {SORTS.map(([id, label]) => (
          <Chip key={id} on={sort === id} onClick={() => setSort(id)} title={id === "rare" ? "Never used on a public board and never played" : undefined}>
            {label}
          </Chip>
        ))}
      </div>

      {!compact && meta?.collections && (
        <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Collections">
          {meta.collections.map((c) => (
            <button
              key={c.id}
              aria-pressed={collection === c.id}
              onClick={() => setCollection(collection === c.id ? "" : c.id)}
              className={`w-52 shrink-0 rounded-xl border p-3 text-left transition-colors ${
                collection === c.id ? "border-gold bg-gold/[0.08]" : "border-edge bg-panel/60 hover:border-gold-dim"
              }`}
            >
              <div className="font-display text-sm text-gold">{c.title}</div>
              <div className="mt-0.5 text-[0.7rem] leading-snug text-muted">{c.blurb}</div>
              <div className="mt-1 text-[0.65rem] text-faint">{facets?.collections?.[c.id] ?? 0} questions</div>
            </button>
          ))}
        </div>
      )}
      {compact && meta?.collections && (
        <select className="field w-auto" aria-label="Collection" value={collection} onChange={(e) => setCollection(e.target.value)}>
          <option value="">Any collection</option>
          {meta.collections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
      )}

      {error && <Empty title="The pool is closed">{error}</Empty>}
      {!error && (
        <>
          <div className="text-xs text-faint" aria-live="polite">
            {result ? `${result.total} question${result.total === 1 ? "" : "s"}` : "Loading…"}
          </div>
          {result?.questions.length === 0 ? (
            <Empty title="Nothing here yet">
              No question matches that. Try fewer filters
              {sort === "rare" ? ", or another sort: every question here has already been used somewhere" : ""}.{" "}
              <button className="text-gold underline" onClick={reset}>
                Clear filters
              </button>
            </Empty>
          ) : (
            <ul className={`grid gap-3 ${compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4"}`}>
              {result ? (
                result.questions.map((qq) => (
                  <QuestionCard
                    key={qq.id}
                    q={qq}
                    onOpen={(x) => setOpen(x.id)}
                    onPick={onPick}
                    picked={picked?.has(qq.id)}
                    taken={taken?.has(qq.id)}
                  />
                ))
              ) : (
                <Skeletons />
              )}
            </ul>
          )}
          {result && result.questions.length < result.total && sort !== "random" && (
            <div className="text-center">
              <button className="btn" onClick={() => setPage(page + 1)}>
                Show more
              </button>
            </div>
          )}
        </>
      )}

      {open && <QuestionDetail id={open} meta={meta} onClose={() => setOpen(null)} action={detailAction} />}
    </div>
  )
}
