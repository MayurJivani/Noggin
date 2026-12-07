import { useEffect, useState } from "react"
import { useAuth } from "../../lib/useAuth"
import { Difficulty, Empty, Trust, api, formatDate, useMeta } from "./shared"

const ACTIONS = {
  question: [
    ["published", "Approve", "btn-good"],
    ["rejected", "Reject", "btn-bad"],
    ["archived", "Archive", ""],
  ],
  board: [
    ["published", "Restore", "btn-good"],
    ["archived", "Take down", "btn-bad"],
  ],
}

/** Review queue for the admin. The relay refuses every call from anyone else. */
export function ModApp() {
  const auth = useAuth()
  const meta = useMeta()
  const [data, setData] = useState(null)
  const [log, setLog] = useState([])
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [ran, setRan] = useState(null)

  const load = async () => {
    const r = await api("/api/mod/queue")
    if (!r.ok) return setError(r.status === 403 ? null : r.error ?? "Could not load the queue.")
    setData(r)
    setLog((await api("/api/mod/log")).log ?? [])
  }
  useEffect(() => {
    if (auth.user) load()
  }, [auth.user])

  if (!auth.user || (!data && !error)) return null

  const act = async (kind, id, to) => {
    const note = to === "published" ? "" : (window.prompt("Note for the log (optional)") ?? "")
    const r = await api("/api/mod/action", { method: "POST", body: { kind, id, to, note } })
    if (!r.ok) setError(r.error)
    load()
  }
  const discover = async () => {
    setBusy(true)
    const r = await api("/api/mod/discover", { method: "POST" })
    setBusy(false)
    setRan(r.ok ? r.result : { error: r.error })
    load()
  }
  const reasons = meta?.reasons ?? {}
  const reportsFor = (kind, id) => data.reports.filter((r) => r.kind === kind && r.targetId === id)

  return (
    <div className="panel relative z-10 mx-auto mt-6 w-full max-w-4xl space-y-6 p-5">
      <div className="flex items-center gap-3">
        <h2 className="font-display text-xl text-gold">Moderation</h2>
        <button className="btn ml-auto py-1.5 text-xs" disabled={busy} onClick={discover}>
          {busy ? "Discovering…" : "Run discovery now"}
        </button>
      </div>
      {error && <div className="text-xs text-bad">{error}</div>}
      {ran && (
        <div className="text-xs text-muted">
          {ran.error ?? `${ran.status}: ${ran.added} added, ${ran.duplicates} duplicates, ${ran.rejected} rejected, ${ran.errors.length} source errors.`}
        </div>
      )}

      <section className="space-y-2">
        <h3 className="label">Questions waiting ({data.questions.length})</h3>
        {data.questions.length === 0 && <Empty title="Queue is clear">Nothing pending or flagged.</Empty>}
        <ul className="space-y-2">
          {data.questions.map((q) => (
            <li key={q.id} className="space-y-2 rounded-lg border border-edge p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className={q.status === "flagged" ? "text-bad" : "text-gold"}>{q.status}</span>
                <span className="label">{q.category}</span>
                <Difficulty level={q.difficulty} />
                <Trust level={q.verification} />
                <span className="text-faint">
                  {q.origin} · {formatDate(q.createdAt)} · {q.uses} uses
                </span>
              </div>
              <div className="text-sm text-ink">{q.prompt}</div>
              <div className="text-sm text-gold">{q.answer}</div>
              {q.sources.map((s, i) => (
                <a key={i} className="block text-xs text-muted underline" href={s.url} target="_blank" rel="noopener noreferrer nofollow">
                  {s.title} · {s.license}
                </a>
              ))}
              {q.similarTo && data.originals[q.similarTo] && (
                <div className="rounded border border-edge bg-black/30 px-2 py-1.5 text-xs text-muted">
                  Similar to: {data.originals[q.similarTo].prompt} <span className="text-gold">({data.originals[q.similarTo].answer})</span>
                </div>
              )}
              {reportsFor("question", q.id).map((r) => (
                <div key={r.id} className="text-xs text-bad">
                  {reasons[r.reason] ?? r.reason}
                  {r.note && <span className="text-muted">: {r.note}</span>}
                </div>
              ))}
              <div className="flex gap-2">
                {ACTIONS.question.map(([to, label, skin]) => (
                  <button key={to} className={`btn py-1 text-xs ${skin}`} onClick={() => act("question", q.id, to)}>
                    {label}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="label">Boards with reports or holds ({data.boards.length})</h3>
        <ul className="space-y-2">
          {data.boards.map((b) => (
            <li key={b.publicId} className="space-y-1.5 rounded-lg border border-edge p-3 text-xs">
              <div className="flex items-center gap-2">
                <a className="text-sm text-ink underline" href={`/community?b=${b.publicId}`} target="_blank" rel="noopener">
                  {b.title}
                </a>
                <span className={b.modStatus === "published" ? "text-good" : "text-bad"}>{b.modStatus}</span>
              </div>
              {reportsFor("board", b.publicId).map((r) => (
                <div key={r.id} className="text-bad">
                  {reasons[r.reason] ?? r.reason}
                  {r.note && <span className="text-muted">: {r.note}</span>}
                </div>
              ))}
              <div className="flex gap-2">
                {ACTIONS.board.map(([to, label, skin]) => (
                  <button key={to} className={`btn py-1 text-xs ${skin}`} onClick={() => act("board", b.publicId, to)}>
                    {label}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <div>
          <h3 className="label mb-1">Discovery runs</h3>
          <ul className="space-y-1 text-xs text-muted">
            {data.runs.map((r) => (
              <li key={r.id}>
                {formatDate(r.started_at)} · <span className={r.status === "failed" ? "text-bad" : "text-ink"}>{r.status}</span> · +{r.added}, {r.duplicates} dup, {r.rejected} rejected
                {r.errors.length > 0 && ` · ${r.errors.length} errors`}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="label mb-1">Moderation history</h3>
          <ul className="max-h-48 space-y-1 overflow-y-auto text-xs text-muted">
            {log.map((l) => (
              <li key={l.id}>
                {formatDate(l.at)} · {l.kind} {l.targetId.slice(0, 10)} · {l.from} → {l.to} {l.note && `· ${l.note}`}
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  )
}
