# Design tokens

Black marble shot through with liquid gold, royal purple as the accent. Every colour below was extracted from the original `src/styles/global.css` and is unchanged. The redesign adds two surface steps derived from the existing panels, and no new hues.

Tokens live in the `@theme` block of `src/styles/global.css`, so each is also a Tailwind utility (`bg-onyx`, `text-gold-dim`, `rounded-card`).

## Colour

### Ground and surfaces

| Token | Value | Use |
| --- | --- | --- |
| `void` | `#07060a` | Page and stage background. Projector black |
| `onyx` | `#101017` | Raised ground |
| `panel` | `#0c0b11` | Card body |
| `panel-2` | `#15141d` | Raised card, podium, tile top |
| `panel-3` | `#1d1b27` | New. Highest surface: room code tiles, TV frame on the home page |
| `edge` | `#2b2733` | Default border |
| `edge-strong` | `#3a3444` | New. Border of an input group or a focused container |

### Brand

| Token | Value | Use |
| --- | --- | --- |
| `gold` | `#f2c96b` | Primary. Values, scores, primary buttons, focus ring |
| `gold-deep` | `#c9922a` | Gold borders, gradient body |
| `gold-dim` | `#7a5c1c` | Quiet gold: hover borders, secondary numerals |
| `royal` | `#241038` | Purple ground: buzzer face, calling state |
| `violet` | `#6a2fa6` | Purple fill: survey answer bars |
| `amethyst` | `#a86ce0` | Purple text: lifeline, Phone a Friend |

### Text

| Token | Value | Use |
| --- | --- | --- |
| `ink` | `#f5f0e4` | Body and headings |
| `muted` | `#a09786` | Secondary copy |
| `faint` | `#6e675c` | Labels, meta. Not for anything a player must read during play |

### Semantic

| Token | Value | Meaning |
| --- | --- | --- |
| `good` | `#4fd6a0` | Correct, connected, buzzers open |
| `bad` | `#ff5f7a` | Wrong, negative score, error, disconnected |
| `live` | `#ffcf3d` | Holds the buzzer, in play right now |

Meanings are fixed across every screen: green is never decorative, `live` only marks whoever holds the floor.

### Gold as material

Gold text is a gradient, not a flat colour. `.brass` (display) and `.brass-sm` (numerals, small marks) clip `#fdf0c8 > #f2c96b > #d9a63c > #a8781f` to the glyphs with a dark edge and a warm bloom. `.gleam` gives the same lift but keeps the element's own colour, for green and red verdicts.

### Avatars

`src/components/ui/Avatar.jsx` colours each player from their name, hashed into the house hues only: `gold`, `amethyst`, `good`, `gold-deep`, `bad`, `live`, `violet`. A team colour overrides it. The same name gets the same disc on every screen and every reconnect.

## Type

| Role | Face | Where |
| --- | --- | --- |
| Display | Righteous | Wordmark, headings, categories, clues on the TV, player names |
| Value | Anton | Point values, scores, timers. Always `tabular-nums` |
| Body | Space Grotesk 400 to 700 | Copy, controls, labels |

Two scales:

- **Pages (home, desk, phone)**: rem sizes. Hero `clamp(3.5rem, 8vw, 9rem)` wordmark, `clamp(1.6rem, 3vw, 2.6rem)` headline, 1rem body, `.label` 10.5px uppercase at 0.18em tracking.
- **TV stage**: everything is a multiple of `--stage: min(1vw, 1.78vh)`, with a pixel floor: `max(12px, calc(var(--stage) * N))`. On 16:9 one stage unit is 1vw, so a 4K panel renders at twice the size of 1080p. Board values size from their own tile with container units (`.board-value`).

## Shape

| Token | Value | Use |
| --- | --- | --- |
| `radius-tile` | 0.875rem | Board tiles, small art frames |
| `radius-card` | 1.25rem | Cards, input groups, phone panels |
| `radius-sheet` | 1.75rem | Large frames (TV mock, dialogs) |

TV surfaces use `vmin` radii (`rounded-[1.2vmin]` to `[2.4vmin]`) so corners scale with the panel.

## Elevation

One recipe: a top inner highlight in gold at 8 to 14% (`inset 0 1px 0 rgba(242,201,107,0.1)`) plus a soft black drop. No glass beyond the existing `.panel` blur. Whoever holds the buzzer gets a `live` glow; nothing else glows.

## Interaction states

| State | Treatment |
| --- | --- |
| Default | `.btn`: dark gradient, `edge` border |
| Hover | Border to `gold-dim`, surface lifts one step |
| Focus | 2px `gold` outline, 3px offset, on every focusable element (`:focus-visible`) |
| Active | 1px press down |
| Disabled | 35% opacity, `not-allowed` cursor |
| Primary | `.btn-gold`: travelling molten gradient, dark text |
| Success / error | `.btn-good`, `.btn-bad`; inline messages in `good` / `bad` |
| Loading | Label changes in place ("Joining…"); the button keeps its size |

Touch screens (`pointer: coarse`) get a 44px minimum on every `.btn` and `.field`, and 16px input text so iOS does not zoom.

## Motion

Motion (`motion/react`) for things entering and leaving lists; CSS keyframes for one-shot stage moments.

| Moment | How | Timing |
| --- | --- | --- |
| Player joins (TV and phone lobby) | Spring drop-in, `layout` reflow | stiffness 420, damping 26 |
| Phone "you're in" avatar | Spring scale | stiffness 380, damping 20 |
| Home hero, format cards | Fade up, staggered on scroll | 450 to 600ms, `ease-out-quart` |
| Buzz-in, verdict | `slam`, `shake` (CSS) | 450ms |
| Nitro | `slam` + `flare` | 700ms |
| Score change | `useRolling` count-up | per-frame |
| Podium holding the buzzer | Lift + glow | 300ms `ease-out-back` |

Easings: `--ease-out-quart` `cubic-bezier(0.25, 1, 0.5, 1)` for entrances, `--ease-out-back` `cubic-bezier(0.2, 1.3, 0.4, 1)` for a small overshoot on state changes.

Reduced motion: each page root is wrapped in `<MotionConfig reducedMotion="user">`, and a global `prefers-reduced-motion` rule collapses CSS animations and transitions. Nothing animates during an open buzzer except the buzzer itself.
