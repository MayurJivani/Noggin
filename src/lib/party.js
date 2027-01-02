/**
 * Futile Party (club.futile.studio/party.js), once it has loaded.
 *
 * The tag is deferred and islands hydrate on their own clock, so the helper may
 * not be on `window` yet at first render. Deferred scripts have all run by the
 * `load` event, so waiting for it is enough; with no party, `fn` never runs.
 */
export function onParty(fn, win = window, doc = document) {
  const go = () => win.FutileParty && fn(win.FutileParty)
  if (win.FutileParty || doc.readyState === "complete") go()
  else win.addEventListener("load", go, { once: true })
}

/** Party results rows: every player, scored by their side on team night. */
export function partyRows(state) {
  return state.players.map((p) => {
    const team = state.teams?.find((t) => t.members.includes(p.id))
    return team ? { name: p.name, score: team.score, team: team.name } : { name: p.name, score: p.score }
  })
}
