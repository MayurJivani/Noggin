import { useEffect, useRef, useState } from "react"
import { useCountdown } from "../../lib/useRoom"
import { resolveMediaUrl, youtubeEmbed } from "../../lib/mediaUrl"
import { controllerUrl, cardsUrl } from "../../lib/net"
import { getRelayOrigin } from "../../lib/mediaUrl"
import { BOARD_CUES, SAMPLES_ENABLED } from "../../lib/sfx"
import { announceRoom } from "../../lib/knockJoin"
import { nameOf, rows as sideRows } from "../../lib/sides"
import { JoinCard } from "../ui/JoinCard"
import { QrBlock } from "../ui/QrBlock"
import { PlayerRoster } from "./PlayerRoster"

/**
 * Part two of the host's night: running the game.
 *
 * The layout is deliberately unglamorous — this screen is read at a glance,
 * under pressure, while talking. The one thing it does own is the answer,
 * which nobody else in the building can see.
 */
export function GameControl({ state, send, now, requests, code, savedAt, controllerKey }) {
  const { phase, board, clue, players, buzzer, timer, lifeline } = state
  const contenders = sideRows(state)

  const [soundBroadcasting, setSoundBroadcasting] = useState(false)
  const txRef = useRef(null)

  // The desk's own speakers saying the room code, for the people queuing at the
  // laptop rather than looking at the projector. Nothing to fetch or rotate:
  // the tone carries the code itself and simply runs until switched off.
  useEffect(() => {
    let live = true
    const stop = () => {
      txRef.current?.stop()
      txRef.current = null
    }
    if (!soundBroadcasting || !code) {
      stop()
      return
    }

    announceRoom(code)
      .then((tx) => (live ? (txRef.current = tx) : tx.stop()))
      .catch((err) => console.warn("[knock] host broadcast failed:", err))

    return () => {
      live = false
      stop()
    }
  }, [soundBroadcasting, code])

  // Space to arm/lock, Y/N to judge, Enter to move on. Hosts end up driving
  // this with one hand while holding a microphone with the other.
  useEffect(() => {
    const onKey = (e) => {
      const tag = e.target?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA" || e.target?.isContentEditable) return
      if (e.key === " ") {
        e.preventDefault()
        send(buzzer.armed ? "buzzer:lock" : "buzzer:arm")
      } else if (e.key === "y" || e.key === "Y") send("judge", { correct: true })
      else if (e.key === "n" || e.key === "N") send("judge", { correct: false })
      else if ((e.key === "z" || e.key === "Z") && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        send("judge:undo")
      }
      else if (e.key === "r" || e.key === "R") send("clue:reveal")
      else if (e.key === "p" || e.key === "P") send(state.paused ? "game:resume" : "game:pause")
      else if ((e.key === "h" || e.key === "H") && state.timer) send(state.timer.endsAt ? "timer:hold" : "timer:release")
      else if (e.key === "Enter") send("clue:close")
      else if (e.key === "Escape") send("buzzer:reset")
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [send, buzzer.armed, state.paused, state.timer])

  // Stacked on a phone, so it scrolls rather than squeezing every panel into one screen.
  return (
    <div className="grid min-h-0 flex-none grid-cols-1 gap-3 lg:flex-1 lg:grid-cols-[minmax(300px,30%)_minmax(0,1fr)_300px] 2xl:grid-cols-[minmax(380px,32%)_minmax(0,1fr)_minmax(340px,20%)]">
      <MiniBoard state={state} send={send} />

      <div className="flex min-h-0 flex-col gap-3">
        <StagePanel state={state} send={send} now={now} />
        <BuzzerPanel state={state} send={send} now={now} />
        <Soundboard state={state} send={send} />
      </div>

      <div className="flex min-h-0 flex-col gap-3">
        <PlayerRoster
          players={players}
          teams={state.teams}
          send={send}
          buzzer={buzzer}
          lifeline={lifeline}
          requests={requests}
          stake={state.stake}
          code={code}
        />
        {/*
          Ordered by how often a host reaches for it, not by topic.

          This panel had eleven controls stacked at equal weight and came out
          688px tall in a 654px viewport — so the one thing below the fold was
          the *clock*, pushed there by six things you touch once before the
          doors open. Setup is now behind a disclosure and the everyday
          controls are the panel.
        */}
        {/*
          Capped, and scrolls itself.

          Both panels share this column under `min-h-0`, so a growing one takes
          its space from the other — and opening all three drawers squeezed the
          player roster to two pixels, which is the panel you judge people in.
          Better for the drawer to scroll than for the roster to vanish.
        */}
        <div className="panel max-h-[58%] shrink-0 overflow-y-auto p-3">
          <TimerControls send={send} timer={timer} now={now} />

          <Drawer title="Invites and access">
            <Toggle
              on={soundBroadcasting}
              onClick={() => setSoundBroadcasting(!soundBroadcasting)}
              label={
                <span className="flex items-center gap-2">
                  Announce by sound
                  <span className="rounded-full border border-gold-dim px-1.5 text-[9px] font-bold uppercase tracking-wider text-gold">Beta</span>
                </span>
              }
              hint={
                soundBroadcasting
                  ? "This machine's speakers are carrying the code. The big screen does it too, in the lobby."
                  : "Phones on the player page can hear the room code. Needs HTTPS on their side."
              }
            />
            {/*
              Streamer mode sits with the sound because they are one decision.
              Hiding the code with no other way in means reading it aloud to
              every latecomer; the tone with the code still on screen is a
              convenience nobody asked for.
            */}
            <Toggle
              className="mt-2"
              on={!!state.settings.streamer}
              onClick={() => send("settings:set", { settings: { streamer: !state.settings.streamer } })}
              label="Streamer mode"
              hint={
                state.settings.streamer
                  ? "Code and QR withheld from the big screen, scoreboard and podiums."
                  : "Code and QR are on the big screen, where a camera can read them."
              }
            />
            <ControllerInvite send={send} controllerKey={controllerKey} code={code} />
          </Drawer>

          {/*
            Mirroring is the one setting here that genuinely comes up mid-game
            — a clue with a picture the room should look at together, or a
            suspicion that phones are being read instead of the screen — so it
            gets its own drawer rather than being buried under "Joining".
          */}
          <Drawer title="Phone display">
            {/*
              First, because it decides whether the two below it mean anything.
              A host without a TV is not configuring a mirror — they are telling
              the room where the game is, and everything else follows from that.
            */}
            <Toggle
              on={!!state.settings.noScreen}
              onClick={() => send("settings:set", { settings: { noScreen: !state.settings.noScreen } })}
              label="No TV in the room"
              hint={
                state.settings.noScreen
                  ? "Each phone draws the board, the standings and every clue."
                  : "Phones are buzzers. The board lives on the big screen."
              }
            />
            {/*
              Hidden rather than disabled while there is no TV. Both of these
              take the clue off the phones on the grounds that the big screen
              still has it, which is exactly the assumption that has just been
              removed — the relay ignores them there, and a toggle that does
              nothing is worse than one that is not offered.
            */}
            {!state.settings.noScreen && (
              <>
                <Toggle
                  className="mt-2"
                  on={state.settings.mirrorClue !== false}
                  onClick={() => send("settings:set", { settings: { mirrorClue: state.settings.mirrorClue === false } })}
                  label="Clue on phones"
                  hint={
                    state.settings.mirrorClue !== false
                      ? "Anyone who can't see the TV can read along."
                      : "Never sent to them, and their buzzer is bigger for it."
                  }
                />
                {/* Only worth offering when there is a clue on the phones to
                    take away. With mirroring off it would toggle nothing. */}
                {state.settings.mirrorClue !== false && (
                  <Toggle
                    className="mt-2"
                    on={!!state.settings.hideOnBuzz}
                    onClick={() => send("settings:set", { settings: { hideOnBuzz: !state.settings.hideOnBuzz } })}
                    label="Hide clue once buzzed"
                    hint={
                      state.settings.hideOnBuzz
                          ? "Buzz and the words go from both the TV and phones, so you answer from memory."
                          : "Whoever buzzed can keep reading it while they think."
                    }
                  />
                )}
                <Toggle
                  className="mt-2"
                  on={!state.settings.pauseOnBuzz}
                  onClick={() => send("settings:set", { settings: { pauseOnBuzz: !state.settings.pauseOnBuzz } })}
                  label="Keep media playing on buzz"
                  hint={
                    state.settings.pauseOnBuzz
                      ? "A buzz pauses the clip on the TV. Big screen ▶ Play carries on."
                      : "The clip plays on while they answer."
                  }
                />
              </>
            )}
          </Drawer>

          <Drawer title="Save and reset">
            {/* Only once there is something to take away. The relay writes the
                record when the running order has nothing left to offer, which
                is also when this becomes true. */}
            {phase === "ended" && <ResultsLink />}
            <SaveControls send={send} savedAt={savedAt} code={code} />
            <div className="mt-2.5 space-y-1.5 border-t border-edge/60 pt-2.5">
              <button
                className="btn w-full py-1.5 text-[11px] hover:border-bad hover:text-bad"
                disabled={contenders.length === 0}
                onClick={() => confirm("Set every score to 0? Played clues stay played.") && contenders.forEach((c) => send("score:set", { playerId: c.id, score: 0 }))}
              >
                Zero all scores
              </button>
              <button
                className="btn w-full py-1.5 text-[11px] hover:border-bad hover:text-bad"
                onClick={() => confirm("Reset scores and reopen every clue?") && send("game:reset")}
              >
                Reset scores and clues
              </button>
              <DeleteRoom send={send} code={code} players={players.length} />
            </div>
          </Drawer>
        </div>
      </div>
    </div>
  )
}

/**
 * A section that stays shut until it is wanted.
 *
 * `<details>` rather than a `useState` toggle: open and closed without a
 * re-render, keyboard-reachable and announced to a screen reader for free, and
 * it keeps working inside a column that scrolls. The alternative was another
 * piece of state on a component that already has plenty.
 *
 * Closed by default, all of them. A host opens one of these before the doors
 * open or when something has gone wrong, and on both occasions they are
 * looking for it rather than glancing at it.
 */
function Drawer({ title, children }) {
  return (
    <details className="group mt-2.5 border-t border-edge/60 pt-2">
      <summary className="label flex cursor-pointer list-none select-none items-center gap-1.5 transition-colors hover:text-ink">
        <span className="text-[8px] leading-none transition-transform group-open:rotate-90">▶</span>
        {title}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  )
}

/** A setting that is on or off, with the consequence written under it. */
function Toggle({ on, onClick, label, hint, className = "" }) {
  return (
    <div className={className}>
      <button role="switch" aria-checked={on} className="flex w-full items-center justify-between gap-2 py-1 text-left text-[13px] text-ink" onClick={onClick}>
        {label}
        <span className={`relative h-5 w-9 shrink-0 rounded-full border transition-colors ${on ? "border-gold bg-gold/30" : "border-edge bg-black/30"}`}>
          <span className={`absolute top-[2px] h-3.5 w-3.5 rounded-full transition-[left,background-color] duration-200 ease-[var(--ease-out-back)] ${on ? "left-[18px] bg-gold" : "left-[2px] bg-faint"}`} />
        </span>
      </button>
      <div className="text-[11px] leading-snug text-faint">{hint}</div>
    </div>
  )
}

/**
 * The night, to take away.
 *
 * Fetched rather than pushed down the socket: it is written once at the end and
 * read at most once, so putting it in every projection would be paying for it
 * all evening. The CSV is the useful half — a scoreboard's natural next stop is
 * a spreadsheet — and the JSON is there for anything else.
 */
function ResultsLink() {
  const [result, setResult] = useState(null)

  useEffect(() => {
    let live = true
    fetch(`${getRelayOrigin()}/results`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => live && setResult(j?.results?.[0] ?? null))
      .catch(() => { })
    return () => {
      live = false
    }
  }, [])

  if (!result) return null
  return (
    <div className="mb-2">
      <div className="label mb-1.5">The night</div>
      <a
        className="btn btn-gold flex w-full items-center justify-center py-1.5 text-[11px]"
        href={`${getRelayOrigin()}/results/${encodeURIComponent(result.id)}.csv`}
      >
        Download the scores
      </a>
      <div className="mt-1 text-[10px] leading-snug text-faint">
        Final standings and every clue — including the ones nobody got, which the scoreboard cannot tell you.
      </div>
    </div>
  )
}

/**
 * A typed wager, held inside what the side is actually allowed to stake.
 *
 * The relay enforces this too — `maxWager` is the authority — but silently
 * clamping a number the host typed is worse than showing them the one that
 * will be used. Blank stays blank so the field can be cleared.
 */
const clampWager = (raw, max) => Math.max(0, Math.min(Math.floor(Number(raw) || 0), max))

/** The grid, small. This is how the host picks — the big screen just follows. */
function MiniBoard({ state, send }) {
  /*
    Browsable, not just the round in play.

    The desk is already sent the whole board — it needs it to adopt a resumed
    game — so paging between rounds costs nothing but a state variable, and a
    host who wants to check what is coming, or glance back at what a round
    contained, no longer has to open the builder and lose the desk.

    Only the live round's tiles are clickable. Making the others pickable would
    be a second way to jump the running order, which is the thing the relay now
    exists to stop.
  */
  const liveIndex = state.roundIndex
  const all = state.rawBoard?.rounds ?? []
  const [view, setView] = useState(liveIndex)
  // Follow the game when it moves on, rather than stranding the host on the
  // round they were reading.
  useEffect(() => setView(liveIndex), [liveIndex])

  const viewing = Math.min(Math.max(view, 0), Math.max(all.length - 1, 0))
  const round = all[viewing] ?? state.board.round
  const onLive = viewing === liveIndex
  const live = state.phase === "board" && onLive
  if (!round) return null

  const cols = round.categories.length
  const rows = round.values.length
  const left = round.categories.reduce((n, c) => n + c.clues.filter((cl) => cl.status !== "played").length, 0)

  return (
    <div className="panel flex min-h-0 flex-col">
      <div className="flex items-baseline gap-2 border-b border-edge px-3 py-2">
        {all.length > 1 && (
          <button
            className="text-[0.8rem] text-faint transition-colors hover:text-gold disabled:opacity-25"
            disabled={viewing === 0}
            onClick={() => setView(viewing - 1)}
            title="Previous round"
          >
            ◀
          </button>
        )}
        <span className="label">{round.name}</span>
        {all.length > 1 && <span className="text-[0.7rem] tabular-nums text-faint">{viewing + 1}/{all.length}</span>}
        {all.length > 1 && (
          <button
            className="text-[0.8rem] text-faint transition-colors hover:text-gold disabled:opacity-25"
            disabled={viewing >= all.length - 1}
            onClick={() => setView(viewing + 1)}
            title="Next round"
          >
            ▶
          </button>
        )}
        {/* Which round the room is actually on, when it is not this one. */}
        {!onLive && (
          <button
            className="rounded border border-live/60 px-1.5 text-[0.6rem] uppercase tracking-wide text-live transition-colors hover:bg-live/10"
            onClick={() => setView(liveIndex)}
            title="Back to the round in play"
          >
            back to live
          </button>
        )}
        <span className="ml-auto text-[0.7rem] text-faint">{onLive ? `${left} left` : "not in play"}</span>
      </div>

      {/*
        The grid fills the panel instead of sitting at the top of it in 32px
        rows. This is the control the host actually drives the game with, and
        it was the smallest thing on a 1700px screen while the column beside it
        held an acre of nothing. Rows are `1fr`, so the board grows to whatever
        height it is given and the tiles come with it.
      */}
      <div className="min-h-0 flex-1 p-2">
        <div
          className="grid h-full gap-1"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            gridTemplateRows: `auto repeat(${rows}, minmax(0, 1fr))`,
          }}
        >
          {round.categories.map((cat) => (
            <div
              key={cat.id}
              className="flex items-end justify-center px-0.5 pb-1 text-center uppercase leading-[1.15] text-muted"
              style={{ fontSize: `clamp(9px, ${Math.max(0.5, 1.1 - cols * 0.05)}vw, 13px)` }}
              title={cat.title}
            >
              {/* Two lines rather than an ellipsis: "8TH GRADE T…" is not a
                  category, and the host has to recognise it at a glance. */}
              <span className="line-clamp-2">{cat.title || "—"}</span>
            </div>
          ))}
          {round.values.map((_, qi) =>
            round.categories.map((cat, ci) => {
              const clue = cat.clues[qi]
              if (!clue) return <div key={`${ci}-${qi}`} />
              const played = clue.status === "played"
              const active = state.clue && state.clue.catIndex === ci && state.clue.clueIndex === qi
              return (
                <button
                  key={clue.id}
                  disabled={played || !live}
                  onClick={() => send("clue:select", { catIndex: ci, clueIndex: qi })}
                  title={clue.prompt || ""}
                  style={{ fontSize: `clamp(12px, ${Math.max(0.7, 1.7 - cols * 0.08)}vw, 26px)` }}
                  className={`relative min-h-[2rem] rounded-lg border font-value tabular-nums transition-[background-color,border-color,transform] duration-150 active:scale-[0.97] ${active
                      ? "border-gold bg-gold text-onyx shadow-[0_0_18px_rgba(242,201,107,0.35)]"
                      : played
                        ? "border-transparent bg-black/30 text-gold-dim/40 line-through decoration-gold-dim/30"
                        : live
                          ? "border-edge bg-gradient-to-b from-panel-3 to-panel text-gold shadow-[inset_0_1px_0_rgba(242,201,107,0.08)] hover:border-gold-dim hover:from-royal hover:to-panel"
                          : "border-edge/60 bg-panel-2 text-gold/40"
                    }`}
                >
                  {clue.value}
                  {clue.nitro && !played && <span className="absolute right-1 top-0.5 text-[0.6rem] text-live">✦</span>}
                </button>
              )
            }),
          )}
        </div>
      </div>
    </div>
  )
}

