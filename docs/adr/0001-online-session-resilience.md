# ADR-0001: Online play — resumable sessions, liveness, and a two-door pairing UX

**Status:** Accepted — four stages implemented 2026-12-04; Stage 5 added and implemented
2026-12-06 after a report from a real pair of devices
**Date:** 2026-12-04
**Deciders:** repository owner
**Scope:** `src/lib/net/*`, `src/lib/stores/game.svelte.ts`, `src/routes/online/+page.svelte`,
`src/routes/play/+page.svelte`, `src/lib/components/Lobby.svelte`, `src/routes/api/signal/+server.ts`

## Context

Online play is host-authoritative WebRTC over a single `RTCDataChannel`. Three pairing paths
(4-digit room code, QR/share-link direct pairing, push invitation) all end at the same open
channel, after which the host owns the match and broadcasts a redacted `GameState` on every move.

The design has one structural property that limits everything else: **the match is identified by
the transport object**. `GameStore.#attach` (`src/lib/stores/game.svelte.ts:290`) is the only way
into an online game, and it sets `state = null`, `namesSettled = false`, `started = false`. The
host then deals a new game in `#settleNames` once the `hello` exchange completes. So a second
`RTCPeerConnection` cannot continue an existing match — attaching one destroys it.

Three consequences follow, and they are the three things this ADR addresses:

1. **No connection can be repaired.** The only exit from a dropped channel is
   `src/routes/play/+page.svelte:140` — a full-screen "Opponent disconnected" panel whose single
   button is "Back to menu". The match is gone.
2. **Nothing about an online match is persisted.** `#persist` returns early when `isOnline`
   (`src/lib/stores/game.svelte.ts:506`), so a reload, an iOS PWA being reclaimed in the
   background, or a crash ends the match on both sides.
3. **Pairing is presented as a choice of transport.** `/online` asks the player to pick between
   "Host a game", "Join a game" and "Pair by QR code" before anything happens, and carries
   7 `mode` values plus 4 `directStep` values to describe where they are
   (`src/routes/online/+page.svelte:18`, `:35`).

### Observed failure modes and defects

Found while reading the current code; each is independent of the decisions below.

| # | Where | What happens |
| --- | --- | --- |
| F1 | `src/lib/net/peer.ts:25` | `disconnected` is treated exactly like `failed`/`closed`. Per the WebRTC spec `disconnected` is transient and recovers by itself; the channel often survives it. Today a brief lift/tunnel/Wi-Fi blip permanently sets `connected = false`, and nothing can ever set it back: `transport.onopen` fires on the channel's `open` event, which does not fire a second time. |
| F2 | `src/lib/stores/game.svelte.ts:149` | A guest's move is silently discarded while `!connected`. The player taps a card and nothing at all happens — no message, no queue. |
| F3 | `src/lib/stores/game.svelte.ts:28` vs `src/lib/net/signal.ts:12` | A host watching a room code gives up after `WATCH_MS` (3 min) while the room stays joinable for `ROOM_TTL_MS` (10 min) and is never deleted. Someone who joins at minute 4 writes an answer nobody is polling for and then waits at "Connecting…" until the 20 s watchdog. |
| F4 | `src/lib/stores/game.svelte.ts:433` | The host consumes the first answer and stops polling. If the ICE handshake then fails, there is no second attempt — and because `/api/push/waiting` excludes any answered room (`src/routes/api/push/waiting/+server.ts:47`), the invited partner can no longer find that room either. One failed handshake burns the invitation. |
| F5 | `src/lib/stores/game.svelte.ts:447` | `#watchConnect` is a one-shot 20 s timer that only writes a message into `netError`. There is no retry, no relay-only second attempt, and the half-built transport stays attached with `role` still set. |
| F6 | `src/routes/play/+page.svelte:38` | The `onMount` cleanup function is unreachable on every path that actually plays — both earlier branches `return` before it. The screen wake lock is never released and the `visibilitychange` listener accumulates on each navigation to `/play`. |
| F7 | `src/routes/online/+page.svelte:196` | `expiredFrom` is set before every invited join and is not cleared on success, so a later unrelated error (a mid-game drop, say) renders "«name»'s invitation has expired — their room has closed" and an "Invite «name» instead" button under it. |
| F8 | `src/routes/api/signal/+server.ts`, `src/lib/server/http.ts:4` | The signalling endpoint caps neither body size nor rooms per caller, and `readJson` reads whatever arrives. A compressed SDP is a few hundred bytes; the endpoint will store a megabyte. Every push endpoint has explicit limits in `src/lib/push/store.ts`; this one has none. |
| F9 | `src/lib/stores/game.svelte.ts:520` | `fetchIceServers()` runs on every host/join/direct attempt. Each run is a Netlify function call that itself makes a live upstream request to Metered, paid for before ICE gathering can even start. Nothing is cached, and nothing is prefetched while the menu is on screen. |
| F10 | `src/lib/components/Lobby.svelte:119` | Starting a game needs two taps by two people ("I'm ready", then "Start the game"), with a 10 s grace timer as a workaround for the guest who never taps. |

