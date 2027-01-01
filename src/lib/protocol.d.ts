/**
 * The relay's wire shapes, as the frontend reads them. Source of truth is
 * backend/server/game.js (`project`) and backend/server/index.js (message
 * switch). tests/contract.test.js checks the fields below against a live relay.
 * Fields the screens do not read are left out on purpose.
 */

export type Phase = "lobby" | "board" | "wager" | "clue" | "intermission" | "final" | "survey" | "tiebreak" | "ended"
export type Role = "host" | "display" | "player" | "controller" | "spectator"

export interface Player {
  id: string
  name: string
  score: number
  connected: boolean
  /** Host desk only: a new device asked for this seat by name. */
  asking?: boolean
  lifelines?: { phone: number }
}

export interface Team {
  id: string
  name: string
  color: string
  members: string[]
  memberNames: string[]
  score: number
  lifelines?: { phone: number }
}

export interface Buzzer {
  armed: boolean
  winner: string | null
  spent: string[]
  lockedUntil?: Record<string, number>
  settleUntil?: number
  order?: { playerId: string; at: number }[]
}

export interface Clue {
  category: string
  prompt: string
  answer?: string
  media?: { kind: "image" | "audio" | "video"; url: string }
}

export interface Timer {
  kind: string
  duration: number
  endsAt: number | null
  left?: number
}

export interface Round {
  name: string
  categories: { title: string; clues: { value: number; used: boolean; nitro?: boolean }[] }[]
}

export interface RoomState {
  code: string
  codeHidden?: boolean
  phase: Phase
  paused?: boolean
  players: Player[]
  teams?: Team[]
  unit?: string
  buzzer: Buzzer
  clue: Clue | null
  stake: number
  revealed: boolean
  timer: Timer | null
  lifeline: { playerId: string; seconds: number; endsAt: number | null } | null
  wager: { playerId?: string; teamId?: string } | null
  board: { title: string; round: Round | null; roundCount: number }
  lastCorrect?: { by: string; clue: string; amount: number } | null
  tiebreak?: { contenders: string[]; spent: string[] } | null
  survey?: { mode: "buzz" | "turns"; turn?: string; shown?: boolean; said?: { text: string } }
  check?: { complete: boolean; hits: Record<string, number> } | null
  settings?: { noScreen?: boolean; hideOnBuzz?: boolean; reactions?: boolean }
}

/** Client to relay. Every message is `{ type, ...payload }` JSON on one socket. */
export type ClientMessage =
  | { type: "join"; role: Role; code?: string; name?: string; token?: string; teamId?: string }
  | { type: "buzz" }
  | { type: "react"; index: number }
  | { type: "lifeline:request"; lifeline: "phone" }
  | { type: "final:wager"; amount: number }
  | { type: "final:answer"; text: string }
  | { type: "survey:say"; text: string }
  | { type: "clue:select"; catIndex: number; clueIndex: number }
  | { type: "judge"; correct: boolean; playerId?: string }
  | { type: string; [k: string]: unknown } // the host desk's ~70 other verbs; see docs/INTEGRATION.md

/** Relay to client. */
export type ServerMessage =
  | { type: "joined"; code: string; playerId?: string; token?: string }
  | { type: "state"; state: RoomState; effects?: { kind: string; playerId?: string; unitId?: string }[] }
  | { type: "react"; id: string; emoji: string; from?: string }
  | { type: "error"; code?: string; message: string }
