# How Noggin works

The long version: every screen, every rule, and why each one is the way it
is. The [README](README.md) is the short version.

## The cue cards

`/cards` is the tablet the host holds. The desk at `/host` is a workshop (a
builder, a roster, a room menu) and none of it is any use to someone standing
up with a microphone, while all of it is in the way of the two things that are:
**the words to read out** and **was that right**.

So it shows the clue at reading size, the answer in a box nobody else can see,
a grid to pick the next one, and the verdict pinned under a thumb. Attached
media is *noted* rather than played, because the big screen is already playing it, and
a second copy a second out of step from the host's tablet is the last thing the
room needs.

**Create remote host link** on the run desk mints a key and hands you the URL. No
account needed at the other end, and it dies with the room. The same key also
opens the full controller below, for when someone else is driving.

## The remote controller

One person cannot comfortably read a clue aloud, watch five faces, and drive a
board at the same time. `/control` is the second pair of hands: the host keeps
the questions and the verdict, and whoever holds the controller runs the grid,
the buzzer, the scores, the lifelines and the clock.

It is laid out for a phone or tablet held in one hand: big targets, no hover,
and the two urgent controls (arm the buzzer, rule on whoever is holding it)
pinned under the thumb.

Two ways in:

- **You**, signed into your own account, opening `/control` and typing the code.
- **Someone else**, via a link (and QR) the host generates from the desk. The key is
  minted on demand, lives only in the relay's memory, and dies with the room, so
  it works tonight and not next Tuesday. **Create a controller link** on the
  host desk copies it; **revoke** kicks any controller using it.

## Two people driving

The desk, the cue cards and the controller have the same authority, and until
recently none of them could see the others. That produces one quiet, specific
failure: two operators arm the buzzer within a second of each other, both see it
armed, both assume their own press did it, and one of them locks it again
thinking they double-pressed. Nothing in the state contradicted them.

So the privileged screens now carry a small strip naming everyone connected and
what the last one of them did, as in *"Alice armed the buzzer · 3s ago"*, with the
surface they were on, since "Alice on the cue cards" and "Alice on the
controller" are different facts to the person reading it. It disappears after a
minute; a line that is always there stops being read, and it is only useful in
the few seconds when you might be about to do the same thing.

Operators are shown to operators only. Players never see it, and neither does
the big screen.

## Podium and scoreboard screens

Two read-only views for spare screens, both joining as viewers, so they are
under exactly the same redaction as the big screen and never learn an unplayed
clue or a blind final wager.

**`/podium`** is the screen that stands in front of a contestant: their name
banded across the top, their score filling the middle. Everything else it knows
how to say (buzzed in, on the phone with the clock running, what they staked)
is said by lighting the whole panel, because from across a room a badge is
invisible and a colour is not. Open one per seat from **Open podium**, under the **▸** beside
each player on the host desk; it remembers which player it is showing, so a
reload doesn't mean re-picking five tablets.

**`/scores`** is all of them at once, for a control desk or a second monitor:
ranked cards, who is in and by what margin, whose phone call is running, and who
has bet what.

## Saving a game for later

A quiz rarely finishes in one sitting. **Save game** on the host desk freezes
the room (the board with its spent tiles, everyone's name and score, which
round you were on) under its own room code. It comes back from the front page,
or from `/host?code=XXXX`.

The relay also autosaves a few seconds after every change and again when the
last person leaves, so a closed laptop or a Ctrl-C mid-round is recoverable
rather than fatal. What is deliberately *not* saved is transient: the buzzer
race, a running countdown, an in-flight lifeline. A game resumes at rest, never
with a clock that expired on Tuesday.

A live room always beats its own saved copy: resuming can never clobber a game
that is currently being played.

## The host desk

Two halves, one page, because on the night you flip between them constantly.

**Build** works with nothing else running. Click a tile to write it: clue text,
an answer only you ever see, points, and optionally an image or a sound. Mark
tiles as **Noggin’ Nitro** by hand, or hit **✦ Scatter Nitro** to place them the
way the show does. A Nitro tile is found rather than announced: whoever picks it
stakes part of their score before seeing the clue, alone, with no buzzer race.
Win and you gain the wager, miss and you lose it, so staking everything is what
doubles your score, which is the whole appeal of finding one. Everything autosaves to the relay, so closing the tab at 1am doesn't
cost you the quiz. Export drops a `.noggin.json` you can mail to someone.

