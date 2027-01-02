import { useCallback, useEffect, useRef, useState } from "react"
import { AnimatePresence, MotionConfig, motion } from "motion/react"
import { Avatar } from "../ui/Avatar"
import { useCountdown, useRoom } from "../../lib/useRoom"
import { getRelayOrigin, resolveMediaUrl, youtubeEmbed } from "../../lib/mediaUrl"
import { unlock, sfx } from "../../lib/sfx"
import { listenForRoom } from "../../lib/knockJoin"
import { readJson, removeStore, writeJson } from "../../lib/storage"
import { useWakeLock } from "../../lib/useWakeLock"
import { useAuth } from "../../lib/useAuth"
import { onParty } from "../../lib/party"
import { Backdrop } from "../ui/Backdrop"
import { Brand, BrandMark } from "../ui/Brand"
import { ClubButton } from "../ui/ClubButton"
import { nameOf, onFloor, rowFor } from "../../lib/sides"
import { BoardGrid } from "../display/BoardGrid"
import { NitroWait, PausedCard } from "../display/DisplayStage"
import { BuzzOverlay, LifelineOverlay, NitroSplash, ReactionLayer, REACTIONS, TimerRing, useReactions } from "../display/Overlays"
import { Diagnostics } from "./Diagnostics"
import { FinalPanel } from "./FinalPanel"
import { QrScanner } from "./QrScanner"
import { VeinLine } from "../ui/Vein"

const STORAGE = "noggin.player"

/**
 * The thing in everyone's hand.
 *
 * Rules it lives by: one thumb, no scrolling during a clue, and never a moment
 * where the player can't tell whether their press registered. Identity is kept
 * in localStorage so a locked screen or an accidental reload rejoins the same
 * seat with the same score instead of a fresh zero.
 */
export function PlayerApp() {
  const [saved] = useState(() => readJson(STORAGE, {}))
  const params = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams()

  const [debug] = useState(() => params.get("debug") === "1")
  const [code, setCode] = useState((params.get("code") ?? saved.code ?? "").toUpperCase())
  // Shaam links carry ?code=&name= so a player who already joined the party skips the form.
  const autoName = params.get("code") ? (params.get("name") ?? "").trim().slice(0, 16) : ""
  // A seat this browser already holds in this room: take it back without the form.
  const [resume] = useState(() => !!saved.token && !!saved.name && code === saved.code)
  const autoJoin = useRef(resume)
  const [name, setName] = useState(autoName || (saved.name ?? ""))
  // Signed in (Futile Club or a host account): offer that name when none is typed yet.
  const { user } = useAuth()
  useEffect(() => {
    if (user?.name) setName((n) => n || user.name.slice(0, 16))
  }, [user])
  /** The side this phone asked for, on team night. "" = let the host place me. */
  const [teamId, setTeamId] = useState(autoName ? "" : (saved.teamId ?? ""))
  const [joined, setJoined] = useState(resume)
  const [error, setError] = useState(null)
  /** Local echo so the button reacts on touch, not on the round trip. */
  const [pressed, setPressed] = useState(false)

  /*
    The moments the big screen would have shown, for a room that has no big
    screen. Transient by nature — state says who holds the buzzer, this says
    somebody *just* took it, which is what an animation needs. Kept whatever
    the setting says, because the setting can be turned on mid-game and a
    handful of bytes is cheaper than a second effects path.
  */
  const [flash, setFlash] = useState(null)
  const [splash, setSplash] = useState(false)
  const flashTimer = useRef(0)

  const onEffects = useCallback(
    (effects, next) => {
      const me = identityRef.current?.playerId
      for (const fx of effects) {
        /*
          Everyone's moments, not just this phone's.

          The buzz, haptics and verdict sounds below are deliberately about
          *you* — a phone that buzzed in someone else's hand should not shake in
          yours. What the television showed the room is the opposite: it is
          about whoever it happened to, and with no television this is where it
          has to appear.
        */
        if (fx.kind === "nitro") {
          setSplash(true)
          setTimeout(() => setSplash(false), 2000)
        }
        if (fx.kind === "buzz-in" || fx.kind === "correct" || fx.kind === "wrong") {
          // On team night a ruling names the side, not the phone. Resolve either.
          const who = nameOf(next, fx.playerId ?? fx.unitId)
          if (who) {
            clearTimeout(flashTimer.current)
            const verdict = fx.kind === "buzz-in" ? null : fx.kind
            setFlash({ name: who, verdict })
            flashTimer.current = setTimeout(() => setFlash(null), verdict ? 1400 : 1100)
          }
        }

        if (fx.playerId && fx.playerId !== me) continue
        if (fx.kind === "buzz-in") {
          sfx.buzz()
          buzz(60)
        } else if (fx.kind === "buzz-early") {
          sfx.reject()
          buzz([25, 40, 25])
        } else if (fx.kind === "correct") {
          sfx.correct()
          buzz([40, 60, 90])
        } else if (fx.kind === "wrong") {
          sfx.wrong()
          buzz(200)
        }
      }
    },
    [],
  )

  const [reactions, onReact] = useReactions()
  const { state, connected, identity, send, rtt } = useRoom({
    role: "player",
    code,
    name,
    teamId,
    token: saved.token,
    enabled: joined,
    onEffects,
    // Only arrives on no-TV nights: then the phone is the screen. See "react".
    onMessage: onReact,
    onError: (e) => {
      setError(e)
      if (e.code === "kicked") removeStore(STORAGE)
      if (e.code === "no-room" || e.code === "kicked" || e.code === "rejoin-denied" || (autoJoin.current && !identityRef.current && e.code !== "rejoin-wait")) setJoined(false)
    },
  })

  const identityRef = useRef(identity)
  identityRef.current = identity

  useEffect(() => {
    if (autoName && code.trim().length >= 3 && !autoJoin.current) {
      autoJoin.current = true
      setJoined(true)
    }
    // Sent from a Futile Party: its name is the seat, so join once without the form.
    onParty((fp) => {
      if (!fp.active || !fp.name || autoJoin.current) return
      setName(fp.name.trim().slice(0, 16))
      if (code.trim().length >= 3) {
        autoJoin.current = true
        setJoined(true)
      }
    })
  }, [])

  useEffect(() => {
    if (identity?.playerId) writeJson(STORAGE, { playerId: identity.playerId, token: identity.token, name, code: identity.code, teamId })
  }, [identity, name, teamId])

  if (!joined || !state) {
    return (
      <Join
        code={code}
        setCode={setCode}
        name={name}
        setName={setName}
        teamId={teamId}
        setTeamId={setTeamId}
        error={error}
        user={user}
        connecting={joined && !state}
        onJoin={() => {
          unlock() // the join tap is the only guaranteed gesture we get
          setError(null)
          setJoined(true)
        }}
      />
    )
  }

  const me = state.players.find((p) => p.id === identity?.playerId)
  return (
    <MotionConfig reducedMotion="user">
    <Board
      debug={debug}
      state={state}
      me={me}
      connected={connected}
      rtt={rtt}
      send={send}
      pressed={pressed}
      setPressed={setPressed}
      flash={flash}
      splash={splash}
      reactions={reactions}
      onLeave={() => {
        removeStore(STORAGE)
        setJoined(false)
      }}
    />
    </MotionConfig>
  )
}

