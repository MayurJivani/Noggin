import { useEffect, useRef, useState } from "react"
import QRCode from "qrcode"
import { isLoopbackPage, playerUrl } from "../../lib/net"
import { RoomCode } from "./RoomCode"

/**
 * How players get in: a four-letter code big enough to read from the back of
 * the room, and a QR for everyone who would rather not type.
 */
export function JoinCard({ code, size = 168, compact = false }) {
  const [url, setUrl] = useState("")
  const canvas = useRef(null)

  useEffect(() => {
    if (!code) return
    playerUrl(code).then(setUrl)
  }, [code])

  useEffect(() => {
    if (!url || !canvas.current) return
    QRCode.toCanvas(canvas.current, url, {
      width: size,
      margin: 1,
      color: { dark: "#0a0910", light: "#f2c96b" },
    }).catch(() => {})
  }, [url, size])

  if (!code) return null

  if (!compact) {
    // The lobby's version: sized off the stage unit so a 4K panel gets a 4K QR.
    return (
      <div className="flex flex-col items-center gap-[2.2vmin] text-center">
        <canvas ref={canvas} className="rounded-[1.2vmin] shadow-2xl shadow-black/60" style={{ width: size, height: size }} />
        <div>
          <div className="label" style={{ fontSize: "max(10px, calc(var(--stage) * 0.95))" }}>
            Scan, or open
          </div>
          <div className="mt-[0.4vmin] break-all font-body text-ink" style={{ fontSize: "max(13px, calc(var(--stage) * 1.35))" }}>
            {url.replace(/^https?:\/\//, "").replace(/\?.*$/, "") || "…"}
          </div>
        </div>
        <div className="flex flex-col items-center gap-[0.8vmin]">
          <div className="label" style={{ fontSize: "max(10px, calc(var(--stage) * 0.95))" }}>
            and type
          </div>
          <RoomCode code={code} size="max(30px, calc(var(--stage) * 4.2))" />
        </div>
        {isLoopbackPage() && url.includes("localhost") && (
          <div className="max-w-[34ch] text-bad" style={{ fontSize: "max(11px, calc(var(--stage) * 1))" }}>
            Open this page on the machine's LAN address. A phone can't reach localhost.
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex items-center gap-4">
      <canvas ref={canvas} className="rounded-lg border border-gold-deep/50 shadow-lg shadow-black/40" />
      <div>
        <div className="label">Join at</div>
        <div className="font-body text-[11px] text-muted break-all max-w-[190px]">{url.replace(/^https?:\/\//, "") || "…"}</div>
        <div className="label mt-2">Room code</div>
        <div className="font-display brass-sm text-3xl tracking-[0.22em]">{code}</div>
        {/* A localhost QR is unscannable by definition — say so before showtime. */}
        {isLoopbackPage() && !url.includes("localhost") ? null : isLoopbackPage() ? (
          <div className="mt-2 text-[10px] text-bad max-w-[190px]">
            Open this page on the machine's LAN address — a phone can't reach localhost.
          </div>
        ) : null}
      </div>
    </div>
  )
}
