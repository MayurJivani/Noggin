import { useEffect, useState } from "react"
import { MotionConfig, motion } from "motion/react"
import { getRelayOrigin } from "../../lib/mediaUrl"
import { isLoopbackPage } from "../../lib/net"
import { Avatar } from "../ui/Avatar"
import { Backdrop } from "../ui/Backdrop"
import { Brand, BrandMark } from "../ui/Brand"
import { VeinLine } from "../ui/Vein"
import { useAuth } from "../../lib/useAuth"

/**
 * The front door.
 *
 * Three people arrive at this URL wanting three different things: the host
 * wants their desk, whoever is at the projector wants the big screen, and
 * everyone else wants to type four letters and start playing. Guessing wrong
 * for any of them costs the whole room a minute, so it asks rather than
 * assumes — and puts the unfinished games right underneath.
 */
export function HomeApp() {
  const auth = useAuth()
  const [rooms, setRooms] = useState([])
  const [live, setLive] = useState([])
  const [boards, setBoards] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [offline, setOffline] = useState(false)

  useEffect(() => {
    // Saved games and boards belong to an account. Signed out there is nothing
    // to fetch, and asking anyway would just be a pair of 401s on every tick.
    if (!auth.user) {
      setRooms([])
      setLive([])
      setBoards([])
      setLoaded(auth.ready)
      return
    }
    let cancelled = false
    const load = async () => {
      try {
        const [r, b] = await Promise.all([
          fetch(`${getRelayOrigin()}/rooms`, { credentials: "include" }).then((x) => x.json()),
          fetch(`${getRelayOrigin()}/boards`, { credentials: "include" }).then((x) => x.json()),
        ])
        if (cancelled) return
        setRooms(r.rooms ?? [])
        setLive(r.live ?? [])
        setBoards(b.boards ?? [])
        setOffline(false)
      } catch {
        if (!cancelled) setOffline(true)
      } finally {
        if (!cancelled) setLoaded(true)
      }
    }
    load()
    const id = setInterval(load, 8000)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [auth.user, auth.ready])

  const liveCodes = new Set(live.map((l) => l.code))
  const orphanLive = live.filter((l) => !rooms.some((r) => r.code === l.code))
  const hasRooms = rooms.length > 0 || orphanLive.length > 0

  return (
    <MotionConfig reducedMotion="user">
    <div className="relative min-h-dvh">
      <Backdrop veins={8} glow={4} />

      <main className="relative z-10 mx-auto w-full max-w-[min(94vw,max(72rem,76vw))] px-5 pb-16 sm:px-8">
        <nav aria-label="Main" className="flex items-center gap-4 py-5 text-sm">
          <a href="/" aria-current="page" aria-label="NOGGIN’ home" className="hidden text-xl sm:inline">
            <BrandMark />
          </a>
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            <a href="/pool" className="hidden rounded-lg px-3 py-2 text-muted transition-colors hover:text-ink sm:inline-block">
              Question Pool
            </a>
            <a href="/community" className="rounded-lg px-3 py-2 text-muted transition-colors hover:text-ink">
              Community Boards
            </a>
            {auth.ready &&
              (auth.user ? (
                <button className="rounded-lg px-3 py-2 text-faint transition-colors hover:text-bad" onClick={auth.logout} title={`Signed in as ${auth.user.name}`}>
                  Sign out
                </button>
              ) : (
                <>
                  <a href="/auth/club/start" className="hidden rounded-lg px-3 py-2 text-faint transition-colors hover:text-ink sm:inline-block">
                    Sign in with Futile Club
                  </a>
                  <a href="/host" className="rounded-lg px-3 py-2 text-muted transition-colors hover:text-ink">
                    Sign in
                  </a>
                </>
              ))}
          </div>
        </nav>

        {/* Hero: what it is on the left, with the two actions that matter; the
            room it is played in on the right. */}
        <section className="grid items-center gap-10 pt-6 pb-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-14 lg:pt-14 lg:pb-20">
          <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.25, 1, 0.5, 1] }}>
            {/* One fluid size: the ring is drawn in `em`, so the whole wordmark
                tracks the viewport rather than sitting at a fixed 96px in the
                middle of a 4K panel. */}
            <Brand size="clamp(3.5rem, 8vw, 9rem)" />
            <h1 className="mt-5 max-w-[18ch] font-display text-[clamp(1.6rem,3vw,2.6rem)] leading-[1.1] text-ink">
              The quiz show for your living room.
            </h1>
            <p className="mt-4 max-w-[46ch] text-base leading-relaxed text-muted">
              Write a board, put it on the TV, and everyone buzzes in from their own phone. No app to install. Players only need the four-letter code.
            </p>

            <JoinForm />

            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <a href="/host" className="btn btn-gold px-5 py-2.5 text-sm">
                {auth.user ? "Host a game" : "Sign in to host"}
              </a>
              <a href="/display" className="text-muted underline-offset-4 transition-colors hover:text-gold hover:underline">
                This is the TV: open the big screen
              </a>
            </div>
          </motion.div>

          <motion.div
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.6, delay: 0.1, ease: [0.25, 1, 0.5, 1] }}
          >
            <LivingRoom />
          </motion.div>
        </section>

        <Formats />

        {(offline || isLoopbackPage()) && (
          <div className="mt-4 space-y-2">
            {offline && (
              <Notice tone="bad">
                Can't reach the relay on port 4332. Is <code className="font-body text-ink">npm run dev</code> still running?
              </Notice>
            )}
            {isLoopbackPage() && (
              <Notice tone="warn">
                You're on <b className="text-gold">localhost</b> — phones can't reach that. Open this page on the machine's LAN address before
                handing out the code.
              </Notice>
            )}
          </div>
        )}

        {auth.user && loaded && hasRooms && (
          <Section title="Your games" action={<a className="btn py-1 text-xs" href="/host?new=1">+ New game</a>}>
            <ul className="grid gap-2.5 sm:grid-cols-2 2xl:grid-cols-3">
              {orphanLive.map((l) => (
                <RoomRow
                  key={l.code}
                  room={{ ...l, players: [], progress: null }}
                  live
                  onGone={() => setLive((ls) => ls.filter((x) => x.code !== l.code))}
                />
              ))}
              {rooms.map((r) => (
                <RoomRow key={r.code} room={r} live={liveCodes.has(r.code)} onGone={() => setRooms((rs) => rs.filter((x) => x.code !== r.code))} />
              ))}
            </ul>
          </Section>
        )}

        {auth.user && loaded && boards.length > 0 && (
          <Section title="Boards you've written">
            <ul className="flex flex-wrap gap-2">
              {boards.slice(0, 12).map((b) => (
                <li key={b.id}>
                  <a
                    href={`/host?board=${encodeURIComponent(b.id)}`}
                    className="flex items-center gap-2 rounded-lg border border-edge bg-panel-2/60 px-3 py-2 text-xs transition-colors hover:border-gold-dim hover:bg-panel-2"
                  >
                    <span className="max-w-[14rem] truncate text-ink">{b.title}</span>
                    <span className="shrink-0 rounded bg-black/40 px-1.5 py-px text-[0.7rem] text-faint">{b.clues}</span>
                  </a>
                </li>
              ))}
            </ul>
          </Section>
        )}

        <footer className="mt-16 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-edge pt-6 text-xs text-faint">
          <BrandMark className="text-sm" />
          <span>Runs in the browser. Nothing to install.</span>
          <a className="transition-colors hover:text-gold" href="/control">
            Remote controller →
          </a>
          <a className="transition-colors hover:text-gold sm:hidden" href="/pool">
            Question Pool →
          </a>
        </footer>
      </main>
    </div>
    </MotionConfig>
  )
}

