import { useState } from "react"
import { useAuth } from "../../lib/useAuth"
import { Backdrop } from "../ui/Backdrop"
import { Brand } from "../ui/Brand"
import { VeinLine } from "../ui/Vein"

/**
 * Where an emailed link lands: /reset or /magic, token in the fragment.
 *
 * Nothing is spent on load. Mail scanners open links to check them, so the
 * token only goes to the relay when a person presses the button.
 */
export function EmailLink({ kind }) {
  const auth = useAuth()
  const [token] = useState(() => location.hash.slice(1))
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(token ? null : "This link is missing its code. Ask for a new one.")
  const reset = kind === "reset"

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await auth.redeem(kind, token, password)
      location.replace("/host")
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <div className="relative flex min-h-dvh items-center justify-center px-5 py-10">
      <Backdrop veins={6} glow={3} />

      <div className="relative z-10 w-full max-w-sm">
        <div className="flex flex-col items-center text-center">
          <Brand size="clamp(2.75rem, 9vw, 4.5rem)" />
          <VeinLine className="mt-2 w-48" height={16} />
          <p className="mt-3 text-sm text-muted">{reset ? "Choose a new password." : "Sign in with your email link."}</p>
        </div>

        <form onSubmit={submit} className="panel mt-6 space-y-3 p-5">
          {reset && (
            <label className="block">
              <div className="label mb-1">New password</div>
              <input
                className="field"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                placeholder="At least 8 characters"
              />
            </label>
          )}

          {error && <div className="text-xs text-bad">{error}</div>}

          <button className="btn btn-gold w-full py-2.5" disabled={busy || !token}>
            {busy ? "…" : reset ? "Set a new password" : "Sign in"}
          </button>

          <a className="block text-center text-[0.7rem] text-faint transition-colors hover:text-muted" href="/host">
            ← Back to signing in
          </a>
        </form>
      </div>
    </div>
  )
}