## Decision

Three decisions, in dependency order.

### D1 — Separate match identity from transport identity, and make a match resumable

Give a match its own id and allow a new transport to be bound to an existing match:

- `GameStore` holds `session = { sid, role, code, roomAt }` alongside `#transport`. `sid` is a
  random string minted when a match starts.
- Split today's `#attach` into `#startSession(role, transport)` (current behaviour: fresh match)
  and `#resumeSession(transport)` (binds a new transport, keeps `state`, `namesSettled`,
  `started`; the host re-broadcasts, the guest waits for the next `state`).
- Extend `hello` additively: `{ t: 'hello', proto: 1, peerId, name, sid?, resume?: true }`. The
  host compares the incoming `sid` with its own: equal → resume, so **do not deal**; absent or
  different → fresh deal, exactly as today. Older peers send no `sid` and keep working, which is
  the invariant the protocol already commits to.
- Persist the online match under its own key (`millebornes:online:v1`): `{ sid, role, code,
  roomAt, state, updatedAt }`, written by the host on every move and by the guest on every
  `state`. It is a separate key from `millebornes:save:v1` so `game.clear()` and the offline
  resume path stay untouched.
- Re-signalling uses the room the match already has. `POST /api/signal?code=<code>` with a new
  `offer` replaces the offer, clears `answer` and bumps a new `rev` field on `RoomRecord`; the
  guest's `GET` sees a higher `rev` and answers the new offer. The room code is the match's
  rendezvous for its whole 10-minute life, so no new storage concept is needed.

For a match paired by QR with no room (`direct`), recovery is "scan once more" — the resume path
itself is transport-independent, so the match survives even there.

### D2 — Treat liveness as an application concern, not only a WebRTC one

- `peer.ts` distinguishes three states instead of two: `live` (channel open and
  `connectionState === 'connected'`), `stale` (`disconnected`, or no `pong` within the heartbeat
  deadline) and `dead` (`failed`, `closed`, or `stale` for longer than the grace window). The
  transport gains `onstale`/`onlive` beside `onopen`/`onclose`, and re-reports `live` when
  `connectionState` returns to `connected` — the event F1 currently has no way to deliver.
- An application heartbeat: `{ t: 'ping', n }` / `{ t: 'pong', n }` every 5 s while a game is
  running, `stale` after 12 s without a reply. This is what catches a half-open channel, which
  WebRTC does not report: a slept laptop, a carrier NAT that dropped the mapping.
- `play()` holds one pending move while not `live` and flushes it on `live`, instead of dropping
  it (fixes F2). One slot is enough: a player cannot have two moves outstanding.
- `#watchConnect` becomes a short ladder: at 8 s without a connection, re-fetch ICE and retry
  once with `iceTransportPolicy: 'relay'`; at 20 s, surface the failure with a button that
  actually retries (fixes F5).
- The board replaces the dead-end overlay with the three states: a "Reconnecting…" strip that
  keeps the table visible, and a terminal panel only once the session is `dead` and
  unrecoverable — which, with D1, means the room has expired too.

### D3 — Present two doors, not three transports

- The menu offers the saved partners, **"Open a table"** and **"Join"**. QR stops being a
  top-level choice.
- "Open a table" shows the room code **and** a QR of `/online#c=<code>` on one screen. A friend
  in the same room scans instead of typing; a friend on the phone is read four digits or gets the
  share sheet. Serverless phone-to-phone pairing moves inside that screen as a labelled fallback
  ("No internet? Pair phone-to-phone"), which is the situation it exists for.
