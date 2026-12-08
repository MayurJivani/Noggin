# Audit of the original UI

Source: `MayurJivani/Noggin` at `96881e4`, played through end to end on a local relay with one TV page (1920x1080), one host desk (1440x900), and two phones (390x844, 360x640). Same script as `npm run shots`, run against the original build before any change.

## Screens

| Route | Who | What it does |
| --- | --- | --- |
| `/` | Everyone | Front door: host, TV, join; saved rooms for signed-in hosts |
| `/host` | Host | Sign in, board builder, desk that runs the game |
| `/display` | TV | The shared stage: lobby, board, clue, final, survey, tie-break, podium |
| `/play` | Players | Join form, then the buzzer and everything a player types |
| `/control` | Host's phone | Remote for the desk |
| `/cards` | Host | Printable clue cards |
| `/scores`, `/podium` | Spare screens | Live standings, end of night |
| `/survey` | Public | Collects survey answers before the night |
| `/pool`, `/community`, `/mod` | Hosts | Shared questions and boards (Postgres only) |

Rounds: the board (buzzer trivia, solo or teams), Noggin’ Nitro (hidden wager tile), the final (everyone bets and writes), tie-break (sudden death for a contested survey seat), and the survey (top answers, two sides).

## Keep, it is Noggin

- Near-black marble ground with gold veining and film grain. It is the identity, and it is right for a projector.
- Gold as material: `.brass` gradient lettering, the ringed O in the wordmark.
- Righteous / Anton / Space Grotesk. Distinctive and legible.
- Royal purple only as an accent (lifeline, buzzer face).
- The `--stage` unit and container-sized board values. TV sizing already worked from 720p to 4K.
- The phone buzzer itself: huge, one-thumb, pointer and touch events, haptics, local echo.
- Sound design (`sfx.js`), already event-driven and muted until a gesture.

## Inconsistent

- Three button languages: `.btn`, bare text links, and one-off bordered `<a>` cards on the home page.
- Labels at 9.5px. Below comfortable reading on every screen.
- No shared focus style; many controls had none visible.
- Players appeared as plain pills on the TV, initials nowhere, so the same person looked different on each screen.
- Touch targets: reaction buttons and text links under 44px on phones.

## Awkward

- **Home**: three equal cards (Host, Big screen, Join). Join, the most common action, needed the third card and a "Go" button. Nothing said what kind of game Noggin is or what rounds it has.
- **TV lobby**: everything stacked in one centred column. With more than a handful of players the QR and names competed for height, and the QR shrank to 150px on large rooms.
- **Phone lobby**: a dead BUZZ button and a disabled Phone a Friend button before the game had started. It read as broken.
- **Buzz overlay**: a large card in the centre of the stage, covering the clue the room was still reading.
- **"Click anywhere for sound"** chip: bottom centre, on top of the podiums.
- **Podiums**: square-topped tabs flush to the screen bottom, hard to tell apart from each other.

## What changed

| Area | Change |
| --- | --- |
| Tokens | Two surface steps (`panel-3`, `edge-strong`), radius and easing tokens, 10.5px labels, global `:focus-visible` ring, 44px touch floor. No palette change |
| Components | New `Avatar` (name-hashed house hues) and `RoomCode` (per-character gold tiles). `JoinCard` gains a stage-scaled TV variant |
| Home | Split hero: wordmark, one-line pitch, inline code field with Join, host button, TV link. Right side is a drawing of the room (board on a TV, three phones, one lit). New "Five rounds, one night" section with a distinct composition per round format and real limits from the relay |
| TV lobby | Two columns: the way in (large QR, URL, tiled room code) held still on the left; title, count and an avatar grid on the right. Arrivals spring in with Motion. Teams render as colour-topped cards |
| Phone lobby | Replaced the dead buzzer with "You're in": your avatar, your team, who else is here, live |
| Stage | Buzz overlay moved to a lower third. Podiums are rounded cards with avatars and a glow for whoever holds the buzzer. Sound chip moved to the bottom-left corner |
| Motion | Motion added; `MotionConfig reducedMotion="user"` on the home, TV and phone roots |
| Tests | `tests/contract.test.js` runs the real relay through a clue |

## Not changed

Game mechanics, scoring, timing, the relay, the host desk's layout and the board builder. The host desk is dense by design and is used by one person who knows it; its controls inherit the new tokens (focus, touch size) but not a new layout. `/cards`, `/control`, `/pool`, `/community`, `/mod`, `/survey` likewise inherit tokens only.
