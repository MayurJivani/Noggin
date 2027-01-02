import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react"
import { useRoom } from "../../lib/useRoom"
import { useAuth } from "../../lib/useAuth"
import { AuthLoading, SignIn } from "../auth/SignIn"
import { DEFAULT_SETTINGS, makeBoard } from "../../lib/board"
import { readJson, readStore, removeStore, writeJson, writeStore } from "../../lib/storage"
import { getRelayOrigin } from "../../lib/mediaUrl"
import { displayUrl, podiumsUrl, putBoard, scoresUrl, watchUrl } from "../../lib/net"
import { onParty, partyRows } from "../../lib/party"
import { Backdrop } from "../ui/Backdrop"
import { BrandMark } from "../ui/Brand"
import { LastCorrect, Operators } from "../ui/Operators"
import { RoomSwitcher } from "./RoomSwitcher"
import { GameControl } from "./GameControl"

// Split out: a desk reopened mid-game lands on Run and never needs the builder.
const Builder = lazy(() => import("./Builder").then((m) => ({ default: m.Builder })))

const STORAGE = "noggin.host"

/**
 * The host's dashboard, in two halves.
 *
 * **Build** is the quiz-writing half — it works with no players connected and
 * no game running. **Run** is the desk during the show. They're one page rather
 * than two because the host flips between them constantly on the night: a
 * typo in a clue is found at the worst possible moment, every time.
 */
export function AdminApp() {
  const auth = useAuth()
  if (!auth.ready) return <AuthLoading />
  if (!auth.user) return <SignIn auth={auth} what="host a game" />
  return <HostDesk auth={auth} />
}