- "Join" is one screen with a code field and a camera button. `extractCode`
  (`src/lib/net/codec.ts:25`) already accepts a bare code, `#c=`, `#j=`, `#a=` and a full link, so
  one input can route to a room join or to direct pairing by what it finds.
- The `mode` union collapses from 7 (+4 `directStep`) to `menu | table | join | direct`. Today's
  `host` and `inviting` screens differ only in whether a partner's name is shown, and become one.
- The lobby sends `ready` automatically on arrival; the host's button is enabled immediately and
  reads "Start". The guest taps nothing. The "Save partner?" card stays, but no longer stands
  between two people and the game they are waiting to start.
- One shared connection indicator (`live | reconnecting | lost`) used by both the lobby and the
  board, instead of the board's own dot and panel.

## Options considered

The architectural fork is D1 — what a dropped connection is allowed to cost. D2 and D3 follow from
whichever option is chosen here.

### Option A: keep the session disposable (status quo)

| Dimension | Assessment |
| --- | --- |
| Complexity | None — no change |
| Cost | Zero to build; paid by players, once per dropped connection |
| Scalability | Unaffected |
| Team familiarity | Total |

**Pros:** nothing to build; no new state to keep consistent; no protocol change.
**Cons:** a 5-second mobile blip ends a match that is three hands in; F1 makes even a recovered
ICE connection unusable; a backgrounded iOS PWA loses the match with no warning.

### Option B: ICE restart over the existing data channel

| Dimension | Assessment |
| --- | --- |
| Complexity | Medium — renegotiation frames (`offer`/`answer`) in the protocol |
| Cost | Small |
| Scalability | Unaffected |
| Team familiarity | Low (renegotiation is the fiddliest part of WebRTC) |

**Pros:** no server involvement; recovers a Wi-Fi→cellular handoff if started early enough.
**Cons:** the new offer has to travel over the channel that just broke, so it covers only the case
where the channel still works — which is also the case ICE recovers from on its own once F1 is
fixed. It adds renegotiation machinery for almost no additional coverage.

### Option C: re-signal through the room the match already has (recommended)

| Dimension | Assessment |
| --- | --- |
| Complexity | Medium — `sid` on `hello`, a `rev` on `RoomRecord`, one new endpoint verb, a persisted match record |
| Cost | Small: one extra endpoint path, no new storage system, no new dependency |
| Scalability | Unchanged — the same blob store and TTL, two peers per room |
| Team familiarity | High: it reuses the room-code flow already in place |

**Pros:** survives what Option B cannot — a failed connection, a reload, a reclaimed PWA, a
device that changed network. Works for push invitations unchanged. The resume handshake is
transport-independent, so direct/QR pairing gets it too by scanning again. Recovery stays inside
the room's existing 10-minute lifetime, so no new expiry rules.
**Cons:** the match is now state that can be stale (a persisted record whose room has expired must
be refused, not resumed); `hello` grows a field; `#attach` splits in two, which is the only real
risk to today's clean "attach resets everything" invariant.

### Option D: move the authoritative game to a server (WebSocket session)

| Dimension | Assessment |
| --- | --- |
| Complexity | High — a stateful server, a session store, reconnect semantics, a second code path for the engine |
| Cost | Ongoing: connection-hours instead of static hosting |
| Scalability | Better in theory; irrelevant at two players per match |
| Team familiarity | High, but foreign to this codebase |

**Pros:** reconnection becomes trivial and a disappearing host stops ending the match.
**Cons:** it gives up the properties the project is built on — no runtime dependencies, static
hosting, and play over a LAN with no internet at all. Rejected on those grounds, not on effort.

## Trade-off analysis

- **Option C buys resilience with one new invariant to keep.** Today "a transport is a match" is
  enforced by construction. After C, three facts must agree: the persisted record, the `sid` on
  the wire, and the room's `rev`. The mitigation is to make the host the only decider — the guest
  never resumes anything on its own, it only answers the host's current offer and takes whatever
  `state` arrives. That keeps the host-authoritative model intact, which is also what makes
  resumption safe against a tampered guest claiming someone else's `sid`: a `sid` grants nothing
  except "do not deal a new hand", and the host still validates every move.