Boards can be opened, **duplicated** (⧉; next month's quiz usually starts as
this month's skeleton, with fresh ids so the copy is its own record) or deleted.
Rounds are deleted from an ✕ on the round tab you're looking at; the last
remaining round has no ✕, since a board with no rounds is not a board.

Before the first clue, **Test the buzzers**. "Everyone has joined" and
"everyone's button reaches the relay" are different questions, and only the
first was answerable from the desk. A phone can hold a seat and a name on a
socket that died ten minutes ago, or sit in an in-app browser that swallows the
press, and you'd find out on clue one in front of everybody.

So the room is asked to press, and you watch them land: a tick per phone, its
round-trip beside it, and *Open the board* turning gold once every seat has been
heard from. A test press is inert: it scores nothing, spends nobody and is not
a race entry. It works outside a clue precisely because that is when you
want to check. The same button is on the run desk between rounds, for a phone
that has gone flat since the lobby.

The round-trip figure is self-reported by each phone and is **diagnostic only**;
it never touches the ordering of a race, because a client that could claim to be
fast eventually would. It is the difference between "Bob keeps losing" and "Bob
is on the wifi in the kitchen".

**Run** is the desk during the show:

- The mini board on the left is how you pick. The big screen follows.
- **Open buzzer** starts the race. First press wins; everyone else's press is still
  recorded with its margin, so a photo finish can be settled by eye.
- **Correct** / **Wrong** rules on the player holding the floor. A miss deducts
  and reopens the buzzer for everyone who hasn't answered yet.
- **↻ Everyone again** appears once people are out, and turns gold when *all*
  of them are. Arming cannot help at that point, because a player who has answered is
  out for the rest of the clue, so the buzzer would open with nobody able to
  press it. This clears who is out and opens it in one move.
- **▸** beside a score opens that player's history (every change, what it was
  for, and the running total), plus their podium link and **Remove player**.
  "Why am I on 400?" now has an answer.
- Any score can be corrected by clicking it. Hosts make mistakes and arguing
  with software in front of an audience is not an option.
- ☎ grants Phone a Friend. Players can ask from their phone; you still decide.
- **↩ Undo** takes back the last ruling: the score, the spent player, the
  buzzer and the tile all go back to where they were. ✓ and ✕ are two adjacent
  buttons pressed under pressure while talking, and fixing a mis-tap by hand
  means editing three things separately in front of an audience.

The **Room** menu in the header switches between your games, starts new ones,
and deletes any of them, not only the one you are on. Deleting ends the live
game and removes the saved copy: everyone in it is disconnected and told why.
The same ✕ is on each game on the front page.

Keys, because the other hand is holding a microphone:

| | |
| :--- | :--- |
| <kbd>space</kbd> | arm / lock the buzzer |
| <kbd>y</kbd> <kbd>n</kbd> | correct / wrong |
| <kbd>r</kbd> | reveal the answer |
| <kbd>p</kbd> | pause / resume the room |
| <kbd>enter</kbd> | next clue |
| <kbd>esc</kbd> | reset the buzzer race |
| <kbd>⌘/ctrl</kbd>+<kbd>z</kbd> | undo the last ruling |

## The survey round

"We asked a hundred people." Optional, and played **last**, after the final,
and after any tie-break has settled it. **Up to five questions**, each with its
own board of hidden answers; whoever buzzes first says one, and it is either on
that board or it is a strike and the buzzer goes straight back out. Clear a
board, or give up on it, and the host moves to the next question. Points already
won stay won: each question is its own board, not its own game.

The reason it goes last: **it is a scramble, not a reckoning.** A blind wager
cannot rescue somebody 2000 behind, and eight answers on a board can, so a game
that was effectively decided stays live to the final slot.

Whoever buzzes **types their answer on their phone**, and it appears on the
host's screen. The host's job here is a matching problem (is this thing on the
list) and matching something you half-heard across a noisy room is how the
wrong slot gets opened.

### Asking a hundred people

The format's conceit is that the board came from somewhere, so it can. **Copy
link** on the survey editor gives you a public page, `/survey?code=XXXX`, to
hand to colleagues, a group chat, anyone. No account, no room code to type, no
seat taken, and nothing about the game visible: it shows the question, takes one
answer, and that is all it can do.