function HostDesk({ auth }) {
  const [board, setBoard] = useState(() => readJson(STORAGE + ".board") ?? makeBoard())
  const [roundIndex, setRoundIndex] = useState(0)
  const [tab, setTab] = useState("build")
  const [pushState, setPushState] = useState("idle")
  const [banner, setBanner] = useState(null)
  /** Players who have asked for a lifeline but not yet been granted one. */
  const [requests, setRequests] = useState([])

  /** Set by the relay when a save lands; drives the "saved ✓" acknowledgement. */
  const [savedAt, setSavedAt] = useState(null)
  /** The key the host hands to whoever is driving the controller tonight. */
  const [controllerKey, setControllerKey] = useState(null)
  /** Bumped whenever the set of rooms changes, so the switcher refetches. */
  const [roomsVersion, setRoomsVersion] = useState(0)

  // The home page links here with an explicit room (`?code=`) when resuming a
  // saved game. Failing that, rejoin the room we opened last time rather than
  // minting a new code — the old one is on a projector and in five phones.
  const [code, setCode] = useState(() => {
    const params = new URLSearchParams(location.search)
    if (params.get("new")) return ""
    const wanted = params.get("code")?.toUpperCase()
    if (wanted) return wanted
    return readStore(STORAGE + ".code", "")
  })

  useEffect(() => {
    writeJson(STORAGE + ".board", board)
  }, [board])

  // `?board=` opens a saved board straight into the builder.
  useEffect(() => {
    const wanted = new URLSearchParams(location.search).get("board")
    if (!wanted) return
    // The board asked for wins over a fresh room's empty one, whichever arrives first.
    adopted.current = true
    fetch(`${getRelayOrigin()}/boards/${encodeURIComponent(wanted)}`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j?.board && setBoard(j.board))
      .catch(() => {})
  }, [])

  const onEffects = useCallback((effects) => {
    for (const fx of effects) {
      if (fx.kind === "lifeline-request") setRequests((r) => (r.includes(fx.playerId) ? r : [...r, fx.playerId]))
      if (fx.kind === "lifeline-start" || fx.kind === "clue-close") setRequests([])
    }
  }, [])

  const messageListeners = useRef(new Set())
  const addMessageListener = useCallback((fn) => {
    messageListeners.current.add(fn)
    return () => messageListeners.current.delete(fn)
  }, [])

  const { state, connected, identity, send } = useRoom({
    role: "host",
    surface: "desk",
    code,
    onEffects,
    onError: (e) => setBanner(e.message),
    onMessage: useCallback((msg) => {
      if (msg.type === "saved") setSavedAt(msg.savedAt)
      if (msg.type === "forgotten") setSavedAt(null)
      if (msg.type === "controller-key") setControllerKey(msg.key)
      if (msg.type === "deleted") {
        // The room this desk was driving is gone. Drop the remembered code, or
        // the next connection would recreate it under the same code — a delete
        // that undoes itself. Home rather than a fresh room: you just ended the
        // game you were running, so the next choice is yours to make.
        removeStore(STORAGE + ".code")
        location.href = "/"
      }
      for (const listener of messageListeners.current) {
        listener(msg)
      }
    }, []),
  })

  useEffect(() => {
    if (!identity?.code) return
    if (identity.code !== code) {
      setCode(identity.code)
      setRoomsVersion((v) => v + 1)
    }
    writeStore(STORAGE + ".code", identity.code)
    onParty((fp) => fp.isHost && fp.room(identity.code))

    /*
      Take `?new=1` out of the address bar the moment the room exists.

      It is an instruction, not a location, and leaving it there made the page
      mean "open a new game" forever — so every refresh of the host desk minted
      another empty room and abandoned the one before it. Replacing the URL with
      the room's own code makes a reload reopen *this* game, and makes the
      address worth bookmarking or sending to a second screen.
    */
    const params = new URLSearchParams(location.search)
    if (params.has("new") || params.get("code") !== identity.code) {
      history.replaceState(null, "", `/host?code=${identity.code}`)
    }
  }, [identity, code])

  /**
   * Move the desk to another of your games, or open a brand new one.
   *
   * A full reload rather than a live swap: the builder, the run desk and the
   * controller invite all hold state belonging to the room being left, and
   * unpicking that by hand is a long list of places to forget one.
   */
  const goToRoom = (next) => {
    removeStore(STORAGE + ".board")
    if (next) {
      writeStore(STORAGE + ".code", next)
      location.href = `/host?code=${next}`
    } else {
      removeStore(STORAGE + ".code")
      location.href = "/host?new=1"
    }
  }

  /**
   * Resuming a saved game: adopt the room's board into the builder.
   *
   * Without this the builder would still be showing whatever was last edited on
   * this machine while the desk runs a different game — and the next Push would
   * overwrite the resumed board with it. Only fires when the room's board is
   * genuinely a different one, and only once.
   */
  const adopted = useRef(false)
  useEffect(() => {
    if (adopted.current || !state?.rawBoard) return
    if (state.rawBoard.id !== board.id) {
      setBoard(state.rawBoard)
      setRoundIndex(0)
    }
    adopted.current = true
  }, [state?.rawBoard, board.id])

  // Futile Party's host buttons drive the desk's own pause and reset.
  useEffect(() => {
    onParty((fp) => {
      if (!fp.isHost) return
      fp.caps(["pause", "resume", "restart"])
      fp.on("pause", () => send("game:pause"))
      fp.on("resume", () => send("game:resume"))
      fp.on("restart", () => send("game:reset"))
    })
  }, [send])

  // shortcut: a desk reloaded on an ended game reports it again; key it by room in sessionStorage if the party double-counts.
  const reported = useRef(false)
  useEffect(() => {
    if (!state) return
    if (state.phase !== "ended") {
      reported.current = false
      return
    }
    if (reported.current) return
    reported.current = true
    window.FutileParty?.results(partyRows(state), { rounds: state.board.roundCount, highlights: [], over: true })
  }, [state?.phase])

  // Once a game is under way the desk is more useful than the builder.
  const started = state && state.phase !== "lobby"
  const jumped = useRef(false)
  useEffect(() => {
    if (started && !jumped.current) {
      jumped.current = true
      setTab("run")
    }
  }, [started])

  /**
   * Delete a game from the switcher.
   *
   * The one you are sitting on goes through the socket, so the relay's own
   * `deleted` reply can clear the remembered code before this tab reconnects.
   * Deleting it over HTTP instead would drop the socket, and the reconnect
   * would helpfully recreate the room under the same code.
   */
  const deleteRoom = async (target, isCurrent) => {
    if (isCurrent) {
      send("room:delete")
      return
    }
    await fetch(`${getRelayOrigin()}/rooms/${target}`, { method: "DELETE", credentials: "include" }).catch(() => {})
    setRoomsVersion((v) => v + 1)
  }

  const push = async () => {
    setPushState("pushing")
    /*
      The save and the room are two different things, and only one of them was
      being checked — neither, in fact.

      `.catch(() => {})` swallowed a dead network and, worse, a completed
      request was never looked at: `fetch` resolves on 401, 403 and 400 alike,
      so an expired session returned `{"error":"sign in"}` and this went
      straight on to report "Board is live ✓". The board did reach the room over
      the socket, so the quiz ran perfectly and the host had every reason to
      believe it was stored. It was not, and they found out the next day.

      The push still goes to the room even when the save fails — tonight's quiz
      should not be held hostage to storage — but it says so.
    */
    const failed = await putBoard(getRelayOrigin(), board)

    send("board:set", { board })
    setTab("run")

    if (failed) {
      setPushState("idle")
      setBanner(
        `The board is live in the room, but it was NOT saved (${failed}). ` +
          `The only copy is in this browser — sign in again and edit anything to retry the save before you close this tab.`,
      )
      return
    }
    setPushState("pushed")
    setTimeout(() => setPushState("idle"), 2500)
  }

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden">
      <Backdrop veins={5} glow={3} />

      {/*
        `relative` without a `z-index`, deliberately.
        `position: relative` alone does not open a stacking context, so the room
        switcher's dropdown and the import dialog compete in the root context and
        land where their own z-index says. With `z-10` here, the header became a
        context of its own: the dropdown's `z-50` only ranked it against its
        siblings inside the header, and <main> — an equal `z-10` appearing later
        in the document — painted straight over it. The backdrop stays behind
        regardless, because it is on a negative layer.
      */}
      <header className="relative mx-auto flex w-full max-w-[2400px] shrink-0 flex-wrap items-center gap-3 px-4 py-3">
        <a href="/" aria-label="NOGGIN’ home">
          <BrandMark className="text-xl" />
        </a>
        <div className="hidden flex-col leading-tight sm:flex">
          <span className="label">Host desk</span>
          <span className="text-[0.75rem] text-muted">{auth.user.name}</span>
        </div>

        <div className="ml-2 flex rounded-xl border border-edge-strong bg-panel/80 p-1">
          <TabButton on={tab === "build"} onClick={() => setTab("build")}>
            Build
          </TabButton>
          <TabButton on={tab === "run"} onClick={() => setTab("run")}>
            Run{state?.players.length ? ` · ${state.players.length}` : ""}
          </TabButton>
        </div>

        <div className="ml-auto flex items-center gap-3">
          <ScreenLinks code={state?.code} />
          <RoomSwitcher
            code={state?.code}
            refreshKey={roomsVersion}
            onSwitch={goToRoom}
            onNew={() => goToRoom(null)}
            onDelete={deleteRoom}
          />
          <Operators state={state} />
          <LastCorrect state={state} />
          <span className={`h-2 w-2 rounded-full ${connected ? "bg-good" : "bg-bad animate-glow"}`} title={connected ? "connected" : "reconnecting"} />
          <button className="text-[0.7rem] text-faint transition-colors hover:text-bad" onClick={auth.logout}>
            sign out
          </button>
        </div>
      </header>
      <div className="bulbs relative mx-4 shrink-0" />

      {banner && (
        <div className="relative mx-4 mt-2 flex items-center gap-2 rounded-lg border border-bad/50 bg-bad/10 px-3 py-1.5 text-[12px] text-bad">
          {banner}
          <button className="ml-auto" onClick={() => setBanner(null)}>
            ✕
          </button>
        </div>
      )}

      {state?.players?.filter((p) => p.asking).map((p) => (
        <div key={p.id} className="relative mx-4 mt-2 flex items-center gap-2 rounded-lg border border-gold-dim bg-black/25 px-3 py-1.5 text-[12px] text-gold">
          {p.name} wants their seat back
          <button className="btn btn-gold ml-auto px-1.5 py-0.5 text-[10px]" onClick={() => send("rejoin:allow", { playerId: p.id })}>
            Allow
          </button>
          <button className="btn px-1.5 py-0.5 text-[10px] hover:border-bad hover:text-bad" onClick={() => send("rejoin:deny", { playerId: p.id })}>
            Deny
          </button>
        </div>
      ))}

      <main className="relative mx-auto flex w-full min-h-0 max-w-[2400px] flex-1 flex-col overflow-y-auto p-4">
        {tab === "build" ? (
          <Suspense fallback={<div className="flex flex-1 items-center justify-center text-[13px] text-faint">Opening the builder…</div>}>
          <Builder
            board={board}
            setBoard={setBoard}
            roundIndex={roundIndex}
            setRoundIndex={setRoundIndex}
            settings={state?.settings ?? DEFAULT_SETTINGS}
            onSettings={(settings) => send("settings:set", { settings })}
            onPush={push}
            pushState={pushState}
            state={state}
          />
          </Suspense>
        ) : state ? (
          <GameControl
            state={state}
            send={send}
            now={() => Date.now()}
            requests={requests}
            code={state.code}
            savedAt={savedAt}
            controllerKey={controllerKey}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center text-[13px] text-faint">Opening the room…</div>
        )}
      </main>
    </div>
  )
}