- **The heartbeat (D2) is worth its bandwidth.** Two ~20-byte frames every 5 s is nothing next to
  a full `state` broadcast, and it is the only way to tell "they are thinking" from "they are
  gone". Without it, the `stale`/`dead` distinction D2 introduces has no evidence to work from on
  a half-open channel.
- **D3 removes choices, not capability.** Every path that exists today still exists; the QR
  exchange and the pasted code are reachable from inside the screen where they are needed. The
  trade is discoverability of the offline path against not asking a first-time player to choose a
  pairing mechanism before they have a game.
- **One thing deliberately not done:** delta-encoding the broadcast. A full redacted `GameState`
  per move is a few kilobytes on a reliable ordered channel, and it is exactly what makes
  resumption free — the first broadcast after a reconnect *is* the resync. Keeping it whole is
  worth more than the bytes it costs.

## Optimizations (independent of D1–D3)

Ordered by effect per unit of change.

1. **Cache the ICE configuration and prefetch it** when `/online` mounts (F9): one request per
   session instead of one per attempt, and the credentials are already waiting when the player
   taps. Keep the 2.5 s timeout and the offline short-circuit.
2. **Long-poll the answer.** `GET /api/signal?code=…&wait=1` holds the request up to 8 s (inside
   Netlify's synchronous function limit) and returns the moment an answer lands. Join latency
   drops from up to 1.5 s — or 5 s after the first minute — to roughly zero, and a three-minute
   wait costs about 22 requests instead of about 64. If holding a function is unattractive, the
   cheaper variant is leaving the cadence alone and only raising the slow tier.
3. **Match the host's watch window to the room's life, and delete the room when giving up**
   (F3) — a `DELETE /api/signal?code=…`. This also stops `/api/push/waiting` advertising a room
   nobody is watching.
4. **Keep polling after a failed handshake** (F4): accepting an answer that does not produce a
   connection should resume polling with a fresh offer (the D1 re-offer path), not stop.
5. **Shorten `ICE_SETTLE` when there are no ICE servers** (`src/lib/net/peer.ts:11`): offline,
   only host candidates exist, and ~300 ms is enough. This is the QR path, where the two players
   are standing next to each other watching the spinner.
6. **Floor `/api/push/waiting` at one call per 10 s** — it currently fires on every
   `visibilitychange` (`src/routes/online/+page.svelte:81`), so switching apps repeatedly hits the
   function each time.
7. **Cap the signalling payload** (F8): a `MAX_SDP_CHARS` of ~8 KB, in the spirit of the limits
   already collected in `src/lib/push/store.ts`.

## Consequences

**Easier**
- A dropped connection, a reload, or an app the OS reclaimed no longer ends a match.
- "Are they still there?" has an answer, so the UI can stop guessing.
- A first-time player sees two buttons instead of three mechanisms.
- Pairing in person needs no typing at all, on the ordinary online path.

**Harder**
- `#attach` is no longer the single reset point; `#startSession` and `#resumeSession` must be kept
  honest about which fields survive. This is the one place where a bug would be subtle.
- A persisted online match is a new thing that can be stale, and must be refused rather than
  resumed once its room has expired.
- `hello` carries state that matters (`sid`), so the handshake tests grow.

**To revisit**
- If dropped-and-resumed matches turn out to be rare in practice, the persisted record is the
  first thing to drop — the in-memory resume would still cover the common blip.
- Long-polling is the one change whose cost depends on hosting limits; if Netlify function time
  becomes a concern, fall back to the slower cadence.
- A host that leaves for good still ends the match. Fixing that needs Option D, and is out of
  scope on purpose.

## Action items

Stage 1 — connection maintenance (done; `ping`/`pong` were added to the protocol after all,
additively):
1. [x] `peer.ts`: `live`/`stale`/`dead` state machine, `onstale`/`onlive`, grace window (F1).
2. [x] Heartbeat `ping`/`pong` in `protocol.ts` and the store, ignorable by older peers.
3. [x] Hold-and-flush the pending move in `play()` (F2).
4. [x] "Reconnecting…" strip on the board; the terminal panel only once `lost` (F1, F2).
5. [x] Fix the unreachable `onMount` cleanup in `/play` (F6).
6. [x] Two-stage `#watchConnect` and a working "Try again" on `/online` (F5). The relay-only
       second attempt moved to Stage 2: retrying with `iceTransportPolicy: 'relay'` needs a
       fresh offer in the same room, which is the re-offer path in item 8.
   [x] Also folded in: clear `expiredFrom` on a successful join (F7), which belonged to
       Stage 3 but sits in the same error banner as the new "Try again".

**Two decisions changed while building Stage 1**, both from what a two-peer test showed:

- **The heartbeat reports; it does not sentence.** Giving the application heartbeat its own
  give-up clock would have ended a match whenever one phone was suspended for more than about
  twenty seconds — a backgrounded PWA, a locked screen — which is worse than the problem being
  solved. A peer that stops answering is shown as "Reconnecting…" and nothing more; ending a
  session stays with ICE, which runs its own consent checks and reports `failed`. The store also
  restarts its own silence clock when the tab becomes visible again, so our suspension is never
  read as the peer's.
- **`#held` has to be `$state`.** It drives the "your move is waiting" banner, and a plain
  private field is invisible to the UI — the banner never appeared until it was made reactive.

Stage 2 — resumable sessions (D1) (done):
7. [x] `sid` on the match and on `hello`, minted by the host in `net/resume.ts` and adopted by
       the guest from the greeting.
8. [x] `rev` on `RoomRecord`; re-offer (`POST …?code=`) and `DELETE` on `/api/signal`; cap the
       payload at `MAX_SDP_CHARS` (F8); the watch window now runs to the room's own expiry and
       a failed handshake re-offers instead of ending the match (F3, F4).
9. [x] Persist the online match under `millebornes:online:v1`; the menu offers
       "Rejoin <name> — online match still open" while the room is alive, and reloading `/play`
       during an online match puts the board back up and rebuilds underneath it.
10. [x] Tests: `net/resume.test.ts` (match ids are unique, `isResume` refuses a stranger and an
        older peer that sends no `sid`, a record whose room has expired is not offered, the
        storage round-trip), plus the re-offer, 404-re-offer, `DELETE` and 413 cases in
        `net/signal-endpoint.test.ts` and `net/signal.test.ts`.

**Three decisions changed while building Stage 2:**

- **No `#startSession`/`#resumeSession` split.** The two paths differ only in whether the
  match-level fields are reset, so `#attach(role, transport, resume)` keeps one code path and
  one place where a new field has to be classified as belonging to the connection or to the
  match. Two near-identical methods would have drifted.
- **`rev` is optional in the stored record, settled on read.** A room written by the build
  before re-offering existed has no `rev`; `getRoom` fills in `1` and returns a `LiveRoom`,
  where it is required. Everything downstream can then count on it without `?? 1` scattered
  about.
- **A move made during a rebuild is held too, not just during a blip.** `#held` now survives
  the connection it was made on and is flushed by `#backOnline()` once the new one greets, so
  tapping a card while the strip says "Reconnecting" is not a tap into nothing.

Not done in Stage 2, moved to Stage 4: the relay-only second attempt
(`iceTransportPolicy: 'relay'`) that item 6 deferred here. The re-offer path it needed now
exists, but nothing uses it yet to retry a handshake on TURN alone.

**A match paired by QR cannot be resumed**, by design: those two peers never had a room, and
the room is the only way back to each other. `#canRejoin()` is false without one, so a dropped
QR game still ends in the "Connection lost" panel and has to be paired again.

Stage 3 — pairing UX (D3) (done):
11. [x] The mode union is `menu | table | join | direct`, down from seven plus four
        `directStep` values. `host` and `inviting` are one screen; `joining` is the `join`
        screen while it is busy; `directStep` is down to `host | guest`.
12. [x] One "Open a table" screen: the four digits, a QR of `#c=<code>&n=<name>`, a share
        button, how long the table stays open, and phone-to-phone pairing as a labelled
        fallback underneath.
13. [x] One "Join" screen: the camera and a single field, routed by what comes out of it —
        four digits join a room, a `#c=` link joins a room and carries the host's name, and
        anything longer is the other phone's offer, which switches to direct pairing.
14. [x] The guest is ready by arriving; the host's one button says "Start the game" and is
        enabled as soon as the lobby is up; "Save partner?" sits below it rather than above.
15. [x] Done in Stage 1.
16. [x] `LinkDot.svelte`: one indicator (`Connected | Reconnecting… | Connection lost`) used by
        both the lobby and the board. The board keeps its own terminal panel, which is the only
        way out of a game that has ended.

**Two things changed while building Stage 3:**

- **The watch window now always runs to the room's expiry**, and `hostRoom()` lost its
  `waitForRoomLife` option. With one table screen there is no longer a case for a table that
  has quietly stopped listening while still telling the player it has minutes left (F3).
- **The phone-to-phone fallback had to sit outside the "table opened" branch.** Written inside
  it, the fallback vanished exactly when a table could not be opened — which is the no-internet
  case it exists for. Found in the browser, not by a test.

Stage 4 — cost and latency:
17. [x] Cache and prefetch the ICE configuration (F9) — `net/ice.ts`.
18. [x] The answer cadence — **as the fallback, not as a long-poll** (see below).
19. [x] Shorten `ICE_SETTLE` with no ICE servers; floor the `/api/push/waiting` calls.
20. [x] The relay-only second attempt (`iceTransportPolicy: 'relay'`) deferred from Stage 1.

What changed while building Stage 4:

- **The long-poll in item 18 was deliberately not built.** Holding a Netlify function open for
  8 seconds costs function-seconds for the whole wait and re-reads the blob throughout, which
  on this project's free tier is dearer than the reads it would save; it also turns one
  slow-to-answer request into a request that looks hung. The alternative this ADR already
  named — "leave the transport alone and only change the cadence" — was built instead:
  `answerPollDelay` in `net/signal.ts` reads at 1s for the first 20 seconds, 3s to 90 seconds,
  8s after that, and 15s while the tab is hidden, with a `visibilitychange` listener that reads
  the room immediately when the tab comes back. A join in the first twenty seconds (where
  almost all of them happen) arrives sooner than under the old flat 1.5s cadence, and a table
  left open for three minutes costs fewer reads than it used to. A test asserts that
  three-minute figure so the tiers cannot be widened without noticing.
- **Item 20 grew from "retry a dead match" into "retry a pairing".** The relay-only attempt is
  worth exactly as much to two people who have not met yet as to two in a match, so the retry
  is now driven by one pure rule, `afterFailure` in `net/resume.ts`, asked by both the close
  path and the connect watchdog: a `bye` or an expired room ends the session, a match in
  progress is rebuilt from either side, a handshake that timed out is retried from either
  side, and a pairing that closed is retried by the host alone (the guest has no room of its
  own to re-offer into, and a host that has gone comes back with a new table, not the old
  room). The relay is asked for only when no connection of this pairing has ever opened and
  the configuration actually has a TURN server (`hasRelay`) — without one, `relay` would rule
  out every candidate and fail faster than the direct attempt did.
- **Two defects in this stage's own code, both found in the browser, not by a test.** First,
  `#attach` bumped `#gen` on any connection without a match to carry, so the host's retry of
  an unstarted pairing published its fresh offer and then immediately cancelled its own poll
  loop: the new offer sat in the room and the guest's answer was never read. `#attach` now
  takes `{ carryMatch, rebuild }` — two separate questions — and a rebuild bumps nothing.
  Second, the same call cleared `netNotice`, so the host never showed what it was trying;
  a rebuild now keeps the notice its caller set.

Each stage ends with `npm test` and `npm run check` clean, and Stage 2 and 3 both need the
"older peer keeps working" check: an older build sends no `sid`, no `ping` and no `ready`.

### What Stage 1 was verified against

`npm test` (16 files, 125 tests) and `npm run check` (0 errors) pass. Beyond that, two browsers
were paired through the no-server QR path and driven through a real match while one side's main
thread was blocked, which showed: the heartbeat marking the peer stale after twelve seconds of
silence (proof that `ping`/`pong` completes a round trip, since silence alone is not acted on
until a peer has answered once); the table staying on screen; a move made meanwhile being held,
announced as waiting, and applied once the other side came back; and the connection returning to
`live` by itself. The terminal panel was checked by closing the other tab outright. Not covered
by that test: the ICE `disconnected` branch, which cannot be forced from inside a page, and the
"Try again" button, which needs a handshake that fails.

### What Stage 2 was verified against

`npm test` (17 files, 138 tests) and `npm run check` (0 errors) pass.

Beyond that, two browser tabs were paired through the four-digit room code and driven through a
real match, with the room broker replaced in the page by an in-memory stand-in (the production
one is Netlify Blobs, which `vite dev` does not provide) and `RTCPeerConnection` wrapped so the
test could close a live connection outright. That showed, in order:

1. **Rebuild after the host's connection dies.** Closing the host's `RTCPeerConnection` put the
   "Reconnecting…" strip on both boards, took the room from `rev` 1 to `rev` 2, and the guest
   answered the new offer by itself. Both ends returned to `connected` with the same match id,
   the same log and the same turn — no re-deal — and the next move travelled over the new
   connection and was accepted by the host.
2. **A move made while the connection was being rebuilt.** Closing the guest's connection and
   immediately playing a card delivered that move once the rebuild finished ("Bela drives 50
   miles" appeared on both boards), rather than dropping it.
3. **Resume after a page reload.** The guest tab was reloaded, losing everything in memory. The
   menu offered "Rejoin Anna"; one tap put the board back up with the match as it stood, showed
   "Reconnecting…" while the connection was rebuilt through the same room, and play continued.
4. **A stranger who guesses the room code.** With the real guest gone and the host re-offering,
   a third device joined room 8482 by code. Its greeting carried no match id, so the host closed
   that connection and published a fresh offer (`rev` 6 → 7); the host's board kept the match
   intact and the third device never got a game. The real guest, in a brand-new tab with nothing
   but the saved record, then rejoined and play continued.

No console errors in any tab and no server errors throughout. Not covered: a rebuild over a real
network (everything here was localhost, where the handshake completes in about two seconds), and
TURN relaying, which has no local equivalent.

### What Stage 3 was verified against

`npm test` (17 files, 138 tests) and `npm run check` (0 errors) pass. The pairing screens have no
unit tests — they are components, and this project tests the pure layers instead — so they were
driven in two browser tabs with the same in-page room broker as Stage 2:

- The menu shows two doors and nothing else: "Open a table" and "Join a table".
- A table opens with its four digits, a QR of its own join link, a share button and "Open for 10
  more minutes" — the whole screen fits a 375-point phone without scrolling.
- The join screen took all three kinds of input: four digits typed in; the host's full table link
  pasted, which joined the room and named the host on the "Joining Anna" panel; and a
  phone-to-phone offer pasted, which switched to direct pairing and produced a reply the host
  completed the handshake with.
- The lobby: the guest never taps anything and reads "Waiting for Anna to start…", the host's
  "Start the game" is live immediately, and one tap puts both on the board.
- With the room server deliberately unreachable, the table screen showed "Could not open a table.
  Are you online?" with the phone-to-phone fallback still on screen below it.

Not covered: scanning with a real camera (the test pasted what a scan would produce), and the
pushed-invitation path, which needs VAPID keys and a notification permission that the test
browser denies.

### What Stage 4 was verified against

Two tabs against `vite dev`, with `/api/signal` answered by an in-page broker backed by
`localStorage` (the dev server has no Netlify Blobs) and `RTCPeerConnection` wrapped so each
connection's configuration could be read back. `/api/ice` was left to the real endpoint.

- **One ICE fetch for the whole session.** `/online` requested `/api/ice` exactly once, on
  mount; opening a table afterwards added no request, so the tap itself cost no round trip.
- **The eager tier.** Eleven consecutive room reads, gaps of 1001–1002 ms.
- **The hidden tier and the wake.** With `document.visibilityState` forced to `hidden`, seven
  seconds produced one read (the tick already scheduled) and no more; setting it back to
  `visible` produced a read within 250 ms rather than waiting out the 15s.
- **The loop stops when it has what it waited for.** After the guest's answer was accepted, no
  further reads in the next four seconds. The room is deliberately *not* deleted — it is what a
  rejoin needs.
- **Pairing itself is unchanged.** Room code, both lobbies, correct names on both sides, the
  deal, two different hands, 93 cards left in the pile, and `LinkDot` on "Connected".
- **The relay-only retry, end to end.** The guest's connection was closed immediately after its
  answer was posted, so the host's handshake could never open. At the watchdog the host put a
  fresh offer in the *same* room (`rev` 2) over a second connection built with
  `iceTransportPolicy: 'relay'`; its offer carried six candidates, every one `typ relay`, where
  the first attempt's had been host and server-reflexive. The player's screen kept the same
  four-digit code throughout and said "Trying another route to the other device…".
- **The defect that run exposed, and the fix.** Before the `#attach` change the host made no
  further room reads at all after re-offering (its last read was 99 seconds old while the
  guest's answer sat unread in the room). After it, the host keeps reading and the answer is
  picked up.

Not covered: a NAT that genuinely refuses direct traversal (the relay retry was verified by
the route it chose and the candidates it gathered, not by a connection that *only* a relay
could have made), the hidden-tab tier under real browser throttling rather than a forced
`visibilityState`, and anything needing VAPID keys or a granted notification permission.

## Stage 5 — the case the first four stages missed

Reported from a real game, phone Chrome against Mac Chrome: the player left the browser on
the phone for the home screen, and the match ended in "Connection lost — the connection to
the other player could not be repaired", with nothing to do but go back to the menu.

The cause was a rule this ADR wrote down deliberately in Stage 1: *the heartbeat reports, it
does not sentence.* Silence only set `stale`, and ending a session was left to ICE. But the
comment at the top of `net/liveness.ts` already described the case ICE cannot report — "a
laptop that slept, or a carrier NAT that dropped its mapping, both leave a data channel still
reporting `open` whose frames arrive nowhere" — so the heartbeat was detecting exactly the
failure nothing was allowed to act on. A browser put in the background is that case, every
time. The two sides then drift apart: whichever one ICE *does* tell closes, rebuilds and
re-offers into the room, while the other sits on a channel it still believes in and never
looks at the room again.

21. [x] `liveness()` gains a third verdict, `dead` at `DEAD_AFTER_MS` (20 seconds of silence
    despite a `ping` every five, and still only for a peer that has answered one). The
    asymmetry is what justifies it: being wrong costs one rebuilt connection that the match
    survives, being right is the only way back from a phone that went away.
22. [x] ICE's verdict, the channel closing and the heartbeat's verdict all arrive at one
    place, `#linkDead`, which asks `afterFailure` whether to rebuild or stop.
23. [x] A re-offer extends the room's life (`expiresAt` in the room record, pushed to
    `now + ROOM_TTL_MS`; `createdAt` stays put because it is the recycled-code guard). A
    match can outlive the ten minutes a fresh table gets, and the saved session carries the
    extended expiry as `roomUntil`.
24. [x] The guest's room watcher got the `visibilitychange` wake the host's answer poll got in
    Stage 4 — coming back to the app is exactly when the host's new offer may already be
    waiting in the room.
25. [x] A rebuild that runs out of room now ends a started match in words
    (`They did not come back in time.`) instead of leaving the amber "Reconnecting…" strip up
    for ever, and `/play`'s lost panel shows `netError` plus a "Try again" button whenever a
    resumable session is still saved. The screenshot that started this stage was a dead end
    even in the cases where the code knew a retry was possible.

### What Stage 5 was verified against

Two tabs against `vite dev`, paired through the in-page room broker, with a game dealt. The
failure was reproduced the way the phone produces it rather than by closing anything: the
host's `RTCDataChannel.send` was replaced with a no-op, so the channel stayed `open`, ICE
stayed `connected`, and no frame ever left again.

- 14 seconds after the mute the guest showed "Reconnecting…" over a board that was still
  there, and no "Connection lost" panel.
- By 34 seconds both tabs were back to "Connected". The host had published a second offer
  into the same room (`rev` 2) and built a second data channel; the first was `closed`.
- The match came through it untouched: hand 1, 0–0, 93 cards in the pile, both hands as they
  were, and the host still to move.
- A card played on the host after the repair appeared on the guest — the rebuilt connection
  carries the game, not just the greeting.

Before this stage the same mute left both sides waiting indefinitely, because nothing in the
system was allowed to call that channel dead.

Not covered: a real Android browser being backgrounded (the mute reproduces the symptom, not
the operating system's own timing), and the room-extension path over more than one re-offer
in a live pairing — that one is covered by the endpoint test instead.