/**
 * The hero join: the fastest path in the whole product. Four characters and
 * Enter, straight to /play with the code filled, where only a name is left.
 */
function JoinForm() {
  const [code, setCode] = useState("")
  const ready = code.trim().length >= 3
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) location.href = `/play?code=${encodeURIComponent(code.trim())}`
      }}
      className="mt-8 flex max-w-md items-stretch gap-2 rounded-[var(--radius-card)] border border-edge-strong bg-panel/80 p-2 shadow-[inset_0_1px_0_rgba(242,201,107,0.08)] transition-colors focus-within:border-gold-deep"
    >
      <label className="sr-only" htmlFor="home-code">
        Room code
      </label>
      {/* `w-0 flex-1` rather than the field's default full width: otherwise the
          input refuses to shrink and pushes the button out past the edge. */}
      <input
        id="home-code"
        className="w-0 min-w-0 flex-1 bg-transparent px-3 text-center font-display text-2xl uppercase tracking-[0.3em] text-ink outline-none placeholder:text-faint/80 focus-visible:outline-none"
        maxLength={4}
        inputMode="text"
        autoCapitalize="characters"
        autoCorrect="off"
        autoComplete="off"
        placeholder="CODE"
        value={code}
        onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
      />
      <button className="btn btn-gold shrink-0 px-6 text-base" disabled={!ready}>
        Join
      </button>
    </form>
  )
}

