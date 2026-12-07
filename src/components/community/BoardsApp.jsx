import { useEffect, useState } from "react"
import { useAuth } from "../../lib/useAuth"
import { Backdrop } from "../ui/Backdrop"
import { Chip, Difficulty, Empty, QuestionDetail, ReportButton, SiteNav, Skeletons, api, formatDate, useDebounced, useMeta } from "./shared"

const SORTS = [
  ["recent", "Recently published"],
  ["played", "Most played"],
  ["week", "Popular this week"],
  ["rated", "Highest rated"],
  ["updated", "Recently updated"],
]

/** Community Boards: the directory, or one board when the URL names it. */
export function BoardsApp() {
  const meta = useMeta()
  const auth = useAuth()
  const [publicId, setPublicId] = useState(() => new URLSearchParams(location.search).get("b"))

  useEffect(() => {
    const pop = () => setPublicId(new URLSearchParams(location.search).get("b"))
    window.addEventListener("popstate", pop)
    return () => window.removeEventListener("popstate", pop)
  }, [])
  const go = (id) => {
    history.pushState(null, "", id ? `/community?b=${encodeURIComponent(id)}` : "/community")
    setPublicId(id)
    window.scrollTo(0, 0)
  }

  return (
    <div className="relative min-h-dvh">
      <Backdrop veins={5} glow={3} />
      <main className="relative z-10 mx-auto w-full max-w-[1600px] px-4 py-5 sm:px-8">
        <SiteNav here="community" />
        {publicId ? <BoardPage key={publicId} publicId={publicId} meta={meta} auth={auth} go={go} /> : <Directory meta={meta} auth={auth} go={go} />}
      </main>
    </div>
  )
}