Answers are folded into what people *meant* rather than what they typed: case,
punctuation, spacing and a leading article, so "bin bags", "Bin Bags" and
"binbags." are one answer rather than three. Deliberately shallow: anything
cleverer starts merging things that are genuinely different, and you are about
to read the list anyway. The label put on the board is the spelling most people
used, preferring the one that needed no article stripped.

**Build the board** turns the top of that question's tally into slots, with
points scaled off the votes. Each question tallies separately. Edit anything
afterwards.

It is the one door here open to the internet by design, so it is capped: 1000
responses a room, 60 characters each, and it only answers for a room that is
actually open. Collection can be closed without disabling the round.

Three things are deliberately *not* modelled: control of the board, play-or-pass
and the steal. They are most of Family Feud's rulebook and all of its
bookkeeping, and in a living room they turn a fast round into an argument about
procedure. Every answer is simply its own race.

## The final clue

Off by default; switch it on from the **✦ Final** tab in the builder. It plays
the way the show does, and nothing like the rest of the game:

1. **Bets.** The category goes up, the clue does not. Everyone still in the
   black stakes part of their score on their phone. A bet is blind: the relay
   never shows one player another's, and neither does the big screen.
2. **Writing.** The clue appears and a clock runs. Answers are typed and locked
   when the host stops the clock or the time runs out.
3. **The reveal.** The host turns players over one at a time, poorest first,
   because revealing the leader early spoils the arithmetic for the room. Each
   ruling pays or docks that player's own bet.

Anyone on a non-positive score sits it out, since there is nothing to stake, and
anyone who never bets is staked at nothing rather than holding the room up.

## When it ends level

A quiz has one question to answer, and a tie leaves it open. So if the game
finishes with the top two, or three, on the same score, the desk offers a
**tie-break**: sudden death, the tied sides and nobody else, first correct
answer takes it.

**Nothing is scored.** They tied, and they stay tied; what the play-off produces
is a *winner*, which is a different fact and is recorded as one: a ♛ beside the
name on the final scores. Awarding a point instead would leave the board saying
something that did not happen, and somebody would notice.

Everyone who is not in it can see they are not in it: their buzzer greys out and
their phone says *Tie-break: watch*. A buzzer that still worked for the rest of
the room would decide somebody else's play-off by accident.

A miss puts that side out and leaves it to the others. If **everyone** misses,
nobody has won anything, since the last one standing answered nothing either, so the
host runs another round, or awards it by hand when the room settles it some
other way (a coin, a closest-to, a concession).

Write the clue on the **✦ Final** tab, under the final itself. It is optional:
with nothing written the host can still arm the buzzer and read something out,
but a tie is a poor moment to be inventing a question.

## Importing from a spreadsheet

Almost nobody writes forty clues by clicking forty tiles. **CSV** in the builder
takes a paste or a file:

```
category,value,clue,answer,daily
STONE,200,"Black, veined with gold",marble,
STONE,400,Formed under pressure,diamond,yes
METALS,200,Au,gold,
```

Categories become columns in the order they first appear and values become rows,
low to high. A header row is optional, tabs work as well as commas (which is
what a spreadsheet paste gives you), and quoted commas inside a clue survive.
Bad rows are reported by line number rather than failing the file, so you get told
which two of forty are wrong. Nothing is replaced until you confirm the preview.

## Evening out connections

Off by default; **Even out connections** in the game rules. Without it the race
is partly a broadband test: the buzzer opens at the relay, a player on 300ms
doesn't *see* it open for 150ms, and their press takes another 150ms coming
back, so they are racing someone on 30ms with a 270ms handicap they can't do
anything about.

Turned on, each press is credited its own round trip and the race is judged on
reaction instead. Two things keep it honest:

- **The relay measures the lag itself**, timing protocol-level pings every 5s
  and taking the median of the last five, so one wifi hiccup doesn't become
  somebody's handicap. The figure a phone reports about itself is never used
  here, because a client that could claim to be slow would learn to.
- **The credit is capped at 500ms.** Someone genuinely on two seconds isn't
  getting a fair race whatever we do, and an uncapped credit would hand them
  the win for pressing a second late.

