import { useEffect, useMemo, useState } from "react"
import { addPoolQuestions, poolIdsOf } from "../../lib/board"
import { getRelayOrigin } from "../../lib/mediaUrl"
import { putBoard } from "../../lib/net"
import { PoolBrowser } from "../community/PoolBrowser"
import { Modal, api, formatDate, useMeta } from "../community/shared"

/**
 * Add from Question Pool. Picks are held here until "Add", so closing the
 * dialog leaves the board exactly as it was.
 */
export function PoolPicker({ board, roundIndex, onAdd, onClose }) {
  const meta = useMeta()
  const round = board.rounds[roundIndex]
  const taken = useMemo(() => poolIdsOf(board), [board])
  /** id -> question, in the order picked. Edits made here go onto the board, the pool keeps the original. */
  const [picked, setPicked] = useState(new Map())
  const [target, setTarget] = useState(() => {
    const i = round.categories.findIndex((c) => c.clues.some((cl) => !cl.prompt.trim() && !cl.media))
    return i < 0 ? "new" : String(i)
  })
  const [newTitle, setNewTitle] = useState("")
  const [result, setResult] = useState(null)

  const toggle = (q) =>
    setPicked((m) => {
      const next = new Map(m)
      next.has(q.id) ? next.delete(q.id) : next.set(q.id, { id: q.id, prompt: q.prompt, answer: q.answer })
      return next
    })
  const edit = (id, p) => setPicked((m) => new Map(m).set(id, { ...m.get(id), ...p }))

  const free = target === "new" ? round.values.length : round.categories[Number(target)]?.clues.filter((cl) => !cl.prompt.trim() && !cl.media).length ?? 0
  const add = () => {
    const out = addPoolQuestions(board, roundIndex, target === "new" ? null : Number(target), [...picked.values()], newTitle.trim())
    onAdd(out.board)
    setResult(out)
    const left = [...picked.values()].slice(out.added + out.skipped)
    setPicked(new Map(left.map((q) => [q.id, q])))
    if (target === "new") setTarget(String(out.board.rounds[roundIndex].categories.length - 1))
  }

  return (
    <Modal title="Add from Question Pool" onClose={onClose} wide>
      <div className="space-y-4">
        <PoolBrowser
          meta={meta}
          compact
          onPick={toggle}
          picked={picked}
          taken={taken}
          detailAction={(q) =>
            taken.has(q.id) ? (
              <span className="text-xs text-faint">Already on this board</span>
            ) : (
              <button className="btn btn-gold py-1.5 text-xs" onClick={() => toggle(q)}>
                {picked.has(q.id) ? "Unselect" : "Select"}
              </button>
            )
          }
        />
      </div>

      <div className="sticky bottom-0 z-20 mt-4 space-y-3 border-t border-edge bg-panel pt-3">
        {picked.size > 0 && (
          <details className="rounded-lg border border-edge" open={picked.size <= 3}>
            <summary className="cursor-pointer px-3 py-2 text-xs text-muted">
              {picked.size} selected. Edit before adding (the pool keeps the original).
            </summary>
            <ul className="max-h-56 space-y-2 overflow-y-auto px-3 pb-3">
              {[...picked.values()].map((q) => (
                <li key={q.id} className="grid gap-1.5 sm:grid-cols-[1fr_200px_auto]">
                  <input className="field text-xs" aria-label="Question" value={q.prompt} onChange={(e) => edit(q.id, { prompt: e.target.value })} />
                  <input className="field text-xs" aria-label="Answer" value={q.answer} onChange={(e) => edit(q.id, { answer: e.target.value })} />
                  <button className="btn px-2 py-1 text-xs" aria-label="Remove from selection" onClick={() => toggle(q)}>
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <label>
            <span className="label mb-1 block">Into {round.name}</span>
            <select className="field w-auto" value={target} onChange={(e) => setTarget(e.target.value)}>
              {round.categories.map((c, i) => (
                <option key={c.id} value={i}>
                  {c.title || `Category ${i + 1}`} ({c.clues.filter((cl) => !cl.prompt.trim() && !cl.media).length} empty)
                </option>
              ))}
              <option value="new">+ New category</option>
            </select>
          </label>
          {target === "new" && (
            <label>
              <span className="label mb-1 block">Category title</span>
              <input className="field w-48" maxLength={60} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="e.g. Sounds Fake" />
            </label>
          )}
          <span className="text-xs text-faint">{free} empty tile{free === 1 ? "" : "s"}</span>
          <button className="btn btn-gold ml-auto py-2" disabled={!picked.size || !free} onClick={add}>
            Add {picked.size || ""} to board
          </button>
        </div>
        {result && (
          <div className="text-xs text-muted" aria-live="polite">
            Added {result.added}.{result.skipped ? ` ${result.skipped} already on the board.` : ""}
            {result.overflow ? ` ${result.overflow} did not fit and are still selected: pick another category.` : ""}
          </div>
        )}
      </div>
    </Modal>
  )
}

/**
 * Publish to Community Boards. Nothing goes public until the owner ticks the
 * permission box and presses the button; the autosaved board is never public.
 */
export function PublishDialog({ board, setBoard, onClose }) {
  const meta = useMeta()
  const [state, setState] = useState(null)
  const [error, setError] = useState(null)
  const [form, setForm] = useState({ description: "", credit: "", eventType: "", tags: "", categoryMap: {} })
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    // The relay publishes what it has saved, so make sure that is this.
    const failed = await putBoard(getRelayOrigin(), board)
    if (failed) return setError(failed)
    const r = await api(`/boards/${encodeURIComponent(board.id)}/publish`)
    if (!r.ok) return setError(r.status === 503 ? "Publishing needs this server to run on Postgres." : r.error ?? "Could not load.")
    setState(r)
    const m = r.meta ?? {}
    setForm({ description: m.description ?? "", credit: m.credit ?? "", eventType: m.eventType ?? "", tags: (m.tags ?? []).join(", "), categoryMap: m.categoryMap ?? {} })
  }
  useEffect(() => {
    load()
  }, [])

  const set = (p) => setForm((f) => ({ ...f, ...p }))
  const isPublic = state?.visibility === "public"
  const columns = board.rounds.flatMap((r) => r.categories.map((c) => ({ ...c, round: r.name })))
  const written = (c) => c.clues.filter((cl) => cl.prompt.trim() || cl.media)
  const media = columns.reduce((n, c) => n + c.clues.filter((cl) => cl.media || cl.answerMedia).length, 0)
  const untitled = !board.title.trim() || board.title === "Untitled Game"

  const publish = async () => {
    setBusy(true)
    setError(null)
    const failed = await putBoard(getRelayOrigin(), board)
    const r = failed
      ? { ok: false, error: failed }
      : await api(`/boards/${encodeURIComponent(board.id)}/publish`, { method: "PUT", body: { confirm: true, meta: { ...form, tags: form.tags.split(",") } } })
    setBusy(false)
    if (!r.ok) return setError(r.error ?? "Could not publish.")
    setState(r.state)
    setConfirm(false)
  }
  const unpublish = async () => {
    if (!window.confirm("Unpublish this board? It leaves the Community Boards library and its public link stops working.")) return
    setBusy(true)
    const r = await api(`/boards/${encodeURIComponent(board.id)}/publish`, { method: "DELETE" })
    setBusy(false)
    if (r.ok) load()
    else setError(r.error ?? "Could not unpublish.")
  }
  const link = state?.publicId && `${location.origin}/community?b=${state.publicId}`

  return (
    <Modal title={isPublic ? "Public board" : "Publish to Community Boards"} onClose={onClose}>
      {!state && !error && <div className="h-40 animate-pulse rounded-xl bg-panel-2" />}
      {error && <div className="mb-3 rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad">{error}</div>}
      {state && (
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-xs">
            <span className={`h-2 w-2 rounded-full ${isPublic ? "bg-good" : "bg-faint"}`} />
            <span className="text-ink">{isPublic ? "Public" : "Private"}</span>
            <span className="text-faint">
              {isPublic
                ? `since ${formatDate(state.publishedAt)}, last updated ${formatDate(state.updatedAt)} · ${state.plays} plays`
                : "Only you can see it. Nothing is shared until you publish."}
            </span>
          </div>
          {state.modStatus !== "published" && isPublic && (
            <div className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad">
              A moderator has {state.modStatus === "archived" ? "taken this board down" : "hidden this board while reports are checked"}.
            </div>
          )}
          {link && (
            <div className="flex items-center gap-2">
              <a className="min-w-0 flex-1 truncate rounded-lg border border-gold-deep/50 bg-black/40 px-3 py-2 text-xs text-gold" href={link} target="_blank" rel="noopener">
                {link}
              </a>
              <button className="btn py-1.5 text-xs" onClick={() => navigator.clipboard?.writeText(link)}>
                Copy
              </button>
            </div>
          )}

          <label className="block">
            <span className="label mb-1 block">1 · Title</span>
            <input className="field font-display" maxLength={80} value={board.title} onChange={(e) => setBoard({ ...board, title: e.target.value })} />
          </label>
          <label className="block">
            <span className="label mb-1 block">2 · Description</span>
            <textarea className="field min-h-20" maxLength={600} value={form.description} onChange={(e) => set({ description: e.target.value })} placeholder="What kind of night is it for?" />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="label mb-1 block">Shown as author (optional)</span>
              <input className="field" maxLength={60} value={form.credit} onChange={(e) => set({ credit: e.target.value })} placeholder="A NOGGIN’ host" />
            </label>
            <label className="block">
              <span className="label mb-1 block">Event type</span>
              <select className="field" value={form.eventType} onChange={(e) => set({ eventType: e.target.value })}>
                <option value="">Not set</option>
                {(meta?.eventTypes ?? []).map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="block">
            <span className="label mb-1 block">3 · Tags, separated by commas</span>
            <input className="field" value={form.tags} onChange={(e) => set({ tags: e.target.value })} placeholder="90s, films, office party" />
          </label>
          <div>
            <span className="label mb-1 block">Pool category for each column</span>
            <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
              {columns.map((c) => (
                <div key={c.id} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate text-ink">
                    {c.title || "Untitled"} <span className="text-faint">· {c.round}</span>
                  </span>
                  <select className="field w-48 py-1 text-xs" value={form.categoryMap[c.id] ?? ""} onChange={(e) => set({ categoryMap: { ...form.categoryMap, [c.id]: e.target.value } })}>
                    <option value="">Guess from the title</option>
                    {(meta?.categories ?? []).map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-edge bg-black/30 p-3 text-xs leading-relaxed text-muted">
            <div className="label mb-1">What becomes public</div>
            The title, description, tags and author name above, and every round, category, question and answer on this board
            ({columns.reduce((n, c) => n + written(c).length, 0)} written tiles
            {board.final?.enabled ? ", the final" : ""}
            {board.survey?.enabled ? ", the survey" : ""}). Text questions also join the Question Pool, where anyone can reuse them.
            {media > 0 && ` ${media} picture or sound clue${media === 1 ? " is" : "s are"} shown on the board page but kept out of the pool.`} Your email, your other boards
            and your games are never shown. Later edits stay private until you press Update.
          </div>

          <label className="flex items-start gap-2 text-xs text-ink">
            <input type="checkbox" className="mt-0.5 accent-gold" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
            <span>4 · I wrote this board or have permission to publish everything on it, and I agree to it being public.</span>
          </label>
          {untitled && <div className="text-xs text-bad">Give the board a title first.</div>}

          <div className="flex flex-wrap gap-2 border-t border-edge pt-3">
            <button className="btn btn-gold py-2" disabled={!confirm || busy || untitled || state.modStatus === "archived"} onClick={publish}>
              {busy ? "Working…" : isPublic ? "5 · Update public board" : "5 · Publish"}
            </button>
            {isPublic && (
              <button className="btn btn-bad py-2" disabled={busy} onClick={unpublish}>
                Unpublish
              </button>
            )}
            <button className="btn ml-auto py-2" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