/**
 * A drawing of the room the game is played in: the board on a TV, phones in
 * front of it, one of them lit because it got there first. Pure CSS from the
 * same tokens as the real screens, so it never goes stale against them.
 */
function LivingRoom() {
  const cats = ["CAPITALS", "SCIENCE", "MOVIES", "FOOD"]
  return (
    <div className="relative mx-auto w-full max-w-[40rem]">
      <div className="rounded-[var(--radius-sheet)] border border-edge-strong bg-gradient-to-b from-panel-3 to-void p-3 shadow-[0_30px_80px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(242,201,107,0.1)] sm:p-4">
        <div className="mb-2 flex items-center justify-between px-1">
          <BrandMark className="text-[11px]" />
          <span className="font-display text-[10px] tracking-[0.3em] text-gold/80">ROUND 1</span>
          <span className="font-display text-[11px] tracking-[0.2em] brass-sm">QFGE</span>
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {cats.map((c) => (
            <div key={c} className="truncate rounded-md border border-edge bg-panel px-1 py-1.5 text-center font-display text-[clamp(0.45rem,1.1vw,0.7rem)] tracking-wide text-gold">
              {c}
            </div>
          ))}
          {[200, 400, 600].flatMap((v, r) =>
            cats.map((c, i) => {
              const gone = (r === 0 && i === 1) || (r === 1 && i === 3)
              return (
                <div key={`${c}${v}`} className="flex aspect-[16/10] items-center justify-center rounded-md border border-edge bg-gradient-to-b from-panel-2 to-panel">
                  {!gone && <span className="font-value text-[clamp(0.8rem,2.2vw,1.5rem)] leading-none brass-sm">{v}</span>}
                </div>
              )
            }),
          )}
        </div>
      </div>
      <div className="mx-auto h-3 w-24 rounded-b-xl bg-panel-3" />

      <div className="-mt-1 flex items-end justify-center gap-3 sm:gap-5">
        {[
          { name: "Priya", lit: false, tilt: -8 },
          { name: "Sam", lit: true, tilt: 0 },
          { name: "Jo", lit: false, tilt: 7 },
        ].map((p) => (
          <div
            key={p.name}
            className={`flex w-[22%] max-w-[7.5rem] flex-col items-center gap-2 rounded-[1.1rem] border bg-gradient-to-b from-panel-2 to-void px-2 pb-3 pt-2.5 shadow-xl ${p.lit ? "-translate-y-3 border-live/70 shadow-[0_0_40px_rgba(255,207,61,0.25)]" : "border-edge"}`}
            style={{ transform: `rotate(${p.tilt}deg)${p.lit ? " translateY(-0.75rem)" : ""}` }}
          >
            <div className="flex w-full items-center gap-1.5">
              <Avatar name={p.name} size="1.1rem" />
              <span className="truncate text-[10px] text-muted">{p.name}</span>
            </div>
            <div
              className={`flex aspect-square w-[78%] items-center justify-center rounded-full font-display text-[clamp(0.6rem,1.4vw,0.9rem)] ${p.lit ? "bg-gradient-to-b from-[#fbe6b6] via-gold to-gold-deep text-void" : "border border-gold-dim/60 bg-gradient-to-b from-royal to-panel text-muted"}`}
            >
              {p.lit ? "GO" : "BUZZ"}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * What a night is made of. Each round format gets its own composition rather
 * than the same card five times, because each one plays differently: a grid,
 * a bet, a sealed answer, a tally, a duel.
 */
const FORMATS = [
  {
    id: "board",
    name: "The Board",
    kind: "Buzzer trivia",
    blurb: "Categories across, values down. The host opens a tile, the room races to buzz, the fastest answers.",
    meta: ["Up to 8 categories", "Solo or teams"],
    art: (
      <div className="grid grid-cols-3 gap-1">
        {[200, 400, 600, 400, 800, 1000].map((v, i) => (
          <span key={i} className="flex h-8 items-center justify-center rounded border border-edge bg-panel font-value text-sm brass-sm">
            {v}
          </span>
        ))}
      </div>
    ),
  },
  {
    id: "nitro",
    name: "Noggin’ Nitro",
    kind: "Hidden wager",
    blurb: "Hidden under a tile. Whoever finds it bets their own score on a clue nobody else may answer.",
    meta: ["Hidden on the board", "One player bets"],
    art: (
      <div className="flex h-[4.25rem] flex-col items-center justify-center font-display leading-[0.85]">
        <span className="text-2xl brass">NITRO</span>
        <span className="mt-1 font-value text-sm text-live">BET IT ALL</span>
      </div>
    ),
  },
  {
    id: "final",
    name: "The Final",
    kind: "Everyone bets",
    blurb: "One last clue. Every player bets in secret, writes an answer on their phone, then the room turns them over.",
    meta: ["Every player", "Answers typed"],
    art: (
      <div className="flex h-[4.25rem] items-center justify-center gap-2">
        {["?", "?", "✓"].map((m, i) => (
          <span
            key={i}
            className={`flex h-14 w-10 items-center justify-center rounded-md border font-display text-lg ${i === 2 ? "border-good/70 text-good" : "border-gold-dim bg-royal/50 text-gold"}`}
            style={{ transform: `rotate(${(i - 1) * 7}deg)` }}
          >
            {m}
          </span>
        ))}
      </div>
    ),
  },
  {
    id: "survey",
    name: "The Survey",
    kind: "Top answers",
    blurb: "Name the most popular answers to a poll. Hidden answers are worth their share of the vote; a wrong guess is a strike.",
    meta: ["Up to 5 questions", "Top two face off"],
    art: (
      <div className="space-y-1">
        {[
          ["TOWEL", 38],
          ["SUNSCREEN", 24],
          ["", 0],
        ].map(([t, n], i) => (
          <div key={i} className={`flex h-[1.2rem] items-center justify-between rounded px-2 text-[10px] ${t ? "bg-violet/60 text-ink" : "border border-edge bg-panel text-faint"}`}>
            <span className="font-display tracking-wide">{t || `${i + 1}`}</span>
            {n > 0 && <span className="font-value text-gold">{n}</span>}
          </div>
        ))}
      </div>
    ),
  },
  {
    id: "tiebreak",
    name: "Tie-break",
    kind: "Sudden death",
    blurb: "Level at the end? Only the tied players can buzz. First right answer takes it.",
    meta: ["Tied players only", "Automatic"],
    art: (
      <div className="flex h-[4.25rem] items-center justify-center gap-3 font-display">
        <Avatar name="Alex" size="2.25rem" />
        <span className="text-xs tracking-[0.3em] text-bad">VS</span>
        <Avatar name="Robin" size="2.25rem" />
      </div>
    ),
  },
]

function Formats() {
  return (
    <section aria-labelledby="formats-title" className="border-t border-edge pt-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="label">How a night runs</div>
          <h2 id="formats-title" className="mt-2 font-display text-3xl text-ink sm:text-4xl">
            Five rounds, one night
          </h2>
        </div>
        <p className="max-w-[40ch] text-sm leading-relaxed text-muted">
          The host decides which rounds a board has. The board always comes first, the rest follow in order.
        </p>
      </div>
      <ol className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {FORMATS.map((f, i) => (
          <motion.li
            key={f.id}
            initial={{ opacity: 0, y: 18 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, margin: "-60px" }}
            transition={{ duration: 0.45, delay: i * 0.06, ease: [0.25, 1, 0.5, 1] }}
            className="group flex flex-col rounded-[var(--radius-card)] border border-edge bg-gradient-to-b from-panel-2/90 to-panel/80 p-4 transition-[border-color,transform] duration-200 hover:-translate-y-0.5 hover:border-gold-dim"
          >
            <div className="flex items-center justify-between text-[11px] text-faint">
              <span className="font-value text-base text-gold-dim">{String(i + 1).padStart(2, "0")}</span>
              <span className="uppercase tracking-[0.18em]">{f.kind}</span>
            </div>
            <div className="my-4 rounded-[var(--radius-tile)] border border-edge/70 bg-void/60 p-3">{f.art}</div>
            <h3 className="font-display text-xl text-ink">{f.name}</h3>
            <p className="mt-1.5 flex-1 text-[13px] leading-relaxed text-muted">{f.blurb}</p>
            <ul className="mt-3 flex flex-wrap gap-1.5">
              {f.meta.map((m) => (
                <li key={m} className="rounded-full border border-edge px-2 py-0.5 text-[11px] text-faint">
                  {m}
                </li>
              ))}
            </ul>
          </motion.li>
        ))}
      </ol>
    </section>
  )
}

function Section({ title, children, action = null }) {
  return (
    <section className="mt-10 space-y-3.5 2xl:mt-14">
      <div className="flex items-center gap-4">
        <h2 className="shrink-0 font-display text-lg text-gold 2xl:text-2xl">{title}</h2>
        <VeinLine className="hidden min-w-0 flex-1 sm:block" height={12} opacity={0.7} />
        {action}
      </div>
      {children}
    </section>
  )
}

function Notice({ tone, children }) {
  const skin = tone === "bad" ? "border-bad/40 bg-bad/10 text-bad" : "border-gold-dim/40 bg-gold/[0.06] text-muted"
  return <div className={`rounded-xl border px-4 py-3 text-xs leading-relaxed ${skin}`}>{children}</div>
}

function RoomRow({ room, live, onGone }) {
  const [busy, setBusy] = useState(false)
  const players = room.players ?? []
  const top = [...players].sort((a, b) => b.score - a.score).slice(0, 3)
  const pct = room.progress?.total ? Math.round((room.progress.played / room.progress.total) * 100) : null

  const remove = async () => {
    const warning = live ? "It is running right now — everyone in it will be disconnected. " : ""
    if (!confirm(`Delete game ${room.code}? ${warning}Scores go with it. This cannot be undone.`)) return
    setBusy(true)
    await fetch(`${getRelayOrigin()}/rooms/${room.code}`, { method: "DELETE", credentials: "include" }).catch(() => {})
    setBusy(false)
    onGone?.()
  }

  return (
    <li
      className={`relative overflow-hidden rounded-xl border p-3.5 transition-opacity ${
        live ? "border-good/40 bg-good/[0.06]" : "border-edge bg-panel/70"
      } ${busy ? "pointer-events-none opacity-40" : ""}`}
    >
      <div className="flex items-center gap-2">
        <span className="font-display brass-sm text-lg leading-none tracking-[0.18em]">{room.code}</span>
        {live && (
          <span className="shrink-0 rounded-full border border-good/50 px-1.5 py-px text-[0.65rem] uppercase tracking-wider text-good">live</span>
        )}
        <span className="min-w-0 flex-1 truncate text-xs text-ink" title={room.title}>
          {room.title}
        </span>
      </div>

      {pct != null && (
        <div className="mt-2 flex items-center gap-2">
          <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-black/50">
            <div className="h-full rounded-full bg-gradient-to-r from-gold-deep to-gold" style={{ width: `${pct}%` }} />
          </div>
          <span className="shrink-0 text-[0.7rem] tabular-nums text-faint">
            {room.progress.played}/{room.progress.total}
          </span>
        </div>
      )}

      {top.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
          {top.map((p) => (
            <span key={p.name} className="truncate">
              {p.name} <span className="font-value text-gold">{p.score}</span>
            </span>
          ))}
          {players.length > top.length && <span className="text-faint">+{players.length - top.length} more</span>}
        </div>
      )}

      <div className="mt-3 flex gap-1.5">
        <a className="btn btn-gold min-w-0 flex-1 truncate py-1.5 text-center text-xs" href={`/host?code=${room.code}`}>
          {live ? "Rejoin as host" : "Resume"}
        </a>
        <a className="btn shrink-0 px-2.5 py-1.5 text-xs" href={`/display?code=${room.code}`} title="Open the big screen for this room">
          TV
        </a>
        <a className="btn shrink-0 px-2.5 py-1.5 text-xs" href={`/podium?code=${room.code}`} title="Open a podium for every player">
          Podiums
        </a>
        <button
          className="btn shrink-0 px-2.5 py-1.5 text-xs hover:border-bad hover:text-bad"
          onClick={remove}
          title={live ? "End and delete this game" : "Delete this saved game"}
          aria-label={`Delete game ${room.code}`}
        >
          ✕
        </button>
      </div>
    </li>
  )
}