The catch is that the fast player's press still *arrives* first, so awarding on
arrival would undo the whole thing. The race therefore stays open for a beat,
as long as the worst connection in the room needs and capped at 400ms, and then
the best corrected time wins. Players who pressed see "In: settling the race";
the host's list of contenders is re-sorted into the finish that was judged.

With no measurements yet, the settling window is zero and the buzzer behaves
exactly as it always did. It cannot be made perfect: latency isn't constant,
and someone who stalls their own connection can still buy a little credit. It's
a party correction, not a tournament one.

## How the buzzer is fair

The relay is the referee. A phone never decides anything: it sends "I pressed"
and the server timestamps arrival, over an open WebSocket. Nothing on that path
polls or waits for an interval. On a LAN that's a couple of milliseconds of
jitter against human reaction times of two hundred.

The transport is tuned for it: Nagle's algorithm is off (it would hold a press
back up to 40ms waiting for data that never comes), compression is off (deflate
costs more than it saves on a 300-byte frame), and the relay serialises each
state once per *view* rather than once per socket.

The race list shows margins behind the winner, `+40ms`, rather than time since
the buzzer opened, which is mostly a measure of how long the host talked.

**A press is never silently lost.** If the socket happens to be down, the buzz is
queued and sent the moment it reconnects, and dropped if two seconds pass, since
arriving late would enter a race that is already over. The button says so rather
than looking dead.

**It works on the browsers people actually have.** Pointer *and* touch are both
handled, since the in-app browsers links open in do not all implement Pointer
Events. Nothing the buzzer needs depends on `localStorage`, which Safari lets
you read and then refuses to write in Private Browsing. Storage here only
remembers a seat, so it degrades to a no-op instead of taking the page down.

Pressing **before** the host arms costs a short lockout (500ms by default), so
mashing the button from the moment a clue appears gains nothing. Losing the race
by 60ms is *not* the same offence and costs nothing.

**Arm the buzzer automatically** opens it with the clue instead of waiting for
you. Pair it with a **reading time** so the room hears the question before the
race starts. At zero it opens the instant the clue appears, which rewards
whoever is fastest rather than whoever knows it.

Answers are never sent to a client that shouldn't have them. The big screen and
the players' phones both receive the board with every unplayed clue's text,
answer and daily-double flag stripped out; the live clue's answer arrives only
when the host reveals it. Opening devtools on the TV gets you nothing.

## Teams

Turn on **Play in teams** in the builder's game rules. Several phones then share
one score, one lifeline purse and, the part that matters, **one buzz**.

The rule that keeps it honest is that the buzzer thinks in *sides*, not seats. A
team gets one entry in the race however many phones it fields, and a wrong
answer puts the whole team out of the clue rather than letting them work through
their members until someone guesses right. Otherwise the biggest team simply
wins.

- Two teams appear when you switch it on, and phones are seated on the smallest
  as they arrive, so nobody is ever left unable to buzz for anyone.
- **⇄ Even up** deals everyone out in the order they joined. Deliberately not a
  shuffle: you are looking at the roster while you press it, and a reshuffle
  that moves people you already placed reads as the button having gone wrong.
- Rename a team by clicking its name. Move someone with the dropdown on their
  chip. No drag, because half of this is driven on a tablet.
- Deleting a team leaves its players in the game, off the sheet until you give
  them a side.
- Switching team mode on mid-game carries what people have already won onto the
  side they now play for. Switching it off and on again does not re-add it.
- The final is played by sides too: one blind bet, one answer slip, one reveal
  per team, and any member can write it, but only their own team sees it before
  the host turns them over.

Every screen follows: the big screen, the podiums and the scoreboard show teams
with their members listed underneath, and a player's own phone shows the team
name above the score so they know whose number is moving.

## Pause

<kbd>p</kbd>, or **❚❚ Pause** on the desk and **❚❚ Hold** on the controller.
Quizzes stop: someone gets a drink, an argument breaks out, the pizza arrives.

The buzzer shuts, the big screen covers the board with a PAUSED card, and any
running countdown is **banked rather than cancelled**: resuming gives back
exactly the time that was left, so a break doesn't quietly cost whoever had
buzzed the seconds they were owed. Putting a new clue up counts as resuming.

## Media

