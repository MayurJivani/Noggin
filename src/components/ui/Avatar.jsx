/**
 * A player's mark: their initial on a disc, coloured from their name so the
 * same person keeps the same disc on every screen and every reconnect. The hues
 * are the house palette's own; a team colour wins when there is one.
 */
const HUES = ["#f2c96b", "#a86ce0", "#4fd6a0", "#c9922a", "#ff5f7a", "#ffcf3d", "#6a2fa6"]

export function hueFor(name = "") {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0
  return HUES[h % HUES.length]
}

export function Avatar({ name = "", color, size = "2.5rem", away = false, className = "" }) {
  const hue = color ?? hueFor(name)
  const initial = [...name.trim()][0]?.toUpperCase() ?? "?"
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full font-display leading-none ${away ? "opacity-40" : ""} ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: `calc(${size} * 0.46)`,
        color: hue,
        background: `radial-gradient(circle at 32% 28%, color-mix(in srgb, ${hue} 34%, #15141d), #0c0b11 78%)`,
        boxShadow: `inset 0 0 0 1.5px color-mix(in srgb, ${hue} 70%, transparent), 0 4px 14px rgba(0,0,0,0.5)`,
      }}
    >
      {initial}
    </span>
  )
}