function Directory({ meta, auth, go }) {
  const [text, setText] = useState("")
  const [sort, setSort] = useState("recent")
  const [category, setCategory] = useState("")
  const [difficulty, setDifficulty] = useState("")
  const [size, setSize] = useState("")
  const [event, setEvent] = useState("")
  const [saved, setSaved] = useState(false)
  const [page, setPage] = useState(1)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  const q = useDebounced(text.trim())
  const key = JSON.stringify({ q, sort, category, difficulty, size, event, saved })
  useEffect(() => setPage(1), [key])

  useEffect(() => {
    let live = true
    if (page === 1) setResult(null)
    const params = new URLSearchParams(Object.entries({ q, sort, category, difficulty, size, event, page }).filter(([, v]) => v))
    api(saved ? "/api/community/saved" : `/api/community/boards?${params}`).then((r) => {
      if (!live) return
      if (!r.ok) return setError(r.status === 503 ? "Community Boards need this server to run on Postgres." : r.error ?? "Could not load boards.")
      setError(null)
      const out = saved ? { boards: r.boards, total: r.boards.length } : r
      setResult((prev) => (page > 1 && prev ? { ...out, boards: [...prev.boards, ...out.boards] } : out))
    })
    return () => {
      live = false
    }
  }, [key, page])

  return (
    <>
      <header className="mb-5 mt-8">
        <h1 className="font-display text-3xl text-gold sm:text-4xl">Community Boards</h1>
        <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-muted">
          Whole quiz nights other hosts chose to share. Look through the questions, play one as it is, or copy it and make it yours.
        </p>
      </header>

      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-[220px] flex-1">
            <span className="sr-only">Search boards</span>
            <input className="field py-2.5 pl-9" type="search" placeholder="Search names, descriptions, categories and topics" value={text} onChange={(e) => setText(e.target.value)} />
            <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint">
              ⌕
            </span>
          </label>
          <select className="field w-auto" aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {(meta?.categories ?? []).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <select className="field w-auto" aria-label="Difficulty" value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
            <option value="">Any difficulty</option>
            <option value="1">Mostly easy</option>
            <option value="2">Mixed</option>
            <option value="3">Mostly hard</option>
          </select>
          <select className="field w-auto" aria-label="Number of questions" value={size} onChange={(e) => setSize(e.target.value)}>
            <option value="">Any length</option>
            <option value="small">Up to 15 questions</option>
            <option value="medium">16 to 35 questions</option>
            <option value="large">36 or more</option>
          </select>
          <select className="field w-auto" aria-label="Event type" value={event} onChange={(e) => setEvent(e.target.value)}>
            <option value="">Any event</option>
            {(meta?.eventTypes ?? []).map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="Sort">
          {SORTS.map(([id, label]) => (
            <Chip key={id} on={!saved && sort === id} onClick={() => (setSaved(false), setSort(id))}>
              {label}
            </Chip>
          ))}
          {auth.user && (
            <Chip on={saved} onClick={() => setSaved(!saved)}>
              ★ Saved
            </Chip>
          )}
        </div>

        {error ? (
          <Empty title="The library is closed">{error}</Empty>
        ) : result?.boards.length === 0 ? (
          <Empty title={saved ? "No saved boards" : "No boards match"}>
            {saved ? "Save a board from its page and it shows up here." : "Nobody has published a board like that yet. Yours could be the first: open one in the builder and press Publish."}
          </Empty>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {result ? result.boards.map((b) => <BoardCard key={b.publicId} b={b} go={go} />) : <Skeletons className="h-52" />}
          </ul>
        )}
        {result && !saved && result.boards.length < result.total && (
          <div className="text-center">
            <button className="btn" onClick={() => setPage(page + 1)}>
              Show more
            </button>
          </div>
        )}
      </div>
    </>
  )
}

function Spread({ stats }) {
  const total = (stats?.easy ?? 0) + (stats?.medium ?? 0) + (stats?.hard ?? 0)
  if (!total) return null
  return (
    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-edge" title={`${stats.easy} easy, ${stats.medium} medium, ${stats.hard} hard`}>
      <span className="bg-good/70" style={{ width: `${(100 * stats.easy) / total}%` }} />
      <span className="bg-gold/80" style={{ width: `${(100 * stats.medium) / total}%` }} />
      <span className="bg-bad/70" style={{ width: `${(100 * stats.hard) / total}%` }} />
    </div>
  )
}

function BoardCard({ b, go }) {
  return (
    <li className="group relative flex flex-col gap-2 rounded-xl border border-edge bg-panel/70 p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-gold-dim/70 hover:bg-panel-2/70">
      <a
        href={`/community?b=${encodeURIComponent(b.publicId)}`}
        onClick={(e) => (e.preventDefault(), go(b.publicId))}
        className="font-display text-lg leading-tight text-ink after:absolute after:inset-0 after:content-[''] group-hover:text-gold"
      >
        {b.title}
      </a>
      <div className="text-[0.7rem] text-faint">
        by {b.author}
        {b.eventType && ` · ${b.eventType}`}
      </div>
      {b.description && <p className="line-clamp-2 text-xs leading-relaxed text-muted">{b.description}</p>}
      <div className="mt-auto space-y-2 pt-1">
        <Spread stats={b.stats} />
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[0.7rem] text-muted">
          <span>{b.questions} questions</span>
          <span>{b.stats?.columns ?? b.categories.length} categories</span>
          {b.stats?.minutes && <span>≈ {b.stats.minutes} min</span>}
          <span>
            {b.plays} play{b.plays === 1 ? "" : "s"}
          </span>
          {b.likes > 0 && <span>♥ {b.likes}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {b.tags.slice(0, 4).map((t) => (
            <span key={t} className="rounded-full bg-panel-2 px-2 py-0.5 text-[0.65rem] text-muted">
              #{t}
            </span>
          ))}
          <span className="ml-auto text-[0.65rem] text-faint" title={`Updated ${formatDate(b.updatedAt)}`}>
            {formatDate(b.publishedAt)}
          </span>
        </div>
      </div>
    </li>
  )
}

function BoardPage({ publicId, meta, auth, go }) {
  const [b, setB] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(null)
  const [note, setNote] = useState(null)
  const [openQ, setOpenQ] = useState(null)

  const load = () => api(`/api/community/boards/${encodeURIComponent(publicId)}`).then((r) => (r.ok ? setB(r.board) : setError(r.error ?? "Not found.")))
  useEffect(() => {
    load()
  }, [publicId])

  const copy = async (as) => {
    setBusy(as)
    const r = await api(`/api/community/boards/${encodeURIComponent(publicId)}/copy`, { method: "POST", body: { as } })
    if (r.ok) location.href = `/host?board=${encodeURIComponent(r.id)}`
    else (setBusy(null), setNote(r.error ?? "Could not copy it."))
  }
  const mark = async (kind, on) => {
    const r = await api(`/api/community/boards/${encodeURIComponent(publicId)}/mark`, { method: "POST", body: { kind, on } })
    if (r.ok) load()
  }
  const share = async () => {
    const url = location.href
    if (navigator.share) return navigator.share({ title: b.title, url }).catch(() => {})
    await navigator.clipboard?.writeText(url)
    setNote("Link copied.")
  }

  if (error)
    return (
      <div className="mt-10">
        <Empty title="This board is not public">
          It may have been unpublished by its author or taken down.{" "}
          <button className="text-gold underline" onClick={() => go(null)}>
            Browse other boards
          </button>
        </Empty>
      </div>
    )
  if (!b) return <div className="mt-10 h-64 animate-pulse rounded-xl bg-panel/60" />

  const board = b.board
  const rounds = board.rounds ?? []
  return (
    <article className="mt-6 space-y-6">
      <button className="text-xs text-faint hover:text-gold" onClick={() => go(null)}>
        ← All community boards
      </button>
      <header className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div>
          <h1 className="font-display text-3xl leading-tight text-gold sm:text-4xl">{b.title}</h1>
          <div className="mt-1 text-xs text-muted">
            by <span className="text-ink">{b.author}</span>
            {b.eventType && ` · ${b.eventType}`} · published {formatDate(b.publishedAt)}
            {b.updatedAt !== b.publishedAt && `, updated ${formatDate(b.updatedAt)}`}
          </div>
          {b.description && <p className="mt-3 max-w-[70ch] whitespace-pre-line text-sm leading-relaxed text-muted">{b.description}</p>}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {b.categories.map((c) => (
              <span key={c} className="rounded-full border border-gold-dim/60 px-2 py-0.5 text-[0.7rem] text-gold">
                {c}
              </span>
            ))}
            {b.tags.map((t) => (
              <span key={t} className="rounded-full bg-panel-2 px-2 py-0.5 text-[0.7rem] text-muted">
                #{t}
              </span>
            ))}
          </div>
        </div>
        <aside className="panel space-y-3 p-4">
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <Stat k="Questions" v={b.questions} />
            <Stat k="Rounds" v={b.stats?.rounds} />
            <Stat k="About" v={b.stats?.minutes ? `${b.stats.minutes} min` : "?"} />
            <Stat k="Played" v={`${b.plays} time${b.plays === 1 ? "" : "s"}`} />
          </dl>
          <Spread stats={b.stats} />
          <div className="text-[0.7rem] text-faint">
            {b.stats?.easy ?? 0} easy · {b.stats?.medium ?? 0} medium · {b.stats?.hard ?? 0} hard
          </div>
          {auth.user ? (
            <div className="grid gap-2">
              <button className="btn btn-gold py-2.5" disabled={!!busy} onClick={() => copy("play")}>
                {busy === "play" ? "Setting up…" : "▶ Play this board"}
              </button>
              <button className="btn py-2" disabled={!!busy} onClick={() => copy("template")}>
                {busy === "template" ? "Copying…" : "Use as a starting point"}
              </button>
              <div className="flex gap-2">
                <button className="btn flex-1 py-1.5 text-xs" aria-pressed={b.saved} onClick={() => mark("save", !b.saved)}>
                  {b.saved ? "★ Saved" : "☆ Save"}
                </button>
                <button className="btn flex-1 py-1.5 text-xs" aria-pressed={b.liked} onClick={() => mark("like", !b.liked)}>
                  {b.liked ? "♥" : "♡"} {b.likes}
                </button>
                <button className="btn flex-1 py-1.5 text-xs" onClick={share}>
                  Share
                </button>
              </div>
            </div>
          ) : (
            <div className="grid gap-2">
              <a className="btn btn-gold py-2.5 text-center" href="/host">
                Sign in to play or copy it
              </a>
              <button className="btn py-1.5 text-xs" onClick={share}>
                Share
              </button>
            </div>
          )}
          <p className="text-[0.65rem] leading-relaxed text-faint">Playing or copying makes your own private copy. The author's board is never changed.</p>
          {note && <div className="text-xs text-muted">{note}</div>}
        </aside>
      </header>

      {rounds.map((r) => (
        <section key={r.id} className="space-y-2">
          <h2 className="font-display text-xl text-gold">{r.name}</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
            {r.categories.map((c) => (
              <div key={c.id} className="panel overflow-hidden">
                <div className="border-b border-edge bg-royal/40 px-3 py-2 text-center font-display text-sm uppercase tracking-wide text-ink">{c.title || "Untitled"}</div>
                <ol className="divide-y divide-edge">
                  {c.clues
                    .filter((cl) => cl.prompt?.trim() || cl.media)
                    .map((cl) => (
                      <Clue key={cl.id} cl={cl} onPool={setOpenQ} />
                    ))}
                </ol>
              </div>
            ))}
          </div>
        </section>
      ))}

      {board.final?.enabled && board.final.prompt && (
        <section className="space-y-2">
          <h2 className="font-display text-xl text-gold">Final · {board.final.category}</h2>
          <ol className="panel">
            <Clue cl={{ ...board.final, value: null }} onPool={setOpenQ} />
          </ol>
        </section>
      )}

      {b.related.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-xl text-gold">Related boards</h2>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {b.related.map((x) => (
              <BoardCard key={x.publicId} b={x} go={go} />
            ))}
          </ul>
        </section>
      )}

      <footer className="border-t border-edge pt-4">
        <ReportButton kind="board" id={publicId} reasons={meta?.reasons} />
      </footer>
      {openQ && <QuestionDetail id={openQ} meta={meta} onClose={() => setOpenQ(null)} />}
    </article>
  )
}

const Stat = ({ k, v }) => (
  <div>
    <dt className="label">{k}</dt>
    <dd className="text-sm text-ink">{v}</dd>
  </div>
)

/** One tile: the question always, the answer on request. */
function Clue({ cl, onPool }) {
  const [shown, setShown] = useState(false)
  return (
    <li className="space-y-1 px-3 py-2.5 text-xs">
      <div className="flex items-baseline gap-2">
        {cl.value != null && <span className="shrink-0 font-display text-gold">{cl.value}</span>}
        <span className="leading-snug text-ink">{cl.prompt || (cl.media ? "(picture or sound clue)" : "")}</span>
      </div>
      <div className="flex items-center gap-2">
        <button className="text-[0.7rem] text-faint hover:text-gold" aria-expanded={shown} onClick={() => setShown(!shown)}>
          {shown ? "Hide answer" : "Show answer"}
        </button>
        {cl.poolId && (
          <button className="ml-auto text-[0.65rem] text-faint hover:text-gold" onClick={() => onPool(cl.poolId)}>
            in the pool ↗
          </button>
        )}
      </div>
      {shown && <div className="text-gold">{cl.answer || "(no written answer)"}</div>}
    </li>
  )
}