Drop an image, an audio file or a video clip onto a clue in the builder. It
uploads to the relay so every device streams from one place, and the board only
ever stores a path, so a phone resolves it against a host it can actually reach.

Audio clues get a visualiser on the big screen so the room can tell something is
happening. Video autoplays on the big screen with its controls left on, so the
host can replay a clip the room asks to see again. It does *not* autoplay on
players' phones: everyone is looking at the TV, and a dozen handsets each a
second out of step is the worst possible outcome. Files are served with range
support, so scrubbing works and Safari will play them at all.

Uploads cap at 25MB (`NOGGIN_MAX_UPLOAD`).

On the big screen the clue **fits, always, without scrolling**, because nobody scrolls
a projector. The words and the answer take the height they need and the picture
takes whatever is left, so revealing an answer shrinks the image rather than
pushing it off the bottom. Sizing media in `vh` was the bug: it knows the height
of the window, not the height of the gap between a three-line clue and a
revealed answer.

## The buzzer screen

Fixed to the window, never scrolled. A phone that has to be scrolled to reach
the buzzer is a phone that loses the race, so the header, the mirrored clue and
the footer take only what they need and the button gets the rest.

Whether the clue is mirrored onto phones is the **host's** call, from the game
rules in the builder, or from *Players' phones* on the run desk, which is where
you actually are on the night. It takes effect immediately, no reload.

On, it's how the person at the back who can't see the TV plays at all. Off, the
room is looking at the big screen and everyone gets a bigger buzzer for it
(293px instead of 244px on a 375pt phone).

Off means the words are **never sent**, not hidden with CSS: a phone gets the
category and the value so it doesn't look broken, and nothing else, the answer
included, even on the reveal. The one exception is the final clue, which is
played *on* the phones by writing an answer; withholding it there wouldn't hide
the round, it would end it.

## Keeping the screen on

A phone locks itself after thirty seconds, and a locked phone is a player who
cannot buzz: they have to wake it, unlock it and find the tab, by which point
the clue is over, and they never learn they were out of the game. It is the
most avoidable way to lose a race and it happens to somebody every time.

So `/play`, `/display`, `/cards`, `/control`, `/podium` and `/scores` all hold a
**screen wake lock** for as long as they are open. Two mechanisms: the Wake Lock
API where it exists (Chrome/Android 84+, Safari 16.4+), and a muted looping
1px video for iOS 16.3 and earlier, which will not sleep while it believes it
is playing something.

The part that matters, and the part most implementations get wrong: **a wake
lock is released for you the moment the page is hidden, and does not come
back**. Glance at a notification and it is gone. So it is re-acquired on every
return to visibility, and rather than trusting the browser to fire a `release`
event, the sentinel is asked whether it is still alive at the one moment that
matters. If the lock cannot be taken at all, the player's screen says so
instead of pretending.

## When the buzzer misbehaves

Add `&debug=1` to a player link, `/play?code=XXXX&debug=1`, and the phone
explains itself: which events the button is receiving, whether the press reached
the socket, whether the relay agreed, and what the browser admits to supporting.

It exists because "the buzzer doesn't work in Safari" is unanswerable from a
laptop. The failure only happens on a device nobody debugging it is holding,
with no console and no devtools, belonging to someone who is at a party. A
screenshot of that panel settles it in one round trip instead of five.

The line to read first is **button events**. Nothing there at all means the
press is not reaching the button: a layout or overlay problem. Events listed
but no arrow means they are arriving and being de-duplicated. An arrow with
`in the race: no` means the press was sent and the relay declined it, which is a
game-state answer (locked, spent, already in) rather than a device one.

## Reconnection

Everything survives a reload, and everything survives the network going away.
The room owns the game state, not the host tab.

A phone that walks out of range does not get a close event. The socket simply
stops carrying anything, and a browser can sit on that for minutes. So the
client pings every 5s and treats 12s of silence as death, rather than trusting a
socket that still claims to be open. On a buzzer, "connected" being a lie is the
worst failure there is, because the player has no reason to doubt it.

Coming back is immediate rather than backed off: the first retry has no delay,
and `online`, `pageshow` and the tab becoming visible all trigger a reconnect at
once, since each is a better signal than a timer, and each is the moment someone is
about to look at their buzzer again. Players see their round-trip time, so
"is it me or the wifi?" has an answer.

