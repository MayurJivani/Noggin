import { useEffect, useRef, useState } from "react"
import { getRelayOrigin } from "../../lib/mediaUrl"
import { BrandMark } from "../ui/Brand"

/** JSON from the relay, with the status folded in. Never throws. */
export async function api(path, { method = "GET", body } = {}) {
  try {
    const res = await fetch(`${getRelayOrigin()}${path}`, {
      method,
      credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    const j = await res.json().catch(() => ({}))
    return { ...j, ok: res.ok, status: res.status }
  } catch {
    return { ok: false, status: 0, error: "Can't reach the relay." }
  }
}

let metaPromise = null
/** Categories, collections, report reasons and counts. Fetched once a page. */
export function useMeta() {
  const [meta, setMeta] = useState(null)
  useEffect(() => {
    metaPromise ??= api("/api/pool/meta")
    metaPromise.then(setMeta)
  }, [])
  return meta
}

export function SiteNav({ here }) {
  const links = [
    ["play", "/", "Play"],
    ["pool", "/pool", "Question Pool"],
    ["community", "/community", "Community Boards"],
  ]
  return (
    <nav aria-label="Main" className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <a href="/" aria-label="NOGGIN’ home">
        <BrandMark className="text-lg" />
      </a>
      <div className="flex rounded-lg border border-edge p-0.5 text-xs">
        {links.map(([id, href, label]) => (
          <a
            key={id}
            href={href}
            aria-current={here === id ? "page" : undefined}
            className={`rounded-md px-3 py-1.5 transition-colors ${here === id ? "bg-gold/15 text-gold" : "text-muted hover:text-ink"}`}
          >
            {label}
          </a>
        ))}
      </div>
    </nav>
  )
}

const DIFF = ["", "Easy", "Medium", "Hard"]
export function Difficulty({ level }) {
  if (!level) return null
  return (
    <span className="inline-flex items-center gap-1 text-[0.7rem] text-muted" title={`${DIFF[level]} difficulty`}>
      <span aria-hidden className="flex gap-0.5">
        {[1, 2, 3].map((i) => (
          <span key={i} className={`h-1.5 w-1.5 rounded-full ${i <= level ? "bg-gold" : "bg-edge"}`} />
        ))}
      </span>
      {DIFF[level]}
    </span>
  )
}

const TRUST = {
  verified: ["Verified", "border-good/50 text-good", "A moderator checked this question."],
  sourced: ["Sourced", "border-gold-dim text-gold", "Generated from a cited public source and checked automatically."],
  community: ["Community", "border-amethyst/50 text-amethyst", "From a published community board. Not checked by a moderator."],
  unverified: ["Unverified", "border-edge text-faint", "Not checked yet."],
}
export function Trust({ level }) {
  const [label, skin, why] = TRUST[level] ?? TRUST.unverified
  return (
    <span className={`rounded border px-1.5 py-px text-[0.65rem] uppercase tracking-wider ${skin}`} title={why}>
      {label}
    </span>
  )
}

export const usageText = (n) => (n === 0 ? "Not used in any public board" : n === 1 ? "Used in 1 public board" : `Used in ${n} public boards`)

export function Usage({ uses }) {
  return (
    <span className={`text-[0.7rem] ${uses ? "text-muted" : "text-good"}`}>
      <span aria-hidden>{uses ? "◉ " : "○ "}</span>
      {usageText(uses)}
    </span>
  )
}

export function QuestionCard({ q, onOpen, picked, onPick, taken = false }) {
  return (
    <li
      className={`group relative flex flex-col gap-2 rounded-xl border p-3.5 transition-all duration-200 ${
        picked ? "border-gold bg-gold/[0.07]" : "border-edge bg-panel/70 hover:border-gold-dim/70 hover:bg-panel-2/70"
      } ${taken ? "opacity-50" : ""}`}
    >
      <div className="flex items-center gap-2">
        <span className="label truncate">{q.category}</span>
        <span className="ml-auto shrink-0">
          <Trust level={q.verification} />
        </span>
      </div>
      <button className="text-left text-sm leading-snug text-ink after:absolute after:inset-0 after:content-['']" onClick={() => onOpen(q)}>
        {q.prompt}
      </button>
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1">
        <Difficulty level={q.difficulty} />
        <Usage uses={q.uses} />
      </div>
      {onPick && (
        <label className="relative z-10 flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" className="accent-gold" checked={!!picked} disabled={taken} onChange={() => onPick(q)} />
          {taken ? "Already on this board" : picked ? "Selected" : "Select"}
        </label>
      )}
    </li>
  )
}

export function Skeletons({ n = 6, className = "h-32" }) {
  return Array.from({ length: n }, (_, i) => <li key={i} aria-hidden className={`animate-pulse rounded-xl border border-edge bg-panel/60 ${className}`} />)
}

export function Empty({ title, children }) {
  return (
    <div className="rounded-xl border border-dashed border-edge px-5 py-10 text-center">
      <div className="font-display text-lg text-gold">{title}</div>
      <p className="mx-auto mt-1.5 max-w-[46ch] text-xs leading-relaxed text-muted">{children}</p>
    </div>
  )
}

/** A dialog that closes on Escape and on the backdrop, and takes focus when it opens. */
export function Modal({ title, onClose, children, wide = false, z = "z-50" }) {
  const ref = useRef(null)
  useEffect(() => {
    const prev = document.activeElement
    ref.current?.focus()
    const key = (e) => e.key === "Escape" && onClose()
    window.addEventListener("keydown", key)
    return () => {
      window.removeEventListener("keydown", key)
      prev?.focus?.()
    }
  }, [onClose])
  return (
    <div className={`fixed inset-0 ${z} flex items-center justify-center bg-void/80 p-3 backdrop-blur-sm sm:p-4`} onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`panel flex max-h-[90vh] w-full flex-col p-4 outline-none sm:p-5 ${wide ? "max-w-5xl" : "max-w-xl"}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center gap-3">
          <h2 className="font-display text-lg text-gold">{title}</h2>
          <button className="ml-auto text-muted transition-colors hover:text-ink" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  )
}

export function ReportButton({ kind, id, reasons }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState("")
  const [note, setNote] = useState("")
  const [done, setDone] = useState(null)
  if (done) return <span className="text-xs text-muted">{done}</span>
  if (!open)
    return (
      <button className="text-xs text-faint transition-colors hover:text-bad" onClick={() => setOpen(true)}>
        Report a problem
      </button>
    )
  const send = async (e) => {
    e.preventDefault()
    const r = await api("/api/reports", { method: "POST", body: { kind, id, reason, note } })
    setDone(r.ok ? "Thanks. A moderator will look at it." : r.error ?? "Could not send that.")
  }
  return (
    <form onSubmit={send} className="space-y-2 rounded-lg border border-edge p-3">
      <label className="block">
        <span className="label mb-1 block">What is wrong?</span>
        <select className="field" required value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">Choose…</option>
          {Object.entries(reasons ?? {}).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <textarea className="field min-h-16" maxLength={500} placeholder="Anything that helps (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex gap-2">
        <button className="btn btn-bad py-1.5 text-xs">Send report</button>
        <button type="button" className="btn py-1.5 text-xs" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  )
}

const date = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "")
export { date as formatDate }

/** Everything about one question: the answer, where it came from, and where it is used. */
export function QuestionDetail({ id, meta, onClose, action = null }) {
  const [q, setQ] = useState(null)
  const [error, setError] = useState(null)
  const [showBoards, setShowBoards] = useState(false)
  useEffect(() => {
    api(`/api/pool/questions/${encodeURIComponent(id)}`).then((r) => (r.ok ? setQ(r.question) : setError(r.error ?? "Not found.")))
  }, [id])
  const collections = Object.fromEntries((meta?.collections ?? []).map((c) => [c.id, c.title]))

  return (
    <Modal title="Question" onClose={onClose} z="z-[60]">
      {error && <div className="text-xs text-bad">{error}</div>}
      {!q && !error && <div className="h-40 animate-pulse rounded-xl bg-panel-2" />}
      {q && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="label">{q.category}</span>
            <Difficulty level={q.difficulty} />
            <span className="ml-auto">
              <Trust level={q.verification} />
            </span>
          </div>
          <p className="font-display text-xl leading-snug text-ink">{q.prompt}</p>
          <div className="rounded-xl border border-gold-deep/50 bg-black/40 px-4 py-3">
            <div className="label mb-0.5">Answer</div>
            <div className="text-lg text-gold">{q.answer}</div>
            {q.altAnswers?.length > 0 && <div className="mt-1 text-xs text-muted">Also accept: {q.altAnswers.join(", ")}</div>}
          </div>
          {q.explanation && <p className="text-sm leading-relaxed text-muted">{q.explanation}</p>}

          {(q.tags.length > 0 || q.collections.length > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {q.collections.map((c) => (
                <span key={c} className="rounded-full border border-gold-dim/60 px-2 py-0.5 text-[0.7rem] text-gold">
                  {collections[c] ?? c}
                </span>
              ))}
              {q.tags.map((t) => (
                <span key={t} className="rounded-full bg-panel-2 px-2 py-0.5 text-[0.7rem] text-muted">
                  #{t}
                </span>
              ))}
            </div>
          )}

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <div>
              <dt className="label">Added</dt>
              <dd className="text-ink">{date(q.createdAt)}</dd>
            </div>
            <div>
              <dt className="label">Came from</dt>
              <dd className="text-ink">{q.origin === "discovered" ? "Internet discovery" : "A community board"}</dd>
            </div>
            <div>
              <dt className="label">Played</dt>
              <dd className="text-ink">{q.plays ? `${q.plays} time${q.plays === 1 ? "" : "s"}` : "Not yet"}</dd>
            </div>
            <div>
              <dt className="label">Open reports</dt>
              <dd className={q.reports ? "text-bad" : "text-ink"}>{q.reports || "None"}</dd>
            </div>
          </dl>

          {q.sources.length > 0 && (
            <div>
              <div className="label mb-1">Sources</div>
              <ul className="space-y-1 text-xs">
                {q.sources.map((s, i) => (
                  <li key={i}>
                    {s.url ? (
                      <a className="text-gold underline-offset-2 hover:underline" href={s.url} target="_blank" rel="noopener noreferrer nofollow">
                        {s.title || s.url}
                      </a>
                    ) : (
                      s.title
                    )}
                    {s.license && <span className="text-faint"> · {s.license}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <button className="flex items-center gap-2 text-left" onClick={() => setShowBoards(!showBoards)} aria-expanded={showBoards} disabled={!q.boards.length}>
              <Usage uses={q.uses} />
              {q.boards.length > 0 && <span className="text-[0.7rem] text-faint">{showBoards ? "hide" : "show boards"}</span>}
            </button>
            {showBoards && (
              <ul className="mt-2 space-y-1">
                {q.boards.map((b) => (
                  <li key={b.publicId}>
                    <a className="flex items-baseline gap-2 rounded-lg px-2 py-1 text-xs hover:bg-panel-2" href={`/community?b=${encodeURIComponent(b.publicId)}`}>
                      <span className="text-ink">{b.title}</span>
                      <span className="text-faint">by {b.author}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-edge pt-3">
            {action?.(q)}
            <span className="ml-auto">
              <ReportButton kind="question" id={q.id} reasons={meta?.reasons} />
            </span>
          </div>
        </div>
      )}
    </Modal>
  )
}

/** A value that settles after the user stops typing. */
export function useDebounced(value, ms = 250) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

export function Chip({ on, onClick, children, title }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={onClick}
      className={`shrink-0 rounded-full border px-3 py-1 text-xs transition-colors ${on ? "border-gold bg-gold/15 text-gold" : "border-edge text-muted hover:border-gold-dim hover:text-ink"}`}
    >
      {children}
    </button>
  )
}
