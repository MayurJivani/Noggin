import { Backdrop } from "../ui/Backdrop"
import { PoolBrowser } from "./PoolBrowser"
import { SiteNav, useMeta } from "./shared"

/** The Question Pool page. Public: anyone can browse it. */
export function PoolApp() {
  const meta = useMeta()
  return (
    <div className="relative min-h-dvh">
      <Backdrop veins={5} glow={3} />
      <main className="relative z-10 mx-auto w-full max-w-[1600px] px-4 py-5 sm:px-8">
        <SiteNav here="pool" />
        <header className="mb-5 mt-8">
          <h1 className="font-display text-3xl text-gold sm:text-4xl">Question Pool</h1>
          <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-muted">
            Questions from boards people chose to publish, plus facts the pool finds on its own and turns into questions.
            {meta?.facets?.total ? ` ${meta.facets.total} so far.` : ""} Open one to see its answer, its source and every public board that uses it.
          </p>
        </header>
        <PoolBrowser
          meta={meta}
          detailAction={() => (
            <a className="btn btn-gold py-1.5 text-xs" href="/host">
              Add questions in the builder →
            </a>
          )}
        />
      </main>
    </div>
  )
}