- A player who locks their screen or drops off wifi comes back to the same seat,
  name and score for five minutes. That works from the id their phone remembers,
  and failing that from their **name**: a cleared browser, a private tab or a
  different phone entirely still gets them their score back, because a name
  matching a seat nobody is sitting in is that person returning. A seat someone
  is *currently* holding is never handed over; a second real Alice becomes
  "Alice 2" rather than inheriting the first one's points.
- The host desk reopens the game it was last on. Its address carries the room
  code, so a reload rejoins rather than starting again. New games only ever
  come from **+ Start a new game**.
- The big screen holds no state at all and can be reloaded mid-clue.
- The host desk rejoins the room code it opened last, rather than minting a new
  one that's already on a projector and in five phones.
- After a relay restart every phone reconnects at once. Two of them waking the
  same saved game while the store is still answering used to build two live
  copies, and whoever joined the first one sat in a room nobody else could see.
  The second lookup now adopts the room the first one made.

## Guessing a room code

A code is four characters, about a million of them. Nobody mistyping gets near
that, but a script can walk it, and saved games stay joinable for thirty days.
So a wrong code costs the caller: sixty misses in ten minutes per address, over
the socket, `/api/lobby` and `/api/survey` alike, then a short wait. A wrong
controller key counts the same. Sixty is generous on purpose, because a whole
party can share one public address. A room that is already live is never
refused, so phones rejoining it are not caught by a neighbour's typos; only
misses and wakes of saved games are gated. Phones only ask `/api/lobby` once
all four characters are in. On a LAN with no proxy each phone is counted by its
own address; behind a local proxy with no trusted header nothing is counted, the
same rule as the sign-in throttle. On loopback `CF-Connecting-IP` is believed
before `X-Forwarded-For`, which is only safe while the origin is reachable
solely through the Cloudflare tunnel: anything else in front could forge it.

Pages also carry `frame-ancestors 'self'`, `X-Frame-Options`, `nosniff` and a
referrer policy, so another site cannot frame the host desk under a fake
button. Scripts are not restricted by CSP yet: Astro hydrates islands from
inline scripts, and a script CSP needs hashes for them.

## Question Pool and Community Boards

Three places on the front door: **Play** (the existing host desk), **Question
Pool** (`/pool`) and **Community Boards** (`/community`). Both new ones need the
Postgres store; on file storage they say so and the rest of the app is unchanged.

### Publishing a board

Every board is private, and nothing ever makes one public except its owner
pressing **Publish** in the builder. The dialog shows exactly what will go out,
asks for a description, tags, an event type and an optional author name, and
will not publish until the owner ticks that they have the right to share it.

The relay publishes a **snapshot**: the saved board with its owner, folder and
private id removed and every tile reset to unplayed. The public page gets a
fresh random id (16 characters), never the private board id, so a private board
cannot be found by guessing. Later edits stay private until the owner presses
**Update**. **Unpublish** removes the listing, the public link, the bookmarks and
the pool usage in one transaction; deleting a published board unpublishes it
first. Only the owner can do any of this: the route checks the session and the
SQL checks `owner_id` again.

### The pool

Questions arrive two ways:

- **From published boards.** Text clues (not picture or sound clues) become pool
  questions, labelled *Community*. A clue that came from the pool keeps its
  `poolId`, so reusing it counts as another use of the same question rather than
  a new copy. Private boards never feed the pool.
- **From discovery.** See below. Labelled *Sourced* or *Unverified*.

Usage is a table of (question, public board) pairs, so "used in 2 public boards"
is a count of real links, and the detail view lists those boards by public
title and author name only. Play counts go up when a game that used a pool
question or a copied community board ends, and nothing else about the game is
stored there.

Sorting: recently added, trending (plays in the last 7 days), most and least
used, *undiscovered* (no public board and never played) and random. The
editorial collections (*Things You Probably Know*, *Sounds Fake, Is Real*, and
so on) are tags on top of the sixteen categories, not a replacement for them.
Categories and tags are plain text columns, so adding one needs no migration.

### Adding from the pool