/** Haptics where they exist; a no-op everywhere else. */
const buzz = (pattern) => navigator.vibrate?.(pattern)

function Join({ code, setCode, name, setName, teamId, setTeamId, onJoin, error, connecting, user }) {
  const ready = code.trim().length >= 3 && name.trim().length > 0
  /*
    The sides, fetched before joining rather than after.

    There is no socket yet — that is the point of this screen — so the teams
    come over HTTP from `/api/lobby`. Being dealt a side and then having to
    catch the host's eye to be moved is the thing this avoids; four people who
    came together can sit together without anyone at the desk being asked.
  */
  const [lobby, setLobby] = useState(null)
  useEffect(() => {
    const wanted = code.trim().toUpperCase()
    if (wanted.length < 3) {
      setLobby(null)
      return
    }
    // A typed code arrives one character at a time, and every prefix is a
    // plausible room. Settle before asking, and ignore an answer that comes
    // back after the code has moved on.
    let live = true
    const t = setTimeout(() => {
      fetch(`${getRelayOrigin()}/api/lobby?code=${encodeURIComponent(wanted)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => live && setLobby(data))
        .catch(() => live && setLobby(null))
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [code])

  const teams = lobby?.teams ?? []
  // A side that filled up or was deleted while this screen was open is not a
  // choice any more, and a phone must not join asking for one that is gone.
  useEffect(() => {
    if (teamId && !teams.some((t) => t.id === teamId)) setTeamId("")
  }, [teams, teamId, setTeamId])

  const [listening, setListening] = useState(false)
  const [soundMsg, setSoundMsg] = useState(null)
  const [scanning, setScanning] = useState(false)
  const rxRef = useRef(null)

  /*
    Whether a microphone can be asked for at all.

    Browsers refuse `getUserMedia` outside a secure context, and a bare LAN
    address is not one — which is exactly how Noggin is usually played. The
    button used to disappear with no explanation, so joining by sound looked
    broken on the very setup it was built for. It says why now, and what to do
    about it, because "open the HTTPS address instead" is a thing a host can
    actually act on.
  */
  const onLan = typeof window !== "undefined" && !window.isSecureContext
  const isSecure = typeof window !== "undefined" && (window.isSecureContext || location.hostname === "localhost" || location.hostname === "127.0.0.1")

  const stopListening = () => {
    if (rxRef.current) {
      rxRef.current.stop()
      rxRef.current = null
    }
    setListening(false)
  }

  const startListening = async () => {
    setSoundMsg(null)
    setListening(true)
    try {
      /*
        Straight into the box. The tone carries the room code itself, so there
        is nothing to go and check — which is most of why this used to feel
        slow: hearing the room was only the first half, and the second half
        could fail and send you round again.
      */
      const rx = await listenForRoom((heard) => {
        setCode(heard)
        setSoundMsg(`Room ${heard} found — put your name in.`)
        stopListening()
      })

      // Held before the usable check, so a frame that decodes in the meantime
      // has something to stop. `stopListening` is the only path that clears it.
      rxRef.current = rx

      /*
        Some browsers resample the microphone below the band and throw it away
        before we ever see it — Firefox at 32kHz is the common one. Nothing will
        ever arrive, so say so rather than leaving a spinner running forever
        next to a perfectly good text field.
      */
      if (!rx.usable) {
        stopListening()
        setSoundMsg("This browser can't hear the room. Type the code instead.")
      }
    } catch (err) {
      console.warn("[knock] listen failed:", err)
      setListening(false)
      // The mic opens before the worklet, so only these two are about permission.
      setSoundMsg(
        err?.name === "NotAllowedError" || err?.name === "NotFoundError"
          ? "Allow the microphone, or scan or type the code."
          : "The browser refused the audio processor. Reload, or scan or type the code.",
      )
    }
  }

  useEffect(() => {
    return () => {
      if (rxRef.current) rxRef.current.stop()
    }
  }, [])

  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center gap-6 px-6">
      <Backdrop veins={5} glow={3} />
      <Brand size={52} sub="player" className="relative z-10" />
      <VeinLine className="relative z-10 -mt-3 w-56" height={16} />

      <form
        className="relative z-10 w-full max-w-xs space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) onJoin()
        }}
      >
        <div>
          <div className="label mb-1">Room code</div>
          <input
            className="field text-center font-display text-3xl uppercase tracking-[0.3em]"
            maxLength={4}
            inputMode="text"
            autoCapitalize="characters"
            autoCorrect="off"
            placeholder="CODE"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
          />
        </div>

        {!isSecure && onLan && (
          <div className="rounded-lg border border-edge bg-black/20 px-3 py-2 text-[11px] leading-relaxed text-faint">
            Joining by sound needs a secure page, and this one is on a plain LAN address. Ask the host for their{" "}
            <span className="text-muted">https://</span> link if they have one — otherwise the code above is the way in.
          </div>
        )}

        {scanning && (
          <QrScanner
            onScan={(heard) => {
              setScanning(false)
              setCode(heard)
              setSoundMsg(`Room ${heard} found — put your name in.`)
            }}
            onClose={() => setScanning(false)}
          />
        )}

        <div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setScanning(!scanning)}
              className="btn flex-1 py-2 text-xs flex items-center justify-center gap-2 text-muted hover:text-gold"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4M8 12h8" />
              </svg>
              Scan QR
            </button>
            {isSecure && (listening ? (
              <button
                type="button"
                onClick={stopListening}
                className="btn border-gold-dim bg-gold/10 text-gold flex-1 py-2 text-xs flex items-center justify-center gap-2 animate-pulse"
              >
                <span className="h-2 w-2 rounded-full bg-gold animate-ping" />
                Listening for TV sound… (tap to cancel)
              </button>
            ) : (
              <button
                type="button"
                onClick={startListening}
                className="btn flex-1 py-2 text-xs flex items-center justify-center gap-2 text-muted hover:text-gold"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 00-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
                </svg>
                Join by sound
                <span className="rounded-full border border-gold-dim px-1.5 text-[9px] font-bold uppercase tracking-wider text-gold">Beta</span>
              </button>
            ))}
          </div>
          {soundMsg && <div className="text-center text-[11px] text-gold mt-1.5">{soundMsg}</div>}
        </div>

        <div>
          <div className="label mb-1">Your name</div>
          <input
            className="field text-center font-display text-xl"
            maxLength={16}
            placeholder="Who's playing?"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        {/* Only on team night, and only once the code has found a room —
            otherwise this is a row of buttons for a game nobody is in. */}
        {teams.length > 0 && (
          <div>
            <div className="label mb-1">Your team</div>
            <div className="grid grid-cols-2 gap-1.5">
              {teams.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTeamId(teamId === t.id ? "" : t.id)}
                  className={`btn flex items-center justify-center gap-1.5 py-2.5 text-[12px] ${teamId === t.id ? "btn-gold" : ""}`}
                >
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: t.color }} />
                  <span className="min-w-0 truncate">{t.name}</span>
                  <span className="shrink-0 text-[10px] opacity-60">{t.size}</span>
                </button>
              ))}
            </div>
            <div className="mt-1 text-center text-[10px] text-faint">
              {teamId ? "Tap again to let the host place you." : "Pick one, or leave it and you'll go to the smallest."}
            </div>
          </div>
        )}

        <button className="btn btn-gold w-full py-3.5 text-base" disabled={!ready || connecting}>
          {connecting ? "Joining…" : "Join the game"}
        </button>
        {error && <div className="text-center text-[12px] text-bad">{error.message}</div>}
        <ClubButton user={user} verb="Join" className="w-full justify-center" />
      </form>

      <p className="relative z-10 max-w-xs text-center text-[11px] text-faint">
        Keep this page open — the buzzer only works while you're here.
      </p>
    </div>
  )
}

export function Board({ state, me, connected, rtt, send, pressed, setPressed, onLeave, flash = null, splash = false, reactions = [], debug = false }) {
  const { phase, buzzer, clue, lifeline } = state
  const now = useCallback(() => Date.now(), [])

  /*
    Keep the phone awake.

    This is the single most avoidable way to lose a buzz. A phone locks after
    thirty seconds; a locked phone has to be woken, unlocked and have the tab
    found again, by which point the clue is long over — and the player has no
    idea they were ever out of the game. Requested here rather than on the join
    screen because the join tap is the gesture some browsers insist on.
  */
  const wake = useWakeLock()

  /** The last few things the button heard. Only kept when asked for. */
  const [log, setLog] = useState([])
  const note = debug ? (what) => setLog((l) => [...l.slice(-7), what]) : undefined

  /*
    Whether this phone shows the clue is the host's call, made from their desk.

    There is nothing to toggle here: with the setting off the relay does not
    send the words at all, so `clue.prompt` is simply empty. This only decides
    whether to draw the panel around what did arrive.
  */
  /*
    Also drawn when the words have been *taken away* rather than never sent.

    With `hideOnBuzz` on, the clue arrives empty the moment somebody buzzes, so
    the panel vanished mid-question — category, value and all. A block of the
    page disappearing under your thumb reads as a phone that has dropped the
    room, and the first thing anyone does about that is press the button again.
    Better to keep the frame and say what happened inside it.
  */
  /*
    No TV: this phone is the board.

    Drawn in the buzzer's own space, between clues, because that is the only
    stretch of the game where the button has nothing to do — there is no clue
    to buzz at while the host is picking a tile. Nothing moves and nothing
    shrinks, so the thumb finds the buzzer in the same place it always was the
    moment a clue goes up.
  */
  const noScreen = !!state.settings?.noScreen
  const showBoard = noScreen && (phase === "board" || phase === "intermission")
  // Standings go with it, and outlast it: at the end of the night there is no
  // big screen to read the result off either.
  const showStanding = noScreen && (showBoard || phase === "lobby" || phase === "ended")

  /*
    A nitro, on a phone.

    The clue is deliberately not sent during a wager — the bet is made before
    the words — so with no big screen the phone showed a live-looking buzzer
    and no hint that the game had stopped for somebody's bet. This is the
    screen's own panel, which already carries that beat.
  */
  const showNitro = noScreen && phase === "wager" && !!clue

  const clueHidden = !noScreen && !!state.settings?.hideOnBuzz && !!buzzer.winner && phase === "clue"
  const showClue = clue && phase !== "board" && (!!(clue.prompt || clue.media) || clueHidden)

  const iHoldIt = buzzer.winner === me?.id
  const spent = buzzer.spent.includes(me?.id)
  const lockedUntil = buzzer.lockedUntil?.[me?.id] ?? 0
  const penalty = useCountdown(lockedUntil > Date.now() ? lockedUntil : null, now)
  const onPenalty = (penalty ?? 0) > 0

  /*
    Sudden death. Only the tied sides may press — a buzzer that still worked for
    everyone else would decide somebody else's play-off by accident.
  */
  const tb = state.tiebreak
  const myUnit = state.unit ?? me?.id
  const inTiebreak = !!tb && tb.contenders.includes(myUnit)
  const tbOut = !!tb && tb.spent.includes(myUnit)

  /*
    The survey round is raced on the buzzer, then typed — unless it is being
    played in runs, where there is no race at all. The relay refuses presses in
    that round, so this is the phone agreeing with it rather than the phone
    deciding: a live-looking button nobody may press is worse than no button.
  */
  const surveyTurns = phase === "survey" && state.survey?.mode === "turns"
  const survey = phase === "survey" && !surveyTurns

  const live = (phase === "clue" || survey || (phase === "tiebreak" && inTiebreak && !tbOut)) && !!me && !state.paused
  const team = state.teams?.find((t) => t.members.includes(me?.id))
  const myRow = rowFor(state, me?.id)
  // A team shares one purse, so the count to show is the team's.
  const myPurse = team ?? me

  /*
    The host is sound-checking. The button is live but the game is not: a press
    scores nothing and costs nothing, it just proves the path from this thumb to
    the relay works — which is the one thing nobody could confirm before the
    first clue.
  */
  const testing = !!state.check
  const heard = testing && !!state.check.hits?.[me?.id]

  const canBuzz = testing ? connected : live && buzzer.armed && !iHoldIt && !spent && !onPenalty && !lifeline

  // Keep the last state around for a beat so "wrong" doesn't vanish instantly.
  // With connections evened out the race stays open for a moment, so a press
  // is registered before it is decided. Saying so beats a button that has
  // visibly been pressed and a screen that says nothing happened.
  const settling = !!buzzer.settleUntil && buzzer.order?.some((e) => e.playerId === me?.id)

  const status = surveyTurns
    ? state.survey?.turn
      ? { text: `${nameOf(state, state.survey.turn) || "They"} are playing`, tone: "live" }
      : state.survey?.shown
        ? { text: "Survey — that's the round", tone: "dim" }
        : { text: "Survey — next side up", tone: "dim" }
    : survey
      ? iHoldIt
        ? { text: "You're in — type it", tone: "live" }
        : buzzer.armed
          ? { text: "Survey — buzz to answer", tone: "good" }
          : { text: "Survey — wait for it", tone: "dim" }
      : tb
        ? !inTiebreak
          ? { text: "Tie-break: watch", tone: "dim" }
          : tbOut
            ? { text: "Out of the tie-break", tone: "dim" }
            : iHoldIt
              ? { text: "You're in — to win it", tone: "live" }
              : buzzer.armed
                ? { text: "Sudden death — buzz!", tone: "live" }
                : { text: "Tie-break: wait for it", tone: "good" }
        : testing
          ? heard
            ? { text: "Buzzer works ✓", tone: "good" }
            : { text: "Buzzer test — press it", tone: "live" }
          : settling
            ? { text: "In: settling the race", tone: "live" }
            : state.paused
              ? { text: "Paused", tone: "dim" }
              : iHoldIt
                ? { text: "You're in — answer!", tone: "live" }
                : spent
                  ? { text: team ? "Your team is out this clue" : "Out this clue", tone: "dim" }
                  : onPenalty
                    ? { text: "Too early", tone: "bad" }
                    : lifeline
                      ? {
                        // "Go" would be a lie while the clock is still waiting on the
                        // friend to pick up — see `grantLifeline`.
                        text:
                          lifeline.playerId === me?.id
                            ? lifeline.endsAt
                              ? "Your call — go"
                              : "Dial — your clock starts when they answer"
                            : "Someone's on the phone",
                        tone: "amethyst",
                      }
                      : buzzer.armed
                        ? { text: "Buzzers open", tone: "good" }
                        : phase === "clue"
                          ? { text: "Wait for it…", tone: "dim" }
                          : phase === "lobby"
                            ? { text: "Waiting to start", tone: "dim" }
                            : phase === "ended"
                              ? { text: "That's the game", tone: "dim" }
                              // "Watch the screen" is a lie in a room without one, and the
                              // phone it is written on is the screen being talked about.
                              : noScreen
                                ? { text: "The host is picking", tone: "dim" }
                                : { text: "Watch the screen", tone: "dim" }

  const tone = {
    live: "text-live",
    good: "text-good",
    bad: "text-bad",
    amethyst: "text-amethyst",
    dim: "text-faint",
  }[status.tone]

  /**
   * A buzz is worth replaying for a moment if the socket happens to be down,
   * and worthless after that: arriving late would enter a race that is already
   * decided. Two seconds is about as long as a clue stays unanswered.
   */
  const BUZZ_TTL_MS = 2000

  const press = () => {
    if (testing) {
      setPressed(true)
      send("buzz", {}, BUZZ_TTL_MS)
      buzz(35)
      setTimeout(() => setPressed(false), 220)
      return
    }
    if (!canBuzz) {
      // Still send it. An early press is a real event the relay wants to see —
      // silently swallowing it would let a player mash with no consequence.
      if (live && !spent && !iHoldIt) send("buzz", {}, BUZZ_TTL_MS)
      buzz(20)
      return
    }
    setPressed(true)
    send("buzz", {}, BUZZ_TTL_MS)
    buzz(35)
    setTimeout(() => setPressed(false), 220)
  }

  /*
    The page is exactly the window, and nothing scrolls it.

    A phone that has to be scrolled to reach the buzzer is a phone that loses
    the race, and the one thing this screen must guarantee is that the button is
    under a thumb without anyone having to look for it. So the height is fixed,
    the header, clue and footer take only what they need, and the buzzer gets
    the rest — growing when the clue is turned off.
  */
  return (
    <div className="relative mx-auto flex h-dvh w-full max-w-2xl flex-col overflow-hidden">
      <Backdrop veins={4} glow={2} />

      <header className="relative z-10 flex shrink-0 items-center gap-2 px-4 pt-3">
        <BrandMark className="text-base" />
        <span className={`h-1.5 w-1.5 rounded-full ${connected ? "bg-good" : "bg-bad animate-glow"}`} />
        <div className="ml-auto text-right">
          <div className="text-[13px] font-semibold leading-tight text-ink">{me?.name}</div>
          {/* On team night the number belongs to the side, so say whose it is —
              otherwise a player watches "their" score move when they did
              nothing and assumes the game is broken. */}
          {team && (
            <div className="text-[10px] uppercase tracking-[0.15em]" style={{ color: team.color }}>
              {team.name}
            </div>
          )}
          <div className={`font-value text-2xl leading-none ${(me?.score ?? 0) < 0 ? "text-bad" : "text-gold"}`}>{me?.score ?? 0}</div>
        </div>
      </header>

      <div className="relative z-10 shrink-0 px-4 pt-3">
        <div className={`text-center font-display uppercase tracking-[0.2em] ${connected ? tone : "text-bad"}`} style={{ fontSize: 13 }}>
          {connected ? status.text : "Reconnecting…"}
          {connected && onPenalty && <span className="ml-2 tabular-nums">{(penalty / 1000).toFixed(1)}s</span>}
        </div>
        {connected && rtt != null && (
          <div className="mt-0.5 text-center text-[0.65rem] text-faint">
            {rtt}ms to the host{rtt > 400 ? " · slow connection" : ""}
          </div>
        )}
        {/* Only when we could not take the lock. Saying "screen staying on" when
            it is working would be a badge nobody asked for; saying nothing when
            it is *not* working is how someone misses a clue. */}
        {!wake.held && (
          <div className="mt-0.5 text-center text-[0.65rem] text-live">
            Keep your screen on — this phone won't stay awake by itself
          </div>
        )}
      </div>

      {phase === "final" && <FinalPanel state={state} me={me} send={send} />}
      {/* Whoever holds the buzz types what they said, so the host is matching
          words on a screen rather than something half-heard across a room. */}
      {survey && iHoldIt && <SurveySay send={send} said={state.survey?.said?.text} />}

      {/* The clue, quietly. Players look at the TV; this is for the person at
          the back who can't, and for audio clues they want in their own ear.
          Capped and scrolled *inside itself*, so a wordy clue never pushes the
          buzzer off the screen. */}
      {showClue && (
        <div className="relative z-10 mx-4 mt-3 max-h-[24vh] shrink overflow-y-auto rounded-xl border border-edge bg-black/25 px-3 py-2.5">
          <div className="label mb-1">
            {clue.category} · {state.stake}
          </div>
          {clue.prompt ? (
            <div className="font-display text-[15px] leading-snug text-ink">{clue.prompt}</div>
          ) : (
            clueHidden && (
              <div className="font-display text-[14px] leading-snug text-muted">
                {iHoldIt ? "Answer from memory." : "Hidden while someone answers."}
              </div>
            )
          )}
          {clue.media?.kind === "image" && <img src={resolveMediaUrl(clue.media.url)} alt="" className="mt-2 max-h-40 w-full rounded-lg object-contain" />}
          {clue.media?.kind === "audio" && <audio src={resolveMediaUrl(clue.media.url)} controls className="mt-2 w-full" preload="none" />}
          {/* Not autoplayed. Everyone is looking at the TV; a dozen phones each
              playing the same clip a second out of step is the worst outcome. */}
          {clue.media?.kind === "video" && youtubeEmbed(clue.media.url) && (
            <iframe src={youtubeEmbed(clue.media.url)} title="Video clue" allow="encrypted-media; fullscreen" allowFullScreen className="mt-2 aspect-video w-full rounded-lg bg-black" />
          )}
          {clue.media?.kind === "video" && !youtubeEmbed(clue.media.url) && (
            <video src={resolveMediaUrl(clue.media.url)} controls playsInline preload="none" className="mt-2 max-h-40 w-full rounded-lg bg-black" />
          )}
          {state.revealed && clue.answer && (
            <div className="mt-2 border-t border-edge pt-2 font-display text-[15px] text-gold">{clue.answer}</div>
          )}
        </div>
      )}

      <div className={`relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-3 ${phase === "final" ? "hidden" : ""}`}>
        {phase === "lobby" && !testing ? (
          <PhoneLobby players={state.players} me={me} team={team} />
        ) : showBoard ? (
          <PhoneBoard board={state.board} />
        ) : showNitro ? (
          /* The nitro's own wait, in the buzzer's space: nobody may buzz until
             the wager is locked, so the button has nothing to do here either. */
          <div className="relative h-full w-full">
            <NitroWait clue={clue} name={nameOf(state, state.wager?.teamId ?? state.wager?.playerId)} stake={state.stake} />
          </div>
        ) : (
          <BuzzerButton
            canBuzz={canBuzz && connected}
            iHoldIt={iHoldIt || heard}
            label={testing ? (heard ? "✓" : "TEST") : iHoldIt ? "GO" : "BUZZ"}
            watching={!!tb && !inTiebreak}
            disabled={!testing && (spent || onPenalty)}
            pressed={pressed}
            onPress={press}
            onEvent={note}
            offline={!connected}
            roomy={!showClue}
          />
        )}
      </div>

      {showStanding && <Standing players={state.players} teams={state.teams} me={me} />}

      {/*
        What the television would have been doing.

        The overlays are the big screen's own, unchanged: every one of them was
        written with a `max(…px, …)` floor so it stays legible on a small panel,
        which is exactly the property needed here. The "buzzers open" banner is
        the one deliberate omission — the status line above already says it in
        words, and a second announcement of the same fact is noise on a screen
        this size.
      */}
      {noScreen && (
        <>
          <NitroSplash show={splash} />
          {/* Same corner the read-clock uses on a phone, for the same reason:
              a call is read off the clue, so the clue has to stay visible. */}
          <LifelineOverlay
            lifeline={lifeline}
            playerName={nameOf(state, lifeline?.playerId)}
            now={now}
            className="absolute bottom-[108px] right-3 z-30"
            size="58px"
          />
          <BuzzOverlay name={flash?.name} verdict={flash?.verdict} />
          <ReactionLayer items={reactions} />
          {/* Bottom corner rather than the screen's top-right, which on a phone
              is the player's own name and score. */}
          <TimerRing timer={state.timer} now={now} className="pointer-events-none absolute bottom-[108px] right-3 z-20" size="58px" />
          {state.paused && <PausedCard />}
        </>
      )}

      {debug && <Diagnostics log={log} state={state} me={me} connected={connected} rtt={rtt} wake={wake} />}

      <footer className="relative z-10 shrink-0 space-y-2 px-4 pb-5">
        {/* Something to do for everyone not answering. Hidden from whoever
            holds the buzz: their thumb belongs on the answer, not on 🔥. */}
        {state.settings?.reactions !== false && phase !== "lobby" && !iHoldIt && (
          <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="React">
            {REACTIONS.map((emoji, index) => (
              <button
                key={emoji}
                type="button"
                className="min-h-11 rounded-lg border border-edge bg-black/25 text-[22px] leading-none transition-transform duration-75 active:scale-90 active:border-gold"
                aria-label={`React ${emoji}`}
                onClick={() => {
                  send("react", { index })
                  buzz(10)
                }}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
        {phase !== "lobby" && <button
          className={`btn w-full py-2.5 ${lifeline?.playerId === me?.id ? "btn-gold" : ""}`}
          // Only while this side is answering: a call is help with an answer.
          disabled={(myPurse?.lifelines?.phone ?? 0) <= 0 || !onFloor(myRow, state)}
          onClick={() => {
            send("lifeline:request", { lifeline: "phone" })
            buzz(30)
          }}
        >
          ☎ Phone a Friend
          <span className="ml-1.5 text-[11px] opacity-70">
            {lifeline?.playerId === me?.id
              ? "· on the line"
              : onFloor(myRow, state)
                ? `· ${myPurse?.lifelines?.phone ?? 0} left`
                : "· after you buzz"}
          </span>
        </button>}

        <div className="flex items-center justify-between text-[10px] text-faint">
          {/* A player's own phone can be on camera too, and they have no use
              for the code once they are in. */}
          <span>{state.codeHidden ? "in the room" : `room ${state.code}`}</span>
          <button className="hover:text-muted" onClick={onLeave}>
            leave
          </button>
        </div>
      </footer>
    </div>
  )
}

/**
 * The phone's lobby. A dead buzzer here said "press me" before there was
 * anything to press; this says you're in, who else is, and what happens next.
 */
function PhoneLobby({ players = [], me, team }) {
  const others = players.filter((p) => p.id !== me?.id)
  return (
    <div className="flex w-full flex-col items-center gap-5 text-center">
      <motion.div initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 380, damping: 20 }}>
        <Avatar name={me?.name ?? ""} color={team?.color} size="6.5rem" />
      </motion.div>
      <div>
        <div className="font-display text-3xl text-ink">You're in{me?.name ? `, ${me.name}` : ""}</div>
        {team && (
          <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs uppercase tracking-[0.15em]" style={{ color: team.color, borderColor: team.color }}>
            {team.name}
          </div>
        )}
        <p className="mt-2 text-sm text-muted">Eyes on the big screen. The host starts when everyone's here.</p>
      </div>
      <div className="w-full max-w-sm rounded-[var(--radius-card)] border border-edge bg-panel/70 p-4 text-left">
        <div className="label mb-3">{others.length ? `In the room · ${players.length}` : "In the room"}</div>
        {others.length === 0 ? (
          <p className="text-sm text-faint">Nobody else yet. Pass the code round.</p>
        ) : (
          <ul className="flex flex-wrap gap-x-3 gap-y-2.5">
            <AnimatePresence initial={false}>
              {others.map((p) => (
                <motion.li
                  key={p.id}
                  layout
                  initial={{ opacity: 0, y: -8, scale: 0.85 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.85 }}
                  transition={{ type: "spring", stiffness: 420, damping: 26 }}
                  className={`flex items-center gap-2 text-sm text-ink ${p.connected === false ? "opacity-45" : ""}`}
                >
                  <Avatar name={p.name} size="1.75rem" />
                  <span className="max-w-[10ch] truncate">{p.name}</span>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </div>
    </div>
  )
}

/**
 * The board, on a phone, when there is no screen to put it on.
 *
 * The big screen's own grid, reused as-is rather than rewritten smaller. Its
 * tiles size their numbers from their own dimensions — which is the property
 * that makes a 6x5 grid legible in a 340px-wide box and is precisely what a
 * hand-rolled phone version would have had to reinvent. The round's name goes
 * above it because a player with no TV has nothing else to tell them the game
 * has moved on.
 */
function PhoneBoard({ board }) {
  const round = board?.round
  if (!round) return null
  return (
    <div className="flex h-full w-full min-h-0 flex-col">
      <div className="mb-1 shrink-0 text-center label">
        {round.name || "The board"}
        {board.roundCount > 1 && <span className="ml-1.5 opacity-60">· of {board.roundCount}</span>}
      </div>
      <div className="min-h-0 flex-1">
        <BoardGrid round={round} />
      </div>
    </div>
  )
}

/**
 * Who is winning, for a room that cannot look up at a scoreboard.
 *
 * One line, scrolled sideways rather than wrapped: this sits above the footer
 * on a screen whose height is already spoken for, and a standings block that
 * grows with the guest list is a standings block that eventually pushes the
 * buzzer off the bottom. Ten players scroll; they do not reflow.
 */
function Standing({ players, teams, me }) {
  // In team mode the number on the board is the side's, so show sides — a
  // player's own row would repeat their team's score once per member.
  const rows = teams?.length ? teams : (players ?? [])
  if (!rows.length) return null
  const mine = teams?.length ? teams.find((t) => t.members.includes(me?.id))?.id : me?.id

  return (
    <div className="relative z-10 shrink-0 overflow-x-auto px-4 pb-1">
      <div className="flex w-max gap-1.5">
        {rows.map((row, i) => (
          <div
            key={row.id}
            className={`flex shrink-0 items-baseline gap-1.5 rounded-lg border px-2 py-1 ${row.id === mine ? "border-gold-dim/60 bg-gold/10" : "border-edge bg-black/25"
              }`}
          >
            <span className="text-[10px] tabular-nums text-faint">{i + 1}</span>
            <span className="max-w-[9ch] truncate text-[11px] text-ink">{row.name}</span>
            <span className={`font-value text-[13px] tabular-nums ${row.score < 0 ? "text-bad" : "text-gold"}`}>{row.score}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * One enormous target. Sized to the viewport rather than a fixed pixel count
 * because the difference between a 5" phone and a 7" one is the difference
 * between winning the race and not.
 *
 * Pressing is bound to pointer *and* touch, with the first one to fire winning
 * and the other suppressed for a moment afterwards. `onPointerDown` alone looks
 * complete and is not: the in-app browsers people actually open a link in —
 * Instagram, Facebook, older Android WebViews — do not all implement Pointer
 * Events, and on those the buzzer simply did nothing. Falling back to `onClick`
 * would work but costs the ~300ms the fallback exists to avoid.
 */
function BuzzerButton({ canBuzz, iHoldIt, disabled, pressed, onPress, onEvent, offline = false, roomy = false, label = "BUZZ", watching = false }) {
  const lastFire = useRef(0)
  /** Bumped per press; the count is the key that restarts the ring. */
  const [ripple, setRipple] = useState(0)

  /**
   * Three ways in, whichever arrives first, and never `preventDefault`.
   *
   * This is the third go at making Safari work, so it is now built to not
   * depend on being right about which events a browser sends.
   *
   * - **No `preventDefault`.** It was called on `pointerdown`, and on iOS that
   *   is documented to suppress the compatibility events that follow —
   *   `touchstart`, `touchend`, `click` — and to withhold user activation. So
   *   the one line meant to make the button feel immediate was also the line
   *   removing every fallback behind it. It buys nothing here either:
   *   `touch-action: none` already rules out scrolling and double-tap zoom, and
   *   `user-select: none` rules out selection.
   * - **`click` as a backstop.** Slower, but it is the one event every browser
   *   sends for every button, and a buzz that lands 200ms late beats one that
   *   never lands. It costs nothing when the fast paths work, because of:
   * - **One press per interaction.** The window is wide enough to swallow the
   *   `click` that follows a touch even when the button is held down for a
   *   moment. A second real press inside half a second is meaningless anyway —
   *   the presser is already in the race.
   */
  const fire = (e) => {
    const now = Date.now()
    onEvent?.(e.type)
    if (now - lastFire.current < 500) return
    lastFire.current = now
    onEvent?.(`→ ${e.type}`)
    onPress()
    // Strictly after the press. A ring leaving the thumb is worth having, but
    // not one frame of it goes in front of sending the buzz.
    setRipple((n) => n + 1)
  }

  if (watching) disabled = true
  const face = iHoldIt
    ? "from-live to-[#c99411] border-live text-[#17110a]"
    : canBuzz
      ? "from-gold to-gold-deep border-gold text-[#17110a]"
      : disabled
        ? "from-[#17161f] to-[#0a090e] border-edge text-faint"
        : "from-[#241038] to-[#0d0b13] border-gold-dim/50 text-muted"

  /*
    Sized against the shorter of what the viewport allows and what the row it
    sits in has left, so the button can never be the thing that makes the page
    scroll. It takes the extra room back when the mirrored clue is turned off.
  */
  return (
    <button
      type="button"
      onPointerDown={fire}
      onTouchStart={fire}
      onClick={fire}
      onContextMenu={(e) => e.preventDefault()}
      className={`relative aspect-square ${roomy ? "w-[min(78vw,42vh,26rem)]" : "w-[min(72vw,30vh,20rem)]"
        } max-h-full select-none rounded-full border-4 bg-gradient-to-b shadow-2xl shadow-black/50 transition-transform duration-75 ${face} ${pressed ? "scale-95" : "active:scale-95"
        }`}
      style={{ touchAction: "none", WebkitUserSelect: "none", WebkitTapHighlightColor: "transparent" }}
    >
      {canBuzz && <span className="pointer-events-none absolute inset-0 rounded-full border-2 border-gold animate-pulse-ring" />}

      {/*
        A ring off the thumb on every press, armed or not.

        Deliberately not conditional on the buzz being accepted: the phone
        should confirm that it felt the press even when the press was early or
        the player is already spent, because "did that register?" is the
        question someone asks a second before pressing four more times.
      */}
      {ripple > 0 && (
        <span key={ripple} className="pointer-events-none absolute inset-0 rounded-full border-2 border-gold animate-ripple" />
      )}

      {/*
        Gloss, clipped to the face.

        It was a flat white slab with a blur on it, and the blur had nothing to
        stop it: it smeared past the rim and washed the top third of the button
        into grey, which read as a rendering fault rather than a highlight. The
        wrapper clips it to the circle — and has to be a wrapper, because the
        pulse ring above scales to 1.35 and must not be clipped with it. Fading
        to nothing downward is what makes it look like light on a curve instead
        of paint.
      */}
      <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-full">
        <span className="absolute inset-x-[14%] top-[4%] h-[30%] rounded-[50%] bg-gradient-to-b from-white/28 via-white/10 to-transparent blur-lg" />
      </span>
      <span className="relative font-display uppercase leading-none tracking-[0.08em]" style={{ fontSize: "clamp(28px, min(12vw, 7vh), 72px)" }}>
        {label}
      </span>
      {offline && (
        <span className="pointer-events-none absolute inset-x-0 bottom-[18%] text-center text-[0.7rem] uppercase tracking-widest text-bad">
          offline · press still counts
        </span>
      )}
    </button>
  )
}


/**
 * The answer, typed by whoever buzzed.
 *
 * Sent as they type rather than only on submit: the host is watching this
 * appear and will often act on a half-typed word they can already see is right,
 * which is faster than the room waiting for someone to find the send button.
 */
function SurveySay({ send, said }) {
  const [text, setText] = useState(said ?? "")
  return (
    <div className="relative z-10 mx-4 mt-3 rounded-xl border border-live/60 bg-live/10 px-3 py-2.5">
      <div className="label mb-1 text-live">Your answer</div>
      <input
        className="field text-center font-display text-lg"
        autoFocus
        maxLength={60}
        value={text}
        placeholder="Say it here"
        onChange={(e) => {
          setText(e.target.value)
          send("survey:say", { text: e.target.value })
        }}
      />
    </div>
  )
}
