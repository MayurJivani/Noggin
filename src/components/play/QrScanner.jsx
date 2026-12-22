import { useEffect, useRef, useState } from "react"

const CODE = /^[A-Z0-9]{4}$/

/**
 * The room code inside a scanned QR: this site's own `/play?code=` link or a
 * bare code. Anything else (another site, a wifi QR) is null, and scanning
 * carries on.
 */
export function parseRoomCode(raw, origin = location.origin) {
  const text = String(raw ?? "").trim().toUpperCase()
  if (CODE.test(text)) return text
  try {
    const url = new URL(String(raw).trim())
    if (url.origin !== origin || url.pathname !== "/play") return null
    const code = (url.searchParams.get("code") ?? "").toUpperCase()
    return CODE.test(code) ? code : null
  } catch {
    return null
  }
}

/**
 * Camera scanner on the browser's own `BarcodeDetector`. Always offered, and
 * says so plainly where the browser cannot scan (Firefox, older iOS).
 */
export function QrScanner({ onScan, onClose }) {
  const video = useRef(null)
  const [error, setError] = useState(null)
  const onScanRef = useRef(onScan)
  onScanRef.current = onScan

  useEffect(() => {
    let live = true
    let stream = null
    let frame = 0

    if (typeof globalThis.BarcodeDetector !== "function") {
      setError("This browser can't scan QR codes. Type the code instead.")
      return
    }
    const detector = new globalThis.BarcodeDetector({ formats: ["qr_code"] })

    const tick = async () => {
      if (!live) return
      const v = video.current
      if (v && v.readyState === v.HAVE_ENOUGH_DATA) {
        try {
          for (const hit of await detector.detect(v)) {
            const code = parseRoomCode(hit.rawValue)
            if (code && live) {
              live = false
              onScanRef.current(code)
              return
            }
          }
        } catch {
          // A blurred frame fails; the next one usually does not.
        }
      }
      frame = requestAnimationFrame(tick)
    }

    // Inside a promise so a plain-http page (no mediaDevices) lands in the catch.
    Promise.resolve()
      .then(() => navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }))
      .then(async (s) => {
        stream = s
        if (!live || !video.current) return s.getTracks().forEach((t) => t.stop())
        video.current.srcObject = s
        await video.current.play()
        tick()
      })
      .catch((err) =>
        setError(
          err?.name === "NotAllowedError"
            ? "Camera permission denied. Type the code instead."
            : "Could not open the camera. Type the code instead.",
        ),
      )

    return () => {
      live = false
      cancelAnimationFrame(frame)
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [])

  return (
    <div className="space-y-2">
      <div className="relative aspect-square w-full overflow-hidden rounded-lg border border-edge bg-black">
        <video ref={video} playsInline muted className="h-full w-full object-cover" aria-label="Camera viewfinder" />
        <div className="pointer-events-none absolute inset-6 rounded-lg border-2 border-gold/60" />
        {error && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/80 px-6 text-center text-[12px] text-muted">
            {error}
          </div>
        )}
      </div>
      <button type="button" onClick={onClose} className="btn w-full py-2 text-xs">
        Cancel
      </button>
    </div>
  )
}