**+ Pool** in the builder opens the browser over the board. Pick several
questions, edit their wording if you like (the pool keeps the original), and
drop them into the empty tiles of a category or a new one. A question already
on the board cannot be picked twice. Closing the dialog leaves the board as it
was. On a community board page, **Play this board** and **Use as a starting
point** both make a private copy in your account; the original is only read.

### Duplicates

Checked when a question enters the pool, in this order:

1. Same normalised question and answer (case, accents, punctuation and a leading
   "the" ignored): the existing question is reused.
2. Same answer and very similar wording (word-trigram similarity): treated as
   the same question.
3. Similar wording with a related answer, or the same wording with a different
   answer: kept, but held as *pending* with a "similar to" note for a moderator.

Two different questions with the same answer are both kept. A template asking
about different things ("Kenya" and "Chile") is not a duplicate.

### Discovery

`server/discovery.js` asks the Wikidata SPARQL service for facts and turns each
row into a question with a fixed sentence template: capitals, chemical symbols,
Best Picture directors, company founders and national high points. No language
model is used, so there is no paid dependency. A model could be added later as
another source behind the same validation.

Every candidate is validated (no unresolved entity ids, the answer not given
away in the question, a known category, an `https` source) and checked for
duplicates. Each one stores its source URL, licence and retrieval time, and a
`wd:<template>:<item>` key, so the same fact is never added twice. Templates
whose answers are reliable go straight in as *Sourced*; the rest wait as
*pending*. Nothing is ever labelled *Verified* until a moderator approves it.

Limits: one run shortly after boot and then every six hours, at most four runs
in any 24 hours (counted in the database, so restarts do not reset it), three
queries per run, 25 new questions per run, a 45 second timeout per query. A
failing source is recorded on the run and skipped. The admin can trigger a run
from `/admin`, at most three an hour. `NOGGIN_DISCOVERY=0` turns it off.

**Sources and licensing.** Wikidata content is CC0, so facts taken from it carry
no licence condition. Questions cite the item anyway. Question wording is
written by the templates and never copied from a quiz database or question
collection. Any new source must permit this use and must be cited the same way.

### Reports and moderation

Anyone can report a question or a board (incorrect answer, ambiguous, outdated,
duplicate, inappropriate, copyright or attribution, spam), at most 10 an hour per
account or IP. Three open reports on a published question or board flag it,
which takes it out of public view until a moderator decides. Visitors' reports store no IP or
other identifier; signed-in reports store the account id.

`/admin` lists pending and flagged questions with their sources, reports and any
"similar to" match, and reported boards. The admin (the same hardcoded account
that issues reset links) can approve, reject or archive questions and restore or
take down boards. A board taken down cannot be republished by its owner. Every
decision goes into a moderation log with the old and new state.

### Privacy and retention

Public pages show a board's title, description, tags and the author name the
owner typed (default "A NOGGIN’ host"). Account emails and names are never
returned by these routes. Text that users submit is stripped of control
characters, length-limited, and rendered by React as text, never as HTML.
Source links must be `http` or `https`. Play events (a board or question id and
a time) are deleted after 180 days, resolved reports after a year, and
discovery run records after 90 days. Deleting an account removes its bookmarks
and likes and unlinks the account from its reports, moderation log entries and
contributed questions.

## Sound

The game makes its own noises (the tile, the buzz-in, the early-press reject,
the verdict, the countdown, the Nitro) synthesised in the browser from
oscillators and noise. No assets, no licensing questions, and no loading state
on the one page that must never be loading. Browsers won't start audio without a
gesture, so the big screen arms itself on the first click anywhere.

**The soundboard and the music bed are currently off**, pending a choice of
sounds. The wiring is all there and unused: a sample engine, a fifteen-cue
roster, a looping bed that ducks under a clue, and relay messages to fire them.
Turning it on is dropping MP3s into `public/sfx/` and flipping one constant.
See [`public/sfx/README.md`](public/sfx/README.md) for the filenames.

The split it is built around, for when that happens: **samples** for what the
room reacts to, because oscillators can imitate a bell but not a crowd;
**synthesis** for the tight cues where the sound has to land *with* the press and
a decode is a risk not worth taking. Synthesis is also the fallback for every
sample, so a missing file costs you the recording, not the cue.

Cues play on the **big screen**, because that is where the speakers the room can hear
are, and a cue coming out of the host's laptop is a cue only the host enjoys.