const TabButton = ({ on, onClick, children }) => (
  <button
    onClick={onClick}
    aria-pressed={on}
    className={`rounded-lg px-4 py-1.5 font-body text-[13px] font-semibold transition-colors ${
      on ? "bg-gradient-to-b from-[#fbe6b6] to-gold text-[#17110a] shadow-[0_2px_10px_rgba(242,201,107,0.25)]" : "text-muted hover:text-ink"
    }`}
  >
    {children}
  </button>
)

/**
 * The viewer screens, as one control rather than three.
 *
 * Each was its own bordered button reading "Open big screen ↗", "Podiums ↗",
 * "Scoreboard ↗" — 360px of header for three links to the same kind of thing,
 * each repeating a word the group can say once. Sharing one label and one
 * border brings that to 161px, which is the room the switcher and the operator
 * list needed on a laptop.
 *
 * Still real links, not a menu. They open in a new tab, they can be dragged to
 * a second monitor, and middle-click still works — all of which a button with
 * an onClick would have quietly taken away.
 */
function ScreenLinks({ code }) {
  const [urls, setUrls] = useState(null)
  useEffect(() => {
    if (!code) return setUrls(null)
    Promise.all([displayUrl(code), podiumsUrl(code), scoresUrl(code), watchUrl(code)]).then(
      ([display, podiums, scores, watch]) => setUrls({ display, podiums, scores, watch }),
    )
  }, [code])
  if (!urls) return null

  return (
    <div className="flex items-center gap-2.5 rounded-xl border border-edge bg-panel/60 px-3 py-1.5">
      <span className="label leading-none">Open</span>
      {[
        ["display", "TV"],
        ["podiums", "Podiums"],
        ["scores", "Scores"],
        // For the next room. Same view, minus the things only the room's own
        // screen should do.
        ["watch", "Watch"],
      ].map(([kind, label]) => (
        <a
          key={kind}
          className="text-[12px] text-muted transition-colors hover:text-gold"
          href={urls[kind]}
          target="_blank"
          rel="noreferrer"
        >
          {label}
        </a>
      ))}
    </div>
  )
}
