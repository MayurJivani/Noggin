/**
 * The room code as four gold tiles. Each character sits in its own cell so a
 * room reading it aloud from across the floor cannot run two letters together.
 */
export function RoomCode({ code, size = "3rem", label = "Room code" }) {
  const chars = [...(code ?? "")]
  return (
    <div role="group" aria-label={`${label} ${chars.join(" ")}`} className="flex gap-[0.18em]" style={{ fontSize: size }}>
      {chars.map((c, i) => (
        <span
          key={i}
          aria-hidden="true"
          className="flex h-[1.35em] w-[1.05em] items-center justify-center rounded-[0.18em] border border-gold-deep/50 bg-gradient-to-b from-panel-3 to-void font-display leading-none"
          style={{ boxShadow: "inset 0 1px 0 rgba(242,201,107,0.14), 0 0.12em 0.3em rgba(0,0,0,0.55)" }}
        >
          <span className="brass-sm">{c}</span>
        </span>
      ))}
    </div>
  )
}