/** The clue, the answer, and whatever the room is currently waiting on. */
function StagePanel({ state, send, now }) {
  const { phase, clue, players, wager } = state
  // Whoever can take the clue: a person, or a team on team night.
  const contenders = sideRows(state)
  const [wagerAmount, setWagerAmount] = useState("")
  const [wagerPlayer, setWagerPlayer] = useState("")

  useEffect(() => {
    if (phase === "wager") {
      /*
        Nobody preselected, deliberately.

        `contenders` is the scoreboard, so the first entry is whoever is
        *winning* — which has nothing to do with who found the tile. Defaulting
        to them put the leader's name on the big screen as the finder before the
        host had looked at the room, and a default that is wrong most of the
        time is worse than no default: it turns a decision into a correction.
      */
      setWagerAmount("")
      setWagerPlayer("")
    }
    /*
      Only the phase and the clue, deliberately.

      `contenders` is rebuilt from `state` on every broadcast — and the relay
      broadcasts on a lag ping every few seconds — so listing it here re-ran
      this effect and wiped the host's choice moments after they made it. The
      symptom was a wager that could not be typed: the amount field stays shut
      until somebody is picked, and the pick kept undoing itself.
    */
  }, [phase, clue?.id])

  if (phase === "lobby") {
    return (
      <Empty>
        <div className="w-full max-w-md text-center">
          <div className="font-display text-xl text-gold">Ready when you are.</div>
          <p className="mx-auto mt-2 max-w-sm text-[12px] text-muted">
            Players join with the room code. Open the board when everyone's in. The big screen follows this desk.
          </p>
          <div className="mt-4 flex justify-center">
            <JoinCard code={state.code} size={120} compact />
          </div>
          <BuzzerCheck state={state} send={send} />
        </div>
      </Empty>
    )
  }

  if (phase === "final") return <FinalControls state={state} send={send} />

  if (phase === "tiebreak") return <TiebreakControls state={state} send={send} />
  if (phase === "survey")
    return state.survey?.mode === "turns" ? (
      <SurveyTurnControls state={state} send={send} f={state.survey} now={now} />
    ) : (
      <SurveyControls state={state} send={send} f={state.survey} />
    )

  if (phase === "intermission" || phase === "ended") {
    const top = contenders[0]
    const champion = state.winner ? contenders.find((c) => c.id === state.winner) : null
    const tied = state.tied ?? null

    return (
      <Empty>
        <div className="text-center">
          <div className="font-display text-xl text-gold">{phase === "ended" ? "That's the game." : "Round cleared."}</div>

          {champion ? (
            <div className="mt-2 text-[13px] text-muted">
              Winner on the tie-break: <span className="text-ink">{champion.name}</span>
            </div>
          ) : (
            top && (
              <div className="mt-2 text-[13px] text-muted">
                {phase === "ended" ? "Winner: " : "Leading: "}
                <span className="text-ink">{top.name}</span> on <span className="font-value text-gold">{top.score}</span>
              </div>
            )
          )}

          {/*
            Two different play-offs, and saying which is which matters: one
            decides who plays a round, the other decides who won the night.
            They can never be offered at the same time.
          */}
          {state.cut && (
            <div className="mx-auto mt-3 max-w-sm rounded-xl border border-live/60 bg-live/10 px-4 py-3">
              <div className="font-display text-live">Level for the last seat.</div>
              <div className="mt-1 text-[12px] text-muted">
                {state.cut.contested.map((id) => contenders.find((c) => c.id === id)?.name ?? "?").join(" and ")} are level, and
                only {state.cut.seats === 1 ? "one" : state.cut.seats} can go through to the survey.
              </div>
              <button className="btn btn-gold mt-3 px-5 py-2 animate-pop" onClick={() => send("tiebreak:open")}>
                Play off for the seat
              </button>
            </div>
          )}

          {tied && (
            <div className="mx-auto mt-3 max-w-sm rounded-xl border border-live/60 bg-live/10 px-4 py-3">
              <div className="font-display text-live">It's a tie.</div>
              <div className="mt-1 text-[12px] text-muted">
                {tied.map((id) => contenders.find((c) => c.id === id)?.name ?? "?").join(" and ")} are level
                {state.played?.survey ? " on survey points" : ""}.
              </div>
              <button className="btn btn-gold mt-3 px-5 py-2 animate-pop" onClick={() => send("tiebreak:open")}>
                Play a tie-break
              </button>
            </div>
          )}

          {/* Before the winner's tie-break, not after: this round decides the
              night on its own points, so a tie settled ahead of it would be
              settled on a scoreboard the survey does not use. */}
          {state.survey?.offered && (
            <div className="mx-auto mt-3 max-w-sm rounded-xl border border-gold-deep/60 bg-royal/30 px-4 py-3">
              <div className="font-display text-gold">One more round</div>
              <div className="mt-1 text-[12px] text-muted">
                {state.survey.count} question{state.survey.count === 1 ? "" : "s"}, played by the top two — and scored on its
                own points, not the quiz total.
              </div>
              <button className="btn btn-gold mt-3 px-5 py-2" onClick={() => send("survey:open")}>
                Play the survey round
              </button>
            </div>
          )}

          {/*
            One call to action, chosen by the relay's running order rather than
            by this screen. Both buttons used to render together at an
            intermission, so "Play the final" sat next to "Start next round"
            with three rounds still on the board — and after the last round
            neither appeared, which made a compulsory final unreachable from
            the desk.
          */}
          <div className="mt-4 flex justify-center gap-2">
            {phase === "intermission" && state.roundIndex < state.board.roundCount - 1 && (
              <button className="btn btn-gold px-6 py-2.5" onClick={() => send("round:next")}>
                Start next round
              </button>
            )}
            {state.next === "final" && (
              <button className="btn btn-gold px-6 py-2.5 animate-pop" onClick={() => send("final:open")}>
                ✦ Play the final
              </button>
            )}
          </div>
        </div>
      </Empty>
    )
  }

  if (phase === "board" || !clue) {
    const here = players.filter((p) => p.connected).length
    return (
      <Empty>
        <div className="w-full max-w-md text-center">
          <div className="label">Your pick</div>
          <div className="mt-1 font-display text-2xl text-ink">Choose a tile from the board.</div>
          <p className="mt-1.5 text-[12px] text-muted">
            {here} of {players.length} {players.length === 1 ? "player" : "players"} connected · {state.board.round?.name ?? "this round"}
          </p>
          <dl className="mx-auto mt-5 grid max-w-xs grid-cols-2 gap-x-4 gap-y-2 text-left text-[12px]">
            {[
              ["space", "Open / lock buzzer"],
              ["Y · N", "Right / wrong"],
              ["R", "Reveal answer"],
              ["enter", "Close clue"],
              ["P", "Pause game"],
              ["ctrl Z", "Undo ruling"],
            ].map(([k, what]) => (
              <div key={k} className="flex items-center gap-2">
                <dt className="shrink-0">
                  <Kbd>{k}</Kbd>
                </dt>
                <dd className="text-muted">{what}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Empty>
    )
  }

  if (phase === "wager") {
    /*
      Kept in step with `maxWager` on the relay, which is what actually enforces
      it — this only decides what the box offers. A thousand for anyone, the
      round's top tile if that is bigger, and above both the size of your score
      whichever side of zero it sits: a side on -2500 is exactly who a nitro is
      for, and capping them at the floor left the catch-up mechanic unable to
      catch anyone up.
    */
    const score = contenders.find((c) => c.id === wagerPlayer)?.score ?? 0
    const max = Math.max(1000, Math.abs(score), ...(state.board.round?.values ?? [0]))
    return (
      <div className="panel flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6">
        <div className="font-display text-2xl text-live animate-glow">NOGGIN&rsquo; NITRO</div>
        <div className="text-[12px] text-muted">{state.teams ? "Which team found it, and what are they risking?" : "Who found it, and what are they risking?"}</div>
        {/* Tell the room as the host picks, not when the bet is locked — the
            big screen has a name to put up for the whole wager instead of
            asking who found it long after everyone knows. */}
        {/* By name, not by score. The host is hunting for one person in a
            list; ordering it by the standings makes that harder and puts the
            leader under the cursor, which is how the wrong name got picked. */}
        <select
          className="field max-w-xs"
          value={wagerPlayer}
          onChange={(e) => {
            setWagerPlayer(e.target.value)
            // Tell the room as the host picks, so the big screen has a name up
            // for the whole wager instead of asking who found it.
            if (e.target.value) send("wager:who", { playerId: e.target.value })
          }}
        >
          <option value="">{state.teams ? "Which team found it?" : "Who found it?"}</option>
          {[...contenders]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} — {c.score}
              </option>
            ))}
        </select>

        {/*
          The amount, once there is somebody to bet it. Disabled until then
          because the cap depends on whose score it is, so a number typed first
          would be measured against the wrong ceiling.
        */}
        <div className="flex w-full max-w-xs items-center gap-2">
          <input
            type="number"
            className="field font-value text-lg"
            min={0}
            max={max}
            disabled={!wagerPlayer}
            placeholder={wagerPlayer ? `up to ${max}` : "pick who found it first"}
            value={wagerAmount}
            onChange={(e) => setWagerAmount(e.target.value)}
            onBlur={() => wagerAmount !== "" && setWagerAmount(String(clampWager(wagerAmount, max)))}
            onKeyDown={(e) => e.key === "Enter" && wagerPlayer && send("wager:set", { playerId: wagerPlayer, amount: clampWager(wagerAmount, max) })}
          />
        </div>

        {/* The three amounts a host actually reaches for, so the common case is
            one tap rather than typing a number with a microphone in hand. */}
        <div className="flex flex-wrap justify-center gap-1.5">
          {[...new Set([state.stake, 1000, max])]
            .filter((v) => v > 0 && v <= max)
            .sort((a, b) => a - b)
            .map((v) => (
              <button
                key={v}
                className={`btn px-3 py-1 text-[12px] ${Number(wagerAmount) === v ? "btn-gold" : ""}`}
                disabled={!wagerPlayer}
                onClick={() => setWagerAmount(String(v))}
              >
                {v === max ? `max ${v}` : v === state.stake ? `tile ${v}` : v}
              </button>
            ))}
        </div>

        <button
          className="btn btn-gold px-6"
          disabled={!wagerPlayer || wagerAmount === ""}
          onClick={() => send("wager:set", { playerId: wagerPlayer, amount: clampWager(wagerAmount, max) })}
        >
          Lock in wager
        </button>
        <button className="btn px-3 py-1 text-[11px]" onClick={() => send("clue:close")}>
          Skip clue
        </button>
      </div>
    )
  }

  /*
    Who a ✓ or ✕ lands on.

    Usually whoever holds the buzz. A team nitro has no holder — the clue is the
    side's and any of them may say it — so the wagering team stands in, which is
    what keeps the one-keypress ruling working on team night.
  */
  const onTheHook = state.buzzer.winner ?? (wager ? (wager.teamId ?? wager.playerId) : null)
  const holderName = nameOf(state, onTheHook)
  const wagerName = wager ? nameOf(state, wager.teamId ?? wager.playerId) : null

  return (
    <div className="panel flex min-h-0 flex-1 flex-col p-4">
      <div className="flex items-center gap-2">
        <span className="label">{clue.category}</span>
        <span className="font-value text-2xl text-gold">{state.stake}</span>
        {clue.nitro && <span className="text-[10px] text-live">✦ Noggin&rsquo; Nitro</span>}
        {wagerName && <span className="text-[10px] text-muted">· {wagerName} wagered {wager.amount}</span>}
        <div className="ml-auto flex gap-1.5">
          {state.canUndo && (
            <button className="btn hover:border-live hover:text-live" onClick={() => send("judge:undo")} title="Take back the last ruling">
              ↩ Undo ruling <Kbd>⌘z</Kbd>
            </button>
          )}
          <button className="btn" onClick={() => send("clue:reveal")} disabled={state.revealed}>
            Reveal answer <Kbd>r</Kbd>
          </button>
          <button className="btn btn-gold" onClick={() => send("clue:close")}>
            Close clue <Kbd>⏎</Kbd>
          </button>
        </div>
      </div>

      {/*
        Centred, and sized to be read aloud from a laptop at arm's length. This
        used to pin a 17px line to the top of a panel most of a screen tall, so
        the two things the host is actually looking at sat in one corner with an
        acre of nothing under them.
      */}
      <div className="mt-3 flex min-h-0 flex-1 flex-col justify-center overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl">
          <div className="font-display text-xl leading-snug text-ink 2xl:text-3xl">
            {clue.prompt || <span className="text-faint">(no clue text)</span>}
          </div>
          {clue.media && <MediaPreview media={clue.media} />}

          <div className="mt-4 rounded-lg border border-good/40 bg-good/10 px-4 py-3">
            <div className="label mb-1" style={{ color: "var(--color-good)" }}>
              Answer {state.revealed && "· on screen"}
            </div>
            <div className="text-lg font-semibold text-ink 2xl:text-2xl">
              {clue.answer || <span className="text-faint">(none recorded)</span>}
            </div>
          </div>
          {clue.answerMedia && <MediaPreview media={clue.answerMedia} />}
          {[clue.media, clue.answerMedia].some((m) => m && m.kind !== "image") && (
            <div className="mt-3 flex items-center gap-1.5">
              <span className="label mr-1">Big screen</span>
              {[
                ["play", "▶ Play"],
                ["pause", "❚❚ Pause"],
                ["restart", "⟲ Restart"],
              ].map(([action, text]) => (
                <button key={action} className="btn px-2.5 py-1.5 text-[11px]" onClick={() => send("media:control", { action })}>
                  {text}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {holderName && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-live bg-live/10 px-4 py-3 animate-pop">
          <span className="font-display text-xl text-live 2xl:text-2xl">{holderName}</span>
          <span className="text-xs text-muted">has the floor</span>
          <AnswerClock timer={state.timer} now={now} send={send} />
          <div className="ml-auto flex gap-2">
            <button className="btn btn-good px-5 py-2.5 text-sm" onClick={() => send("judge", { correct: true })}>
              Correct <Kbd>y</Kbd>
            </button>
            <button className="btn btn-bad px-5 py-2.5 text-sm" onClick={() => send("judge", { correct: false })}>
              Wrong <Kbd>n</Kbd>
            </button>
          </div>
          {/* The clock ran out and the host asked to make this call (`timeoutAsk`). */}
          {state.timedOut && (
            <div className="flex w-full flex-wrap items-center gap-2 border-t border-live/30 pt-2 text-xs">
              <span className="text-bad">Time's up.</span>
              <span className="text-muted">Deduct {state.stake}, or let it go and reopen?</span>
              <div className="ml-auto flex gap-2">
                <button className="btn btn-bad px-3 py-1.5 text-xs" onClick={() => send("judge", { correct: false })}>
                  Wrong, deduct <Kbd>n</Kbd>
                </button>
                <button className="btn px-3 py-1.5 text-xs" onClick={() => send("buzzer:reopen")}>
                  No deduction, reopen
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Sudden death.
 *
 * The tied sides and nobody else, one clue, first correct answer takes it.
 * Nothing is scored — the scores were level and they stay level; what this
 * produces is a winner, which is a different fact.
 */
function TiebreakControls({ state, send }) {
  const tb = state.tiebreak
  const rows = sideRows(state)
  const name = (id) => rows.find((r) => r.id === id)?.name ?? "?"
  const left = tb.contenders.filter((id) => !tb.spent.includes(id))
  const holder = nameOf(state, state.buzzer.winner)
  const exhausted = left.length === 0

  /*
    Whether winning this pays.

    Set before the ruling rather than offered as a second pair of buttons: the
    host decides how the night ends once, and then rules on the answer with the
    same two buttons they have used all evening. The buttons say what they will
    do, so the choice is never invisible at the moment it is applied.

    Only on the play-off for the game itself. A cut buys a seat in the survey,
    and paying for it would move the quiz scoreboard on a race for the right to
    play — `takeTiebreak` leaves down that branch before anything is paid, so
    the relay refuses it whatever this sends.
  */
  const [bonus, setBonus] = useState(false)
  const payable = tb.purpose !== "cut"
  const pays = payable && bonus

  return (
    <div className="panel flex min-h-0 flex-1 flex-col p-4">
      <div className="flex items-center gap-2">
        <span className="label text-live">Tie-break{tb.round > 1 ? ` · round ${tb.round}` : ""}</span>
        <span className="text-[11px] text-muted">{tb.contenders.map(name).join(" v ")}</span>
        <div className="ml-auto flex gap-1.5">
          <button className={`btn ${state.buzzer.armed ? "" : "btn-gold"}`} disabled={exhausted} onClick={() => send("buzzer:arm")}>
            Open buzzer <Kbd>space</Kbd>
          </button>
          <button className="btn" disabled={state.revealed} onClick={() => send("clue:reveal")}>
            Reveal answer
          </button>
        </div>
      </div>

      {/* A game that ends level with the winner recorded in a field nobody can
          see reads as a tie on the results screen. This is the other option. */}
      {payable && (
        <button
          className={`mt-2 btn w-full py-1.5 text-[11px] ${pays ? "btn-gold" : ""}`}
          onClick={() => setBonus(!bonus)}
        >
          {pays ? "Winner takes 100" : "Winner takes nothing"}
          <span className="ml-1.5 opacity-70">
            {pays ? "· the scores will show who won" : "· the scores stay level, as they were"}
          </span>
        </button>
      )}

      <div className="mt-3 flex min-h-0 flex-1 flex-col justify-center overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl">
          {tb.hasClue ? (
            <>
              <div className="font-display text-xl leading-snug text-ink 2xl:text-3xl">{state.clue?.prompt}</div>
              <div className="mt-4 rounded-lg border border-good/40 bg-good/10 px-4 py-3">
                <div className="label mb-1" style={{ color: "var(--color-good)" }}>
                  Answer
                </div>
                <div className="text-lg font-semibold text-ink 2xl:text-2xl">{state.clue?.answer}</div>
              </div>
            </>
          ) : (
            <p className="text-center text-[13px] text-muted">
              {tb.clueIndex > 0
                ? "The written tie-breaks are used up — read one out, then arm the buzzer. A night can need two, plus a rerun."
                : "No tie-break clue was written, so read one out — then arm the buzzer."}{" "}
              Write them on the <span className="text-ink">⚖ Tie-break</span> tab to have them here next time.
            </p>
          )}

          {tb.spent.length > 0 && (
            <div className="mt-3 text-center text-[11px] text-faint">out: {tb.spent.map(name).join(", ")}</div>
          )}

          {/* Whether "run it again" has a fresh question behind it. A rerun on
              the same clue would be asking one whose answer is already out. */}
          {tb.hasClue && (
            <div className="mt-2 text-center text-[10px] text-faint">
              Tie-break #{tb.clueIndex + 1}
              {tb.spare > 0 ? ` · ${tb.spare} spare` : " · no spare written"}
            </div>
          )}
        </div>
      </div>

      {holder && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-live bg-live/10 px-4 py-3 animate-pop">
          <span className="font-display text-xl text-live 2xl:text-2xl">{holder}</span>
          <span className="text-xs text-muted">to win it</span>
          <div className="ml-auto flex gap-2">
            <button className="btn btn-good px-5 py-2.5 text-sm" onClick={() => send("tiebreak:judge", { correct: true, bonus: pays })}>
              Correct — wins{pays ? " +100" : ""}
            </button>
            <button className="btn btn-bad px-5 py-2.5 text-sm" onClick={() => send("tiebreak:judge", { correct: false })}>
              Wrong — out
            </button>
          </div>
        </div>
      )}

      {/* Nobody got it. Another clue, or call it by hand — a coin, a
          closest-to, a concession. Better than the game awarding it by
          elimination to someone who never answered anything. */}
      {exhausted && (
        <div className="mt-3 rounded-lg border border-edge px-4 py-3 text-center">
          <div className="text-[12px] text-muted">Nobody took it.</div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
            <button className="btn btn-gold px-5 py-2" onClick={() => send("tiebreak:again")}>
              Go again
            </button>
            {tb.contenders.map((id) => (
              <button key={id} className="btn px-3 py-2 text-[11px]" onClick={() => send("tiebreak:award", { unitId: id, bonus: pays })}>
                Award to {name(id)}
                {pays ? " +100" : ""}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Prove the buzzers work before the first clue.
 *
 * "Everyone has joined" and "everyone's button reaches the relay" are different
 * questions, and only the first was answerable from this desk. A phone can hold
 * a seat and a name on a socket that died ten minutes ago, or sit in an in-app
 * browser that swallows the press — and the way you found out was clue one, in
 * front of everybody.
 *
 * So: ask the room to press it, and watch them arrive. A test press scores
 * nothing and spends nobody; it only proves the path.
 */
function BuzzerCheck({ state, send }) {
  const { check, players } = state
  const hit = (id) => !!check?.hits?.[id]
  const heard = players.filter((p) => hit(p.id)).length

  // The relay ranks them, because it is the thing that knows each phone's lag
  // and the thing that will rank the real race. Doing it here would be a second
  // implementation of the same rule, free to disagree with the first.
  const byId = new Map(players.map((p) => [p.id, p]))
  const ranked = (check?.order ?? []).flatMap((r) => (byId.has(r.id) ? [{ ...r, p: byId.get(r.id) }] : []))
  const waiting = players.filter((p) => !hit(p.id))

  if (!players.length) {
    return (
      <div className="mt-4">
        <div className="text-[12px] text-faint">Nobody has joined yet — nothing to test.</div>
        <button className="btn mt-3 px-6 py-2.5 opacity-60" disabled>
          Open the board
        </button>
      </div>
    )
  }

  if (!check) {
    return (
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        <button className="btn px-5 py-2.5" onClick={() => send("buzzer:check")} title="Ask everyone to press their buzzer, and watch them land">
          Test the buzzers
        </button>
        <button className="btn btn-gold px-6 py-2.5" onClick={() => send("game:start")}>
          Open the board
        </button>
      </div>
    )
  }

  return (
    <div className="mt-4">
      <div className={`font-display text-lg ${check.complete ? "text-good" : "text-live animate-glow"}`}>
        {check.complete ? `All ${players.length} buzzers working` : `${heard} of ${players.length} — tell them to press it`}
      </div>

      {/*
        Pressers first, in the order they got there; everyone still waiting
        underneath. The list answers two questions and they want opposite
        sorts — "whose buzzer is dead" wants the roster, "who was quickest"
        wants the race — so it does both, in that order.
      */}
      <div className="mx-auto mt-3 max-w-sm space-y-1 text-left">
        {ranked.map(({ p, place, behind }) => (
          <div
            key={p.id}
            className="flex items-center gap-2 rounded-lg border border-good/60 bg-good/10 px-2.5 py-1.5 text-[12px]"
          >
            <span
              className={`w-4 shrink-0 text-center font-value tabular-nums ${place === 1 ? "text-gold" : "text-faint"}`}
            >
              {place}
            </span>
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            <Latency ms={p.lag ?? p.rtt} />
            <span className="w-16 shrink-0 text-right tabular-nums text-good">
              {place === 1 ? "first" : `+${behind}ms`}
            </span>
          </div>
        ))}

        {waiting.map((p) => (
          <div
            key={p.id}
            className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[12px] ${p.connected ? "border-edge" : "border-bad/50 bg-bad/5"
              }`}
          >
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${p.connected ? "bg-good" : "bg-bad"}`} />
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            {/* The relay's own measurement when it has one — that is the number
                ping correction runs on. The phone's own figure fills in until
                the first pong comes back. */}
            <Latency ms={p.lag ?? p.rtt} />
            <span className="w-16 shrink-0 text-right text-faint">{p.connected ? "waiting…" : "away"}</span>
          </div>
        ))}
      </div>

      {ranked.length > 1 && (
        <div className="mt-2 text-[10px] text-faint">
          Ranked the way a real race would be
          {state.settings.pingCorrection ? ", with each phone's lag credited back" : " — on arrival, uncorrected"}.
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
        <button className="btn px-4 py-2" onClick={() => send("buzzer:check-stop")}>
          Stop test
        </button>
        <button className={`btn px-6 py-2.5 ${check.complete ? "btn-gold animate-pop" : ""}`} onClick={() => send("game:start")}>
          Open the board
        </button>
      </div>
    </div>
  )
}

/**
 * A phone's round-trip, as the phone reports it. Diagnostic only — it never
 * touches the ordering of a race — but it is the difference between "Bob keeps
 * losing" and "Bob is on the wifi in the kitchen".
 */
function Latency({ ms }) {
  if (ms == null) return <span className="w-12 shrink-0 text-right text-[10px] text-faint">—</span>
  const tone = ms < 150 ? "text-faint" : ms < 400 ? "text-live" : "text-bad"
  return (
    <span className={`w-12 shrink-0 text-right font-body text-[10px] tabular-nums ${tone}`} title="round trip to the relay">
      {ms}ms
    </span>
  )
}

function MediaPreview({ media }) {
  const src = resolveMediaUrl(media.url)
  if (media.kind === "image") return <img src={src} alt={media.alt ?? ""} className="mt-3 max-h-40 rounded-lg border border-edge object-contain" />
  // Muted: the desk is in the same room as the speakers playing it on the big
  // screen, and two copies half a second apart is worse than none.
  const yt = media.kind === "video" && youtubeEmbed(media.url, "&mute=1")
  if (yt) return <iframe src={yt} title="Video clue" allow="encrypted-media; fullscreen" allowFullScreen className="mt-3 aspect-video max-h-40 rounded-lg border border-edge bg-black" />
  if (media.kind === "video") return <video src={src} controls muted playsInline className="mt-3 max-h-40 rounded-lg border border-edge bg-black" />
  return <audio src={src} controls className="mt-3 w-full" preload="metadata" />
}

function AnswerClock({ timer, now, send }) {
  const mine = timer?.kind === "answer"
  const left = useCountdown(mine ? timer.endsAt : null, now, mine ? timer.left : null)
  if (left == null) return null
  const held = !timer.endsAt
  return (
    <>
      <span className={`font-value text-lg tabular-nums ${held ? "text-muted" : left < 3000 ? "text-bad" : "text-gold"}`}>{(left / 1000).toFixed(1)}s</span>
      <HoldClock held={held} send={send} />
    </>
  )
}

/** Stop the clock without pausing the room. See `holdTimer`. */
function HoldClock({ held, send }) {
  return (
    <button className="btn px-2 py-1 text-[11px]" onClick={() => send(held ? "timer:release" : "timer:hold")}>
      {held ? "▶ Run clock" : "❚❚ Hold clock"} <Kbd>h</Kbd>
    </button>
  )
}

/** Arm, lock, reset — plus the race, so a photo finish can be adjudicated. */
function BuzzerPanel({ state, send, now }) {
  const { buzzer, players, phase, lifeline } = state
  const live = phase === "clue" && !state.paused
  const byId = Object.fromEntries(players.map((p) => [p.id, p]))
  const lifelineLeft = useCountdown(lifeline?.endsAt, now)

  return (
    <div className="panel p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="label">Buzzer</span>
        <span
          className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${state.paused ? "bg-gold/20 text-gold" : buzzer.armed ? "bg-good/20 text-good animate-glow" : "bg-black/30 text-faint"
            }`}
        >
          {state.paused ? "held" : buzzer.armed ? "open" : "locked"}
        </span>

        <button
          className={`btn ${buzzer.armed ? "" : "btn-gold"}`}
          disabled={!buzzer.armed && !live}
          onClick={() => send(buzzer.armed ? "buzzer:lock" : "buzzer:arm")}
        >
          {buzzer.armed ? "Lock buzzer" : "Open buzzer"} <Kbd>space</Kbd>
        </button>
        <button className="btn" disabled={!live} onClick={() => send("buzzer:reset")} title="Forget this race and lock the buzzer">
          Clear buzzes <Kbd>esc</Kbd>
        </button>

        {/* Re-testing between rounds: a phone that has gone flat or wandered
            out of range since the lobby is worth finding now, not on the tile
            somebody was about to win. */}
        {(phase === "board" || phase === "intermission") && (
          <button
            className={`btn ${state.check ? "btn-gold" : ""}`}
            onClick={() => send(state.check ? "buzzer:check-stop" : "buzzer:check")}
            title="Ask everyone to press their buzzer — nothing scores"
          >
            {state.check
              ? `Testing · ${players.filter((p) => state.check.hits?.[p.id]).length}/${players.length}`
              : "Test buzzers"}
          </button>
        )}
        {/* Surfaced only when it is the answer to something. Arming on its own
            cannot help here: everyone is spent, so the buzzer would open and
            nobody could press it. */}
        {live && (state.everyoneSpent || buzzer.spent.length > 0) && (
          <button
            className={`btn ${state.everyoneSpent ? "btn-gold animate-pop" : ""}`}
            onClick={() => send("buzzer:reopen")}
            title="Clear who is out and open the buzzer again, so everyone can have another go"
          >
            ↻ Everyone again
          </button>
        )}

        {lifeline && (
          <span className="flex items-center gap-2 rounded-lg border border-amethyst bg-royal/30 px-2.5 py-1">
            <span className="text-[11px] text-amethyst">☎ {byId[lifeline.playerId]?.name}</span>
            {/* The clock waits for the friend to pick up — see `grantLifeline`.
                Until then the host has a button, not a countdown. */}
            {lifeline.endsAt ? (
              <span className="font-value text-base text-gold tabular-nums">{Math.ceil((lifelineLeft ?? 0) / 1000)}s</span>
            ) : (
              <button className="btn btn-gold px-2 py-0.5 text-[11px] animate-pop" onClick={() => send("lifeline:start")}>
                ▸ start {lifeline.seconds ?? 30}s
              </button>
            )}
            <button className="text-[10px] text-faint hover:text-ink" onClick={() => send("lifeline:end")}>
              end
            </button>
          </span>
        )}

        {/*
          Stopping the night rather than the clue. The clock is banked and comes
          back with the time it had left, so a break does not silently cost
          whoever had buzzed the seconds they were owed.
        */}
        {/* For whoever dropped out or turned up late. Hidden in streamer mode,
            where a QR on screen is the code. */}
        {!state.settings?.streamer && (
          <button
            className={`btn ml-auto ${state.showJoin ? "btn-gold" : ""}`}
            onClick={() => send("join:show", { on: !state.showJoin })}
            title="Put the join QR in a corner of the big screen"
          >
            {state.showJoin ? "Hide join QR" : "Show join QR"}
          </button>
        )}
        <button
          className={`btn ${state.settings?.streamer ? "ml-auto" : ""} ${state.paused ? "btn-gold animate-pop" : ""}`}
          onClick={() => send(state.paused ? "game:resume" : "game:pause")}
          title={state.paused ? "Let the room go again" : "Freeze the room: buzzers off, clocks held"}
        >
          {state.paused ? "▶ Resume game" : "❚❚ Pause game"} <Kbd>p</Kbd>
        </button>
      </div>

      {buzzer.order.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {buzzer.order.map((e, i) => (
            <button
              key={e.playerId}
              className={`rounded-md border px-2 py-1 text-[11px] ${i === 0 ? "border-live text-live" : "border-edge text-muted hover:border-violet"
                }`}
              title="Give this player the floor instead"
              onClick={() => send("judge", { correct: true, playerId: e.playerId })}
            >
              {i + 1}. {nameOf(state, e.playerId) ?? "—"}{" "}
              {/* Margin behind the winner, not time since the buzzer opened.
                  The latter is mostly a measure of how long the host waited
                  before arming, which is why it used to read "15000ms". */}
              <span className="text-faint">{i === 0 ? "first" : `+${e.behind}ms`}</span>
            </button>
          ))}
        </div>
      )}
      {buzzer.spent.length > 0 && (
        <div className="mt-1.5 text-[10px] text-faint">
          {state.everyoneSpent ? (
            <span className="text-live">Everyone has had a go — reopen it or move on.</span>
          ) : (
            // Sides, so a team out of the clue is named once rather than once
            // per phone it happens to be fielding.
            <>
              out this clue:{" "}
              {[...new Set(buzzer.spent.map((id) => (state.teams ? state.teams.find((t) => t.members.includes(id))?.name : byId[id]?.name) ?? "?"))].join(", ")}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The soundboard.
 *
 * Every game show has one, and until now Noggin's only sounds were the ones the
 * game fired for itself — so a host who wanted applause after a good answer, or
 * a drumroll before the final, had nothing. These play on the big screen rather
 * than here: that is where the speakers the room can hear are, and a cue
 * coming out of the host's laptop is a cue only the host enjoys.
 *
 * The bed is a toggle rather than a cue because it is a state — a display that
 * reloads mid-round should come back with the music still on.
 */
function Soundboard({ state, send }) {
  const [flash, setFlash] = useState(null)

  // No sounds chosen yet, so there is nothing to fire. The wiring stays —
  // see `SAMPLES_ENABLED` in src/lib/sfx.js.
  if (!SAMPLES_ENABLED) return null

  const fire = (id) => {
    send("sfx:play", { cue: id })
    setFlash(id)
    setTimeout(() => setFlash((f) => (f === id ? null : f)), 500)
  }

  return (
    <div className="panel p-3">
      <div className="flex items-center gap-2">
        <span className="label">Soundboard</span>
        <span className="text-[10px] text-faint">plays on the big screen</span>
        <button
          className={`btn ml-auto px-2 py-0.5 text-[10px] ${state.music ? "btn-gold" : ""}`}
          onClick={() => send("music:set", { on: !state.music })}
          title="A loop for the lobby. Ducks under a clue on its own."
        >
          {state.music ? "♪ Music on" : "♪ Music off"}
        </button>
      </div>

      <div className="mt-2 grid grid-cols-4 gap-1.5 sm:grid-cols-5 2xl:grid-cols-7">
        {BOARD_CUES.map((cue) => (
          <button
            key={cue.id}
            className={`flex flex-col items-center gap-0.5 rounded-lg border px-1 py-1.5 transition-colors ${flash === cue.id ? "border-gold bg-royal/60" : "border-edge hover:border-gold-dim"
              }`}
            onClick={() => fire(cue.id)}
            title={cue.label}
          >
            <span className="text-[15px] leading-none">{cue.icon}</span>
            <span className="w-full truncate text-center text-[9px] leading-tight text-muted">{cue.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * Hand the board to a second pair of hands.
 *
 * The key is minted on demand and lives only in memory on the relay, so the
 * link works tonight and not next Tuesday. Whoever scans it drives the game
 * without needing an account — which is the point, since the person running the
 * board is rarely the person who wrote the quiz.
 */
function ControllerInvite({ send, controllerKey, code }) {
  const [urls, setUrls] = useState({ cards: "", control: "" })
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!controllerKey) {
      setUrls({ cards: "", control: "" })
      return
    }
    Promise.all([cardsUrl(code, controllerKey), controllerUrl(code, controllerKey)]).then(([cards, control]) =>
      setUrls({ cards, control }),
    )
  }, [controllerKey, code])

  return (
    <div className="mt-2.5">
      <div className="flex items-baseline justify-between">
        <span className="text-[12px] text-ink">Remote host</span>
        {controllerKey && (
          <button className="text-[0.7rem] text-faint hover:text-bad" onClick={() => send("controller:revoke")}>
            Revoke link
          </button>
        )}
      </div>

      {!controllerKey ? (
        <>
          <button className="btn mt-1.5 w-full py-1.5 text-[11px]" onClick={() => send("controller:invite")}>
            Create remote host link
          </button>
          <div className="mt-1 text-[10px] leading-snug text-faint">
            A tablet to read from: the clue, the answer and the verdict. No account needed.
          </div>
        </>
      ) : (
        <div className="mt-1.5 space-y-1.5">
          <div className="rounded-lg border border-edge bg-black/30 px-2 py-1.5 text-[10px] break-all text-muted">{urls.cards || "…"}</div>
          <div className="flex gap-1.5">
            <button
              className="btn btn-gold flex-1 py-1.5 text-[11px]"
              disabled={!urls.cards}
              onClick={() => {
                navigator.clipboard?.writeText(urls.cards)
                setCopied(true)
                setTimeout(() => setCopied(false), 1800)
              }}
            >
              {copied ? "Copied ✓" : "Copy link"}
            </button>
            <a className="btn px-2.5 py-1.5 text-[11px]" href={urls.cards || "#"} target="_blank" rel="noreferrer">
              Open cue cards ↗
            </a>
          </div>
          {/* The in-depth desk is the same key — someone else driving the board
              while you read is still a thing people want, just not the default. */}
          <a className="block text-[10px] text-faint transition-colors hover:text-muted" href={urls.control || "#"} target="_blank" rel="noreferrer">
            Open full controller ↗
          </a>
        </div>
      )}
    </div>
  )
}

/**
 * Put the game down for the night.
 *
 * The relay autosaves anyway, but a host closing a laptop wants to be *told*
 * it's safe — so this is an explicit button with an explicit acknowledgement,
 * not a reassuring label over a background process.
 */
function SaveControls({ send, savedAt, code }) {
  const [flash, setFlash] = useState(false)
  useEffect(() => {
    if (!savedAt) return
    setFlash(true)
    const id = setTimeout(() => setFlash(false), 2200)
    return () => clearTimeout(id)
  }, [savedAt])

  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="text-[12px] text-ink">Save for later</span>
        {savedAt && <span className={`text-[10px] ${flash ? "text-good" : "text-faint"}`}>{flash ? "saved ✓" : `saved ${ago(savedAt)}`}</span>}
      </div>
      <div className="mt-1.5 flex gap-1.5">
        <button className="btn btn-gold flex-1 py-1.5 text-[11px]" onClick={() => send("room:save")}>
          Save game
        </button>
        <button
          className="btn px-2.5 py-1.5 text-[11px] hover:border-bad hover:text-bad"
          onClick={() => confirm(`Delete the saved copy of ${code}?`) && send("room:forget")}
        >
          Delete save
        </button>
      </div>
      <div className="mt-1 text-[10px] leading-snug text-faint">
        Reopen it from the home page with code <span className="text-muted">{code}</span>. Scores and spent tiles come back; phones rejoin.
      </div>
    </div>
  )
}

/**
 * Ends the game and removes it entirely — the live room, the saved copy, the
 * scores. Distinct from "forget the saved copy", which leaves the night running
 * and only declines to keep it, so the confirmation spells out the difference.
 */
function DeleteRoom({ send, code, players }) {
  return (
    <div>
      <button
        className="btn w-full py-1.5 text-[11px] hover:border-bad hover:text-bad"
        onClick={() => {
          const who = players ? ` ${players} player${players === 1 ? "" : "s"} will be disconnected.` : ""
          if (confirm(`Delete game ${code}?${who} Scores and the saved copy go with it. This cannot be undone.`)) {
            send("room:delete")
          }
        }}
      >
        Delete this game
      </button>
    </div>
  )
}

function ago(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

function TimerControls({ send, timer, now }) {
  const mine = timer && timer.kind !== "answer"
  const left = useCountdown(mine ? timer.endsAt : null, now, mine ? timer.left : null)
  return (
    <div>
      <div className="label mb-1.5 flex items-center gap-2">
        Clock{left != null && <span className="font-value text-sm text-gold tabular-nums">{Math.ceil(left / 1000)}</span>}
        {left != null && (timer.kind === "read" || timer.kind === "arm") && <HoldClock held={!timer.endsAt} send={send} />}
      </div>
      <div className="flex items-center gap-1.5">
        {[15, 30, 60].map((s) => (
          <button key={s} className="btn flex-1 px-1 py-1 text-[11px]" onClick={() => send("timer:start", { seconds: s, kind: "read" })}>
            {s}s
          </button>
        ))}
        {left != null && (
          <button className="btn px-2 py-1 text-[11px]" onClick={() => send("timer:stop")}>
            Stop
          </button>
        )}
      </div>
    </div>
  )
}


/**
 * Driving the final.
 *
 * Deliberately one button at a time: the stages are strictly ordered and the
 * host is talking while they press, so the panel offers only the next step
 * rather than a row of alternatives to pick wrong from.
 */
function FinalControls({ state, send }) {
  const f = state.final
  if (!f) return null
  if (f.kind === "survey")
    return f.mode === "turns" ? <SurveyTurnControls state={state} send={send} f={f} /> : <SurveyControls state={state} send={send} f={f} />
  const waiting = (f.players ?? []).filter((p) => !p.wagered).length
  const unanswered = (f.players ?? []).filter((p) => !p.answered).length
  const current = (f.players ?? []).find((p) => p.id === f.current)

  if (f.stage === "wager") {
    return (
      <Empty>
        <div className="w-full max-w-md text-center">
          <div className="label">Final · {f.category || "no category"}</div>
          <div className="mt-1 font-display text-xl text-gold">Bets are open</div>
          <p className="mt-2 text-[12px] text-muted">
            {waiting === 0 ? "Everyone has bet." : `Waiting on ${waiting} player${waiting === 1 ? "" : "s"}.`}
          </p>
          <div className="mt-3 space-y-1 text-left">
            {(f.players ?? []).map((p) => (
              <div key={p.id} className="flex items-center gap-2 rounded-lg border border-edge px-2.5 py-1.5 text-[12px]">
                <span className="flex-1 truncate">{p.name}</span>
                <span className="font-value text-gold">{p.wager ?? "—"}</span>
                <span className={p.wagered ? "text-good" : "text-faint"}>{p.wagered ? "in" : "…"}</span>
              </div>
            ))}
          </div>
          <button className="btn btn-gold mt-4 px-6 py-2.5" onClick={() => send("final:start")}>
            Show the clue{waiting > 0 ? ` (${waiting} not in)` : ""}
          </button>
        </div>
      </Empty>
    )
  }

  if (f.stage === "clue") {
    return (
      <Empty>
        <div className="w-full max-w-md text-center">
          <div className="label">Final · {f.category}</div>
          <div className="mt-2 font-display text-[15px] leading-snug text-ink">{f.prompt}</div>
          <div className="mt-2 rounded-lg border border-good/40 bg-good/10 px-3 py-2 text-left">
            <div className="label" style={{ color: "var(--color-good)" }}>
              Answer
            </div>
            <div className="text-[14px] font-semibold text-ink">{f.answer}</div>
          </div>
          <p className="mt-2 text-[12px] text-muted">
            {unanswered === 0 ? "Everyone has written something." : `${unanswered} still writing.`}
          </p>
          <div className="mt-3 flex justify-center gap-2">
            <button className="btn" onClick={() => send("final:lock")}>
              Stop the clock
            </button>
            <button className="btn btn-gold px-5" onClick={() => send("final:reveal")}>
              Reveal answers
            </button>
          </div>
        </div>
      </Empty>
    )
  }

  return (
    <Empty>
      <div className="w-full max-w-md text-center">
        <div className="label">Final · turning over</div>
        <div className="mt-1 font-display text-xl text-gold">{current?.name ?? "—"}</div>
        <div className="mt-2 rounded-lg border border-edge bg-black/25 px-3 py-2">
          <div className="font-display text-lg text-ink">{current?.answer || <span className="text-faint">nothing written</span>}</div>
          <div className="mt-1 text-[12px] text-muted">
            staked <span className="font-value text-gold">{current?.wager ?? 0}</span> · correct answer{" "}
            <span className="text-ink">{f.answer}</span>
          </div>
        </div>
        <div className="mt-3 flex justify-center gap-2">
          <button className="btn btn-good px-6 py-2.5" onClick={() => send("final:judge", { correct: true })}>
            Correct
          </button>
          <button className="btn btn-bad px-6 py-2.5" onClick={() => send("final:judge", { correct: false })}>
            Wrong
          </button>
        </div>
        <div className="mt-2 text-[11px] text-faint">
          {f.revealIndex + 1} of {f.order.length}
        </div>

        {/*
          Who goes next, which is the host's call rather than the scoreboard's.
          Only the ones still face-down: the rest have been ruled on and their
          cards are not going back over. Poorest-first is still the order these
          are listed in, so following it is doing nothing.
        */}
        {f.order.length - f.revealIndex > 1 && (
          <div className="mt-3 border-t border-edge/60 pt-2">
            <div className="label mb-1.5">Turn over next</div>
            <div className="flex flex-wrap justify-center gap-1.5">
              {f.order.slice(f.revealIndex + 1).map((id) => {
                const who = f.players?.find((p) => p.id === id)
                return (
                  <button
                    key={id}
                    className="btn px-2.5 py-1 text-[11px]"
                    onClick={() => send("final:up", { unitId: id })}
                    title={`Turn ${who?.name ?? id} over instead`}
                  >
                    {who?.name ?? id}
                    <span className="ml-1 font-value text-faint">{who?.score ?? 0}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </Empty>
  )
}

/**
 * Running the survey round.
 *
 * The host's job is a matching problem — somebody has said a thing and it is
 * either on this list or it is not — so the list *is* the control. Click the
 * slot to open it and pay whoever buzzed; if it is not there, Strike.
 */
/**
 * The survey, played in runs.
 *
 * A different round from the buzz version rather than the same one with a flag,
 * so it gets its own panel: there is no race to arm, no strike to give and
 * nothing to reveal one slot at a time. What the host does here is start a
 * clock, mark what a side says as they say it, and open the whole board at the
 * end — and every one of those is a control the other panel does not have.
 */
function SurveyTurnControls({ state, send, f, now = () => Date.now() }) {
  const rows = sideRows(state)
  const name = (id) => rows.find((r) => r.id === id)?.name ?? "?"
  const waiting = (f.contenders ?? []).filter((id) => !f.done.includes(id))
  const left = useCountdown(f.turn ? state.timer?.endsAt : null, now)
  const answers = f.answers ?? []
  const marked = answers.filter((a) => a.by).length

  return (
    <div className="panel flex min-h-0 flex-1 flex-col p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="label">Survey · runs</span>
        {f.count > 1 && (
          <span className="text-[11px] text-muted">
            question {f.index + 1} of {f.count}
          </span>
        )}
        {f.turn && (
          <span className="rounded-full border border-live bg-live/10 px-2 py-0.5 text-[11px] text-live">
            {name(f.turn)} playing
            {left != null && <span className="ml-1.5 tabular-nums">{Math.ceil(left / 1000)}s</span>}
          </span>
        )}
        <div className="ml-auto flex flex-wrap gap-1.5">
          {f.turn ? (
            <>
              <button className="btn" disabled={f.index === 0} onClick={() => send("survey:next", { delta: -1 })}>
                ‹ Back
              </button>
              <button className={`btn ${f.last ? "" : "btn-gold"}`} disabled={f.last} onClick={() => send("survey:next", { delta: 1 })}>
                Next ›
              </button>
              <button className="btn hover:border-bad hover:text-bad" onClick={() => send("survey:endturn")}>
                End {name(f.turn)}&rsquo;s run
              </button>
            </>
          ) : (
            waiting.map((id) => (
              <button key={id} className="btn btn-gold px-4 py-2 animate-pop" onClick={() => send("survey:turn", { unitId: id })}>
                Start {name(id)} · {f.seconds}s
              </button>
            ))
          )}
          <button className="btn hover:border-bad hover:text-bad" onClick={() => confirm("End the survey round?") && send("survey:close")}>
            End round
          </button>
        </div>
      </div>

      <div className="mt-2 font-display text-lg leading-snug text-ink">{f.prompt}</div>

      {/*
        The marks, and the thing this panel exists for: they are on the host's
        screen and nowhere else until the board is opened. Saying so beats a
        host wondering whether the room can see what they are clicking.
      */}
      <div className="mt-1 text-[11px] text-faint">
        {f.shown ? "The board is open — the room can see these." : "Marks are yours alone until you open the board."}
      </div>

      <div className="mt-3 min-h-0 flex-1 space-y-1.5 overflow-y-auto">
        {answers.map((a) => {
          const by = a.by ?? null
          return (
            <div
              key={a.index}
              className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${by ? "border-good/50 bg-good/10" : "border-edge"
                }`}
            >
              <span className="w-5 shrink-0 text-center font-value text-[13px] text-gold-dim">{a.index + 1}</span>
              <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{a.text}</span>
              <span className="shrink-0 font-value text-[15px] text-gold">{a.points}</span>
              {/*
                One button per side rather than a single toggle: with two runs
                in the round the question is never "did somebody get this", it
                is "which of them did" — and after the fact the host has to be
                able to move a mark without clearing it first.
              */}
              <div className="flex shrink-0 gap-1">
                {(f.contenders ?? []).map((id) => (
                  <button
                    key={id}
                    onClick={() => send("survey:mark", { q: f.index, index: a.index, unitId: id })}
                    className={`rounded-md border px-2 py-1 text-[10px] ${by === id ? "border-good bg-good/20 text-good" : "border-edge text-muted hover:border-gold hover:text-gold"
                      }`}
                  >
                    {name(id)}
                  </button>
                ))}
              </div>
            </div>
          )
        })}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
        <span className="text-faint">
          {marked} of {answers.length} marked on this question
        </span>
        <div className="ml-auto flex items-center gap-2">
          {(f.contenders ?? []).map((id) => (
            <span key={id} className="text-muted">
              {name(id)} <span className="font-value text-gold">{f.points?.[id] ?? 0}</span>
            </span>
          ))}
          {/* Only once both have been: opening it early would show the second
              side what the first one found. */}
          {!f.shown && waiting.length === 0 && !f.turn && (
            <button className="btn btn-gold px-4 py-2 animate-pop" onClick={() => send("survey:show")}>
              Open the board
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function SurveyControls({ state, send, f }) {
  const holder = nameOf(state, state.buzzer.winner)
  const rows = sideRows(state)
  const name = (id) => rows.find((r) => r.id === id)?.name ?? "?"
  const left = (f.answers ?? []).filter((a) => !a.open).length

  return (
    <div className="panel flex min-h-0 flex-1 flex-col p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="label">Survey · {f.category || "round"}</span>
        {f.count > 1 && (
          <span className="text-[11px] text-muted">
            question {f.index + 1} of {f.count}
          </span>
        )}
        <span className="text-[11px] text-faint">{left} left</span>
        <div className="ml-auto flex gap-1.5">
          <button className={`btn ${state.buzzer.armed ? "" : "btn-gold"}`} onClick={() => send("buzzer:arm")}>
            Open buzzer <Kbd>space</Kbd>
          </button>
          {!f.last && (
            <button className={`btn ${f.cleared ? "btn-gold animate-pop" : ""}`} onClick={() => send("survey:next")}>
              Next question
            </button>
          )}
          <button className="btn hover:border-bad hover:text-bad" onClick={() => confirm("End the survey round?") && send("survey:close")}>
            End round
          </button>
        </div>
      </div>

      <div className="mt-2 font-display text-lg leading-snug text-ink">{f.prompt}</div>

      {holder ? (
        <div className="mt-2 rounded-lg border border-live bg-live/10 px-3 py-2 animate-pop">
          <div className="flex items-center gap-2">
            <span className="font-display text-lg text-live">{holder}</span>
            {/* What they typed on their phone. Matching something you misheard
                across a noisy room is how the wrong slot gets opened. */}
            {f.said?.text ? (
              <span className="min-w-0 flex-1 truncate font-display text-xl text-ink">“{f.said.text}”</span>
            ) : (
              <span className="flex-1 text-[11px] text-muted">— waiting for them to type it…</span>
            )}
            <button className="btn btn-bad shrink-0 px-4 py-2 text-sm" onClick={() => send("survey:strike")}>
              ✕ Strike
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-2 text-[11px] text-faint">Open the buzzer and let them race for it.</div>
      )}

      {/* The board. Everything the host needs is one click away because the
          decision is "is it this one?" repeated down a list. */}
      <div className="mt-3 min-h-0 flex-1 space-y-1.5 overflow-y-auto">
        {(f.answers ?? []).map((a) => (
          <button
            key={a.index}
            disabled={a.open}
            onClick={() => send("survey:reveal", { index: a.index })}
            className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${a.open ? "border-good/50 bg-good/10" : "border-edge hover:border-gold"
              }`}
          >
            <span className="w-5 shrink-0 text-center font-value text-[13px] text-gold-dim">{a.index + 1}</span>
            <span className={`min-w-0 flex-1 truncate text-[13px] ${a.open ? "text-muted line-through" : "text-ink"}`}>{a.text}</span>
            {a.open && a.by && <span className="shrink-0 text-[10px] text-good">{name(a.by)}</span>}
            <span className="shrink-0 font-value text-[15px] text-gold">{a.points}</span>
          </button>
        ))}
      </div>

      {f.strikes?.length > 0 && (
        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-bad">
          strikes: {f.strikes.map((_, i) => <span key={i}>✕</span>)}
        </div>
      )}
      {f.cleared && (
        <div className="mt-2 text-center text-[12px] text-good">
          Board cleared — {f.last ? "end the round." : "on to the next question."}
        </div>
      )}
    </div>
  )
}

const Empty = ({ children }) => <div className="panel flex min-h-0 flex-1 items-center justify-center p-6">{children}</div>

const Kbd = ({ children }) => (
  <kbd className="ml-1 rounded-md border border-current/30 border-b-2 bg-black/20 px-1.5 py-px font-body text-[10px] uppercase opacity-70">{children}</kbd>
)
