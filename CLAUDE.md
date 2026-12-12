# CLAUDE.md

Guidance for AI assistants working in this repository.

## What this is

**Mille Bornes — 1000 Miles**: an installable PWA of the classic French racing card game.
Two players race to exactly 1000 miles across a multi-hand match (first to 3000 points).

Every match is played under one of **two discard rules**, chosen before the deal by whoever
starts the game and fixed for the whole match (`GameState.takeRule`): `'none'` is **Classic
rules**, the original card game, where a discarded card is out of play, and `'any'` is
**Predator mode**, where the top card of the discard pile can be claimed. See "The discard
rule" below.

Three ways to play:

- **Solo vs CPU** — heuristic AI (`src/lib/game/ai.ts`).
- **2 players, pass & play** — one device; the board is covered on hand-off.
- **Online** — peer-to-peer WebRTC, host-authoritative. Three ways to pair: a 4-digit room
  code, a scanned/shared QR link with no server at all, or a push notification to someone
  on your saved partner list. Between saved partners nobody ever types a code — see
  "Push invitations".

## Commands

```sh
npm install                  # first run also triggers `svelte-kit sync` via `prepare`
npm run dev                  # vite dev --host (port 5173)
npm test                     # vitest run — 19 files / 186 tests, ~1s
npm run test:watch
npm run check                # svelte-kit sync && svelte-check (must be 0 errors)
npm run build                # -> build/  (Netlify adapter)
npm run preview              # serve the production build (port 4173)
node scripts/gen-icons.mjs   # regenerate PNG icons from static/icons/icon.svg (needs sharp)
```

`npm test` and `npm run check` are the gate for any change. Both currently pass clean —
keep them that way. There is no ESLint or Prettier config in the repo; match the
surrounding style by hand (tabs for indent, single quotes, semicolons, ~100 col lines).

The project has **no runtime dependencies** — `package.json` has `devDependencies` only.
`@netlify/blobs` is supplied by the Netlify runtime, and everything cryptographic is done
against Web Crypto by hand rather than pulling in `web-push`. Keep it that way unless there
is a strong reason not to; it is why the whole app can be served as static files.

## Architecture

The central design decision: **the game engine is pure and framework-free**, wrapped by a
thin reactive store. The engine never imports Svelte, which keeps rules unit-testable,
makes the AI trivial to drive, and lets the same reducer run identically on both peers.

The same split is repeated twice more: `partners/file.ts` is pure and `partners/store.svelte.ts`
is its reactive shell; the push endpoints are thin wrappers over pure helpers in `push/`.

```
src/lib/game/          pure engine — no Svelte, no browser APIs
  cards.ts             106-card deck, card types, hazard↔remedy↔safety tables, display metadata
  rng.ts               mulberry32 seedable PRNG + Fisher–Yates shuffle
  rules.ts             predicates: isRolling, isSpeedLimited, canPlayDistance, canPlayRemedy, …
  state.ts             GameState / PlayerState / Move / Phase / TakeRule types
  engine.ts            createGame · nextHand · applyMove (pure reducer) · legalMoves · activePlayer
  scoring.ts           computeScore / handResult
  ai.ts                chooseMove — ranked heuristic, no search
  text.ts              acts() / asObject() — "You drive" vs "AI drives" for the log
src/lib/net/           online play
  protocol.ts          NetMessage union sent over the DataChannel (incl. ping/pong)
  transport.ts         Transport interface (peer.ts implements it; tests fake it)
  peer.ts              WebRTC RTCPeerConnection + DataChannel; live/stale/dead
  liveness.ts          pure: the heartbeat cadence, and which ICE states are final
  codec.ts             deflate-raw + base64url encoding of SDP blobs; extractCode()
  qr.ts                dependency-free QR encoder (byte mode, ECC L/M, versions 1–40)
  invite.ts            pure: readInviteHash (`#c=1234&n=Jo`) · yieldsTo (mutual-invite tie-break)
  signal.ts            client for /api/signal (room codes); owns ROOM_TTL_MS, answerPollDelay
                       and SignalError (carries the HTTP status, so 'offline' and 'the server
                       failed' can be told apart)
  ice.ts               the ICE configuration: fetched once, cached, prefetched; hasRelay
  room-store.server.ts the rooms themselves, in Netlify Blobs
  resume.ts            pure: the match id (`sid`), the saved online session, afterFailure
  handshake.ts         the `hello` exchange that settles both display names
  session.ts           HOST_SEAT/GUEST_SEAT, hostApplyGuestMove (authoritative validation)
  redact.ts            strip hidden info before the host broadcasts state
src/lib/partners/      who you are, and who you have played with (localStorage)
  types.ts             Identity / Partner / PartnersFile; PARTNERS_KEY, PARTNERS_VERSION
  file.ts              pure load / save / edit functions over a plain object
  store.svelte.ts      `partners` — runes singleton wrapping those functions
src/lib/push/          push invitations
  client.ts            browser half: permission, subscribe, mint/revoke/spend tokens
  swkv.ts              the device id in Cache Storage, so the worker can read it too
  vapid.ts             RFC 8292 ES256 request signing
  encrypt.ts           RFC 8291 `aes128gcm` payload encryption
  send.ts              the one fetch to a push service — the seam the tests mock
  store.ts             server-side records in Netlify Blobs, plus the rate limits
  validate.ts          cleanName / readSubscription — everything crossing a trust boundary
  config.server.ts     VAPID_* env vars (and how to generate a pair)
src/lib/bytes.ts       base64url + byte helpers, shared by the SDP codec and push
src/lib/server/
  http.ts              readJson / str, shared by the API routes
  blobs.ts             getting at a Netlify Blobs store — with an in-memory stand-in on a
                       dev server, where there is no Blobs environment
src/lib/pwa.svelte.ts  self-updating service worker registration
src/lib/stores/
  game.svelte.ts       GameStore — runes class: persistence, AI loop, online orchestration
  invite.svelte.ts     `invites` — the one incoming invitation, layout → /online hand-off
  modal.svelte.ts      `modals.any` — is a dialog covering the screen right now
src/lib/components/    Card, Hand, Tableau, Board, Odometer, Modal, Scoreboard, InstallButton,
                       SignalExchange, QrCode, QrScanner, LinkDot, Lobby, PartnerList, PushToggle,
                       NicknamePrompt, UpdateNotice, RulePicker, BackButton, Fireworks
src/routes/            / (menu) · /play (board) · /rules · /online (pairing + lobby)
  api/signal/          POST/GET/PUT room broker
  api/ice/             ICE/TURN server config (Metered.ca creds or public fallback)
  api/push/key/        GET the VAPID public key
  api/push/device/     POST a subscription → device id · DELETE to unregister
  api/push/token/      POST to mint one partner's invite token · DELETE to revoke it
  api/push/invite/     POST to spend a token: notify that device about a room code
  api/push/waiting/    POST the tokens we minted → which partners have a room open for us
src/service-worker.ts  offline app-shell cache + push / notificationclick / resubscribe
```

### Layering rule

`components → store → engine`. Components read `game.state` and call `game.play(move)`;
they never call `applyMove` directly. Nothing in `src/lib/game/` may import from `$app/*`,
`svelte`, or `src/lib/net/`. `src/lib/net/` may import the engine, never the store.

Anything named `*.server.ts` (`room-store.server.ts`, `config.server.ts`) is server-only,
and so is everything under `src/lib/server/` — SvelteKit will fail the build if either is
ever reachable from the browser. `src/lib/push/store.ts` sits behind that boundary too, by
importing `$lib/server/blobs`; it is only ever imported by the `/api/push/*` endpoints.
Secrets live behind the same boundary; `config.server.ts` is the only module that reads the
VAPID private key.

### The reducer contract

`applyMove(state, move)` is pure: it clones and returns a new `GameState`, never mutates the
input. **Illegal moves are silently ignored** (returns the cloned state unchanged) rather
than throwing — callers gate on `legalMoves` / `playableCardIds` first.

The clone in `engine.ts` is deliberately shallow-per-container (`clonePlayer`/`clone`), not
`structuredClone`: card objects are immutable and only ever moved between piles, so sharing
their references is safe and much cheaper. Preserve that property — if you ever mutate a
`Card` in place you will corrupt every pile that references it.

### Key state invariants

- `battle` holds roll / stop / blocking hazards / remedies; `speed` holds only
  speedLimit / endOfLimit. Only the **top** card of each stack matters.
- A hazard is only ever stacked on top of a green light, so `isRolling` can be derived
  purely from the top of `battle`. Don't add a separate boolean flag.
- `activePlayer(s)` ≠ `s.current` during a Coup Fourré: the *defender* is the one whose
  input is expected. Always use `activePlayer` for "whose turn is it, UI-wise".
- `phase` is `'play' | 'coupFourre' | 'gameOver'`. `'gameOver'` ends a *hand*, not
  necessarily the match — `matchWinner` marks the match being decided.
- Match fields (`matchTarget`, `matchScores`, `hand`, `matchWinner`) and `takeRule` were
  added after the original save format. `migrateState()` in the store backfills them for old
  localStorage saves and for peers on older builds. If you add a state field, add a backfill
  there too.

### Playing a card from hand

**One card, two taps.** The first tap picks a card up, the second plays it —
`onselect` in `Board.svelte` is the whole of it. The card is its own Play button,
so the move a player makes nearly every turn costs no travel across the screen.

**The second tap does the one thing the card can do.** On a playable card that is the
play; on a card that cannot be played it is the discard, which is the only move left
for it. The two never overlap, so the gesture is never ambiguous — and a card the
player cannot use costs one tap to be rid of rather than a trip to a button. The
labelled Discard button stays in the action bar, because a *playable* card still needs
a way to be thrown away.

**The same two taps claim the top of the discard pile** (Predator mode). The first tap
picks it up and the action bar states the price — this turn plus next turn's draw —
and the second plays it. There is no confirm button; the second tap is the
confirmation, exactly as in the hand.

Four things hold that together, and each is easy to undo by accident:

- **The action bar says what the second tap will do** — "Tap Speed Limit again to
  attack Krisztina", or, for a card that cannot be played, the reason followed by
  "Tap Stop again to discard it." It names the card, which is how a player catches a
  mis-tap before it becomes a move, and since the discard is now reachable by the
  gesture, it is also the only warning before a card leaves the hand. The idle hint
  ("tap a card, then tap it again to play or discard it") is the other half of that.
- **The card's accessible name changes with its state** (`handLabel`, passed to
  `Hand` as `labelFor`). A static name would announce the wrong action, since the
  same control plays the card the second time around. `Card.svelte` also carries
  `touch-manipulation`, or iOS may read two taps on one card as a double-tap zoom.
- **`Hand`'s gaps are sized for the selection ring, not the cards.** A selected card
  draws `ring-4` and lifts 12px (`-translate-y-3`), and a playable neighbour draws
  `ring-2` — so `gap-x` has to clear 6px of ring and `gap-y` has to clear the lift
  as well, once the hand wraps to a second row. Clearing them is not enough to look
  clear: the two rings are near enough in colour to merge, so the felt between them
  has to stay wide enough to read as a gap. Shrink either and the cards run together.
  The lift and the ring also have to clear what is *above* the hand: the hand wrapper
  is `z-10` so nothing can ever overlay a card, which means a lifted card is drawn on
  top of the action bar's Discard button unless the wrapper's `pt-5` holds it off.
  The lift is a transform and costs no layout height, so that padding is the only
  thing keeping the two apart.
- **`Hand` always lays out `HAND_SIZE + 1` slots**, padding a short hand with empty
  `div`s the size of a card. A hand holds six cards between turns and seven right
  after the draw, and `justify-center` would re-centre the shorter one — on a phone
  the second row's cards shift by 40px every single turn, so the player looks away
  for the opponent's move and comes back to a rearranged hand. The blanks are sized
  from `SIZE` in `Card.svelte`, which is exported from a `<script module>` block for
  exactly this (the same way `Odometer.svelte` exports `CAR_MS`) — don't copy the
  width and height into `Hand.svelte`, or the two drift apart. They are
  `aria-hidden`, so the hand still reads as the cards actually held. The padding is
  unconditional, so late in a hand, once the deck is spent and hands only shrink,
  the empty slots stay and the hand keeps its full height.

There is no tap-the-card way out of a selection any more, in the hand or on the pile,
because the second tap always commits. The ✕ is therefore the only cancel in both
places — don't remove it. Safeties still play on the **first** tap: they can never be
discarded usefully and are always legal, so there is nothing to choose.

None of this is covered by tests. `vitest.config.ts` runs no component tests on
purpose, so changes here are verified in the browser.

### The back control

`BackButton.svelte` is the one way off a screen: "Quit" in the `/play` header, "Back" at
the top of `/rules` and `/online`. All three were small text — 20 to 28 px tall — sitting
directly against the iOS safe-area edge, at the very top of the screen where a thumb is
least accurate, so taps aimed at them often landed on nothing. The pill has
`min-h-11` (44 px, Apple's minimum target size) and `touch-manipulation`, the same reason
`Card.svelte` carries it. Keep the height at or above 44 px.

**A modal takes it out of reach rather than leaving it there dimmed.** `Modal.svelte` is
`fixed inset-0 z-50`, so the Coup Fourré prompt and the end-of-hand scoreboard cover the
`/play` header too: Quit stayed visible through the translucent backdrop and took no taps,
which reads as a broken button. `Modal.svelte` now reports itself to `stores/modal.svelte.ts`
and `/play` wraps Quit in `class={modals.any ? 'invisible' : ''} inert={modals.any}` —
`invisible` rather than `hidden` so the header keeps its width and the title stays centred.
The dialog carries its own way out (the scoreboard's "Home", the prompt's two answers). This
is the same rule `/play` already follows for its "Connection lost" panel, which stops drawing
while `game.isOver` because the scoreboard says it instead.

In `stores/modal.svelte.ts` the count is a plain field and only the derived flag is `$state`.
`Modal.svelte` calls `opened()` from inside an `$effect`, and an effect that both reads and
writes the same reactive value re-triggers itself until Svelte aborts it with
`effect_update_depth_exceeded`. Writing a value the effect never reads is safe — keep
`#count` non-reactive.

The board's own overlays are *not* modals and deliberately leave Quit alone: the
pass-and-play "Pass the device to…" cover and the "Connection lost" panel are
`absolute inset-0 z-40` inside the board area, below the header, so Quit stays live there.

### The pause before the scoreboard

The end-of-hand scoreboard covers the whole board, so `Board.svelte` does not open it the
moment `game.isOver` turns true. It waits `CAR_MS` (700 ms, exported by `Odometer.svelte`
and used there for the car, the bar and the counter) and then `SCORE_PAUSE_MS` (5 s), so the
last card and the car's arrival can be seen. Every ending gets the same wait, an empty deck
included. A hand that was already over when the board mounted (a reloaded page) shows its
scoreboard at once. Three things depend on that gap:

- **The timer's effect reads a `$derived` flag, not `game.isOver` itself.** The getter reads
  `this.state`, which every broadcast replaces, so a resync after a reconnection would start
  the wait over.
- **In pass and play the board keeps facing the last player to move.** A hand that ends on an
  empty deck has already passed `current` on, and following it would swap the two tableaus in
  plain view. `viewer` in `/play` uses `prevActive` while the hand is over.
- **Quit stays live during the wait**, because no modal is open yet.

When the hand ended because a car reached 1000 (`state.winner` is set), `Fireworks.svelte`
fills the pause: a canvas, `fixed inset-0 z-40` and `pointer-events-none`, so it draws over
the board and the header without taking a tap, and under the scoreboard's z-50. It is mounted
from the car's arrival until the scoreboard opens, and stops launching rockets 1.2 s before
its `duration` so the sky is empty by then. It draws nothing under `prefers-reduced-motion`
(the global CSS rule in `app.css` cannot reach a canvas), and it has no dependencies — keep it
that way rather than pulling in a confetti package.

### The discard rule

`GameState.takeRule` is `'none'` (Classic rules) or `'any'` (Predator mode), set once before the
deal and carried by `nextHand` through every hand of the match. It is a state field rather
than a setting on the side for one reason: it rides along with the host's normal broadcast,
so an online guest learns it with no new `NetMessage` variant.

**The values name the mechanic, not the mode.** "Predator mode" is the player-facing name,
and it has been renamed three times — it shipped as "robber mode", then "Scavenger", then
"Predator". That is exactly why the two are kept apart: every one of those renames touched UI
strings only, with no save migration and nothing for an online peer to relearn. Keep it that way. `'none'` must keep its spelling for a different
reason: a peer on an older build reads this field and treats any value it does not recognise
as taking being *on*, so only `'none'` reads correctly there.

**`takeableDiscard` is the whole of the enforcement.** It returns `null` outright under
`'none'`, which is what makes `legalMoves` offer no take, the host reject one from a guest,
the AI never see the option, and the board draw no affordance. Don't re-check the rule
anywhere else; ask `takeableDiscard`.

Under `'any'` exactly one condition is left, and it is not about who put the card there:
**the top of the pile, if the player to move can legally play it this instant** — because
taking it *is* playing it, straight off the pile. So the window is not tied to the last
discard. Your own discard is as claimable as the opponent's, and the card underneath comes
back into play the moment the one above it is taken; a card buried by a later discard is out
of reach until it surfaces again. For a hazard, "playable" means the opponent is attackable
with it right now, and `takeableDiscard` and `playCard` must agree on who the victim is
(both use `other(current)`), or `doTakeDiscard` would charge the forfeited draw for a play
that is then rejected.

**No ownership test is needed, and adding one back would be a mistake.** A take is a play:
the card leaves the pile and lands in front of someone, so discarding a card and claiming it
back is not a pass but a slow, expensive way to play it — a whole turn, plus next turn's
draw. Every take strictly shrinks the pile, which is also why self-play still terminates.

`lastDiscard` is **write-only** in this build. Nothing reads it; it is kept because a peer on
the build before Predator mode does read it, and would offer its player no take at all
without it. That older peer then plays by the narrower rule it knows, which only ever asks
for takes this build also allows. Drop the field once those peers are gone.

Three consequences worth knowing before touching this:

- **A taken hazard can be answered with a Coup Fourré**, which nullifies the attack and
  pushes the card back onto the pile. The forfeited draw still stands: the price is for
  taking the card, not for the attack landing.
- **The stalemate checks consult it.** `startTurn` and `advanceTurn` both ask
  `takeableDiscard` before skipping an empty-handed player with a spent deck, so the same
  position ends the hand under `'none'` and carries on under `'any'`.
- **A hazard can reach the pile without being discarded** — a nullified Coup Fourré, or one
  a safety swept off a tableau. None of these needs a special case: in every one, the only
  player who could be attacked with that hazard is the one who just revealed the safety
  covering it, so `canAttackWith` says no and it is not takeable.
- **Old saves and older-build peers get `'any'`** from `migrateState`, because taking was
  always on before the rule was a choice — that is the closest match to how they were
  played. New games default to `DEFAULT_TAKE_RULE`, which is `'none'`.

**Both marks are drawings, and they have to stay one set.** Predator's is
`static/icons/rule-predator.png`, line art supplied by hand; Classic's is
`static/icons/rule-classic.svg`, drawn to match it — outline only, 33px stroke on a 512-wide
canvas, round caps and joins, and the same vertical gradient (`#ffa18e` at the drawing's top
edge to `#fd3c82` at its bottom) measured off the PNG. Both viewBoxes are 512:390, so the two
take the same room on a line of text. Classic was an emoji (📕) first, and the mismatch was
immediate: a filled, shaded glyph next to flat line art reads as two icon sets, so an emoji
is not an option for either of them now. `Option.icon` is required and the snippet that
renders it has no second branch — keep it that way.

These are UI icons, not part of the PWA icon set, hence the `rule-` prefix;
`scripts/gen-icons.mjs` writes a fixed list of filenames and never touches them. Being under
`static/` is what gets them into the service worker's precache, so they are there offline
like the rest of the shell.

Their backgrounds stay transparent: a light chip behind a mark would carry the pink against
any background, but it reads as a box dropped into the middle of a line of text. The one
background the pink genuinely loses contrast against is the amber of a selected card, so that
state alone deepens the drawing — `[&_img]:brightness-75 [&_img]:saturate-150` on the button,
which now reaches whichever of the two is selected. Fix a future contrast problem the same
way, by changing the drawing, not by putting a background back.

Where it is chosen: `RulePicker.svelte`, on the menu (solo and pass-and-play) and in the
host's lobby. The host has already dealt by the time the lobby renders (see `#settleNames`),
so `game.setTakeRule` writes into the dealt hand and re-broadcasts rather than re-dealing;
it refuses once `started`, and from a guest. The choice is remembered in
`millebornes:rule:v1`, separately from the saved game, because it is a standing preference
of the device. A match in progress always carries its own rule in `state.takeRule` — that is
what the engine and the board read, never the preference.

**Three places say what the rule is, and they open with the same sentence**: the picker card,
the read-only line the guest and a running game get (`fixed`), and the matching paragraph on
`/rules`. Nobody should have to work out whether the mode they were shown is the mode they
are playing, so a reworded card means rewording the `/rules` paragraph in the same change.
The cards are deliberately lopsided: Classic only names itself, since what it withholds is
exactly the other card's sentence, while Predator states the opening it adds ("The top
discard is yours to take.") because it is the variation, not the default. The name carries
the action, so the sentence does not have to. It is a statement rather than an instruction
because the same words are the `fixed` line of a running match, where "Take the top
discard" would read as an order instead of as the rule in force.

## The AI and the discard pile

`chooseMove` is a ranked list of heuristics, no search. Two rules are easy to break by
accident, both about Predator mode.

**Every discard is also a gift** — but only under `'any'`, where the discard goes face up on
top of the pile and the opponent may claim it on their next turn. `discardScore` says what a card is worth
to us; `giftRisk` says what it would be worth to them *right now* (0 when they could not
legally play it), and the choice is the difference. The weights are deliberately on one
scale — denial is worth a few points, not any number of them — except the card that would
complete their trip, which is priced so high it is never handed over. A discarded hazard is
a gift too, and only while the opponent could fire it back at us this instant. Under
`'none'` `giftRisk` is flatly 0: paying for denial there is caution against a move the rules
do not allow, and it would only stop the AI discarding the card it should.

**A hazard off the pile is an attack, not free value.** The claim is split in `chooseMove`:
a distance, remedy or safety take is taken on sight, while a hazard take is weighed with the
other attacks and only used when we hold no hazard of our own — an attack from hand is
strictly cheaper, costing no draw. It jumps the queue (step 3) only to stop an opponent who
is nearly home; otherwise it waits for the opportunistic slot (step 7), after our own
remedies have had their turn.

## The store (`game.svelte.ts`)

A Svelte 5 runes class exported as a singleton `game`. It owns everything the pure engine
can't: `localStorage` persistence (key `millebornes:save:v1`), the AI auto-play timer
(750 ms per move), and the online session.

`play(move)` is the single entry point and branches on `role`:

- **offline** — apply locally, persist, schedule the AI if it's their turn.
- **host** — apply locally if it's our seat, then broadcast the redacted state.
- **guest** — send the move to the host and wait; never applies locally.

`#gen` is a generation counter bumped on every new game / attach / clear. Any async
continuation (AI timer, answer polling, connect watchdog, hello grace timer) captures `gen`
and bails if it changed. Follow that pattern for new async work — it's the only thing
preventing stale timers from a previous game clobbering the current one.

`identity` is set by the root layout from the partner store, and is what the store announces
to a peer. It is separate from `state`, because it outlives any single game.

### Connection state: `netPhase`

`connected` is a getter over `netPhase` (`offline | connecting | live | stale | rejoining |
lost`), not a boolean of its own. Two of them mean "being repaired": `stale` is the same
connection with the path gone but perhaps coming back, and `rejoining` is a second connection
being built for the same match (see "Resuming a match"). The `rebuilding` getter covers both,
and the board shows one amber "Reconnecting…" strip either way, over a table that stays on
screen and playable: a guest move made meanwhile is held in `#held` and sent by `#backOnline()`
once there is a path. Only `lost` is final.

Two rules keep this from making things worse rather than better:

- **The heartbeat reports first and sentences last.** `liveness()` gives three verdicts over
  the same silence: `ping` at 5s to provoke a frame, `stale` at 12s, which only puts
  "Reconnecting…" on the table, and `dead` at `DEAD_AFTER_MS` (20s), which drops the
  connection and builds another one. The last one is not ICE's job and cannot be left to it:
  a browser that was put in the background leaves a channel ICE still believes in and no
  frames arriving over it, which is exactly the case this heartbeat exists for. Four
  unanswered `ping`s is already pathological, and being wrong costs one reconnection that the
  match itself survives — being right is the only way back from a phone that went away.
- **A peer that has never answered a `ping` is never called stale or dead** (`pongSeen`), since
  an older build does not know the message and its silence means nothing.
- **Our own tab being hidden looks exactly like peer silence**, so `#startHeart` restarts the
  clock on `visibilitychange` rather than blaming the peer for time we spent away.
- `peer.ts` keeps its own give-up clock for an ICE path that is genuinely `disconnected`
  (`STALE_GRACE_MS`), and `isFatal` still ends a session on `failed` / `closed`. All three
  routes — ICE, the channel closing, and the heartbeat's verdict — arrive at `#linkDead`,
  which asks `afterFailure` the one question: build another connection, or stop.

`#held` is `$state`, not a plain private field — it drives a banner, so the UI has to see it.
It belongs to the match, not to the connection, so it survives a rebuild and is only dropped
when the match really ends.

At the end of a hand or a match the scoreboard is a modal (z-50) over the board, so
the "left the table" / "Connection lost" panel on `/play` (z-40) is behind it — `/play`
stops drawing that panel while `game.isOver`, and the scoreboard says it instead. Board
passes `cannotContinue` to `Scoreboard`: the reason the match cannot go on whenever the
game is online and `connected` is false. It disables "Next hand" / "New match", which
would otherwise be taps into nothing (a guest's request reaches no host, a host's new
deal reaches no guest), and leaves "Home" as the one live button.

`LinkDot.svelte` is the one indicator over all of this: it reduces `netPhase` to *connected*,
*reconnecting* or *lost*, and both the lobby and the board header use it. Don't grow a second
one — if a screen needs to say more, say it in words next to the dot.

## Online play

Host-authoritative, so a tampered client can't cheat.

**`/online` is two doors**, not three transports: **Open a table** and **Join a table** (plus
the saved partners above them). The `mode` union is `menu | table | join | direct`. Which kind
of pairing is happening is a consequence of what the two people do, not a choice they are asked
to make up front:

1. **Room code** — "Open a table" calls `hostRoom()`, which creates an `RTCPeerConnection`,
   encodes the offer SDP (`codec.ts`), POSTs it to `/api/signal`, gets a **4-digit room code**
   and polls for the answer until the room expires. The table screen shows the code, a QR of
   `/online#c=<code>&n=<name>` and a share button — the same table, three ways in. "Join a
   table" calls `joinRoom(code)`, GETs the offer, answers, PUTs it back.
2. **Direct** — no server at all: the peers show each other the compressed SDP as a QR code
   or a share link (`/online#j=<code>` / `#a=<code>`), scanning with `QrScanner` or pasting.
   This is the path that still works on a LAN with no internet, so it is offered where that
   matters: underneath the table screen ("No internet? Pair phone to phone"), including when
   opening a table failed.
3. **Push invite** — "Invite" on a saved partner opens exactly the same table and asks the
   server to notify them about the code. The invited side never sees the code: tapping the
   notification joins, and so does the "Join" button that appears when the notification was
   missed. See "Push invitations" below.

The join screen is **one field and a camera**. Whatever is typed, pasted or scanned goes
through `extractCode` (and `readInviteHash` first, for a table link that also carries the
host's name): four digits mean a room, anything longer is the other phone's offer and switches
to direct pairing. Keep it that way — a second input is a second thing to get wrong.

**The lobby costs one tap in total.** The guest is ready by having arrived (`markReady` fires
from an effect, not a button); the host's "Start the game" is live as soon as the lobby renders,
which is also when the host has dealt (see `#settleNames`). "Save partner?" and the discard-rule
picker both sit *below* the start button on purpose: the rule is already chosen (it came from the
menu, or from last time), so changing it is the exception, not a step on the way to the deal. The
guest sees the same line read-only, from `state.takeRule` in the host's broadcast — and nothing at
all until that broadcast lands, rather than a guess from their own setting.

**Once the channel opens:**

1. Both peers send `{ t: 'hello', proto: 1, peerId, name, sid? }`. The host waits up to
   `HELLO_GRACE_MS` (3s) for the guest's name before dealing, so the opening log line is
   right the first time; a peer on an older build never sends one and the wait just expires.
   `sid` is the match id — see "Resuming a match".
2. Both land in the **lobby** (`Lobby.svelte`, shown while `game.connected && !game.started`).
   The guest signals `{ t: 'ready' }`, the host answers `{ t: 'start' }` and deals.
3. Host broadcasts `{ t: 'state', state: redactFor(state, GUEST_SEAT) }` after every move.
4. Guest sends `{ t: 'move', move }`; the host runs `hostApplyGuestMove`, which rejects the
   move unless it is genuinely the guest's turn **and** structurally matches a `legalMoves`
   entry. Then it re-broadcasts.

`redactFor` zeroes `seed`, replaces the draw pile with placeholders and hides the opponent's
hand — count-preserving, so the UI still renders the right number of card backs. Never send
raw state to the guest.

Three gotchas:

- `#broadcast` calls `$state.snapshot()` before `redactFor`, because `structuredClone` cannot
  clone a Svelte reactive proxy. Any new code that clones or serialises `this.state` needs
  the same treatment.
- `NetMessage` variants added after the first release (`hello`, `ready`, `start`, `partner`,
  `ping`, `pong`) must stay ignorable: `#handleNet` has no default case and `peer.ts` drops
  frames it cannot parse, which is what lets an older peer still finish a game. Keep new
  variants additive.
- Names and labels arriving from a peer go through `cleanName` before they are stored or
  displayed. They reach both the board and a notification title.

Rooms live in Netlify Blobs with a 10-minute TTL (`ROOM_TTL_MS`, read by both the client and
the endpoint so the waiting window matches). The clock is a room's `expiresAt`, and **every
re-offer pushes it forward**: publishing a fresh offer is a host saying it is still waiting
there, and a match can easily outlive the ten minutes a new table gets. `createdAt` never
moves, because that is what tells this room from a later one that reused the same four digits.
A room carries a `rev`, the generation of the offer in it, and the endpoint takes four verbs: `POST` allocates one, `POST …?code=` puts a
fresh offer in an existing one (clearing the stale answer and raising `rev`), `PUT` posts the
answer, `DELETE` gives the room up early. Both SDP payloads are capped at `MAX_SDP_CHARS`.
TURN credentials come from `/api/ice`, which uses `METERED_API_KEY` + `METERED_APP_NAME` when
set and otherwise falls back to public STUN plus the Metered open-relay TURN servers.

### What a room read costs

Every read of a room is a function call and a blob read, so two rules keep the bill down
without making a join feel slow.

`net/ice.ts` fetches `/api/ice` **once** and keeps it for `ICE_TTL_MS` (10 minutes), shares one
request between callers asking at the same moment, and is warmed by `prefetchIceServers()` when
`/online` mounts — so tapping "Open a table" starts with no round trip. Only a successful answer
is cached: a `FALLBACK_ICE` result means the request failed and the next attempt tries again.
Offline it asks for nothing at all and returns `[]`, because LAN host candidates are the whole
of what phone-to-phone pairing needs and unreachable STUN servers only make gathering wait.

`answerPollDelay(waited, hidden)` in `net/signal.ts` is the cadence a host re-reads its room at
while waiting for someone to join: 1s for the first 20 seconds, 3s to 90 seconds, 8s after
that, and 15s whenever the tab is hidden — with a `visibilitychange` listener that reads the
room at once when the tab comes back, so the backoff never delays a player who returns. That is
both faster than the old flat 1.5s cadence where joins actually happen and cheaper over a table
left open for minutes. The ADR's long-poll (a request held open server-side) was deliberately
**not** built: holding a Netlify function for 8 seconds costs far more function-seconds than
the reads it saves.

### Running the server routes locally

`vite dev` is not the Netlify runtime, so `getStore()` throws
`MissingBlobsEnvironmentError` there and every call to `/api/signal` used to answer 500 —
the room-code path could not be tried out with `npm run dev` at all, and the client reported
it as "Could not open a table. Are you online?", which sent the player to check the one
thing that was fine.

Two changes, which are separate on purpose:

- `src/lib/server/blobs.ts` is the one way in to a Blobs store. `blobStore(name)` returns
  the real store, or stands in with a `Map` that lives as long as the dev server process.
  The gate is deliberately one-sided: it needs `NODE_ENV` to say `development` **and** the
  thrown error to be `MissingBlobsEnvironmentError`. Anything else — an unset or unexpected
  `NODE_ENV` included — rethrows exactly as before. It must never be reached on Netlify,
  where each request may land on a different instance: a pairing would appear to work and
  then lose the room between the offer and the answer. `netlify dev`, which does supply a
  Blobs environment, keeps using the real store.

  Both stores go through it — `room-store.server.ts` (`millebornes-signal`) and
  `src/lib/push/store.ts` (`millebornes-push`) — each with a `Map` of its own, keyed by
  store name, so neither can read the other's records. For the room code that is the whole
  of what was missing, and pairing by code now works under `npm run dev`. For push it only
  keeps the store from answering 500: sending a notification still needs
  `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` and a real push service, so a push invitation
  is still not locally testable.
- `signal.ts` throws `SignalError`, which carries the HTTP status: 0 when the request got
  no answer at all, otherwise what the server said. `serverFault` (5xx) is the case the UI
  must not blame on the player's connection, and `/online` now names the server and points
  at phone-to-phone pairing, which needs no server. A 404 still means "no such room" and is
  not a fault.

`src/lib/server/blobs.test.ts` covers the stand-in and, more to the point, the gate in
front of it: the full room-code handshake and a device with its tokens on a dev server, two
rooms and two store names staying apart, the refused `onlyIfNew` write, and a refusal to
stand in when `NODE_ENV` says `production` or says nothing.

### Resuming a match

A connection is not the match. The match has its own id — `sid`, minted by the host in
`net/resume.ts` and adopted by the guest from the greeting — and lives on in
`millebornes:online:v1` (`SavedSession`: the `sid`, the role and seat, the room and its `rev`,
the state as this device last had it, and the peer's name).

When a connection dies and the room the two of them met in is still alive, `#canRejoin()` is
true and the store builds a second one in that same room: the host re-offers (`rev` + 1) and
polls for an answer, the guest watches the room for an offer newer than the one it answered.
`#attach(role, transport, resume)` is the one place that decides what starts again — with
`resume` set, only the connection-level fields do; the state, the `sid` and `started` outlive
the connection. The host's first broadcast afterwards is the resync; nothing is replayed.

Entry points: the menu's "Rejoin <name>" button and a reload of `/play` both call
`game.resumeOnline()`, which is offered only while `savedOnlineSession()` returns a record
whose room has not expired.

Two things to preserve:

- **Only the peer that was in the match may re-enter it.** Four-digit codes get recycled and
  guessed, so once `started && state` the host accepts a greeting only if `isResume(mySid,
  theirSid)`; anyone else is dropped and a fresh offer goes up (`#dropStranger`). Dealing a
  new game there would throw away a match in progress on a stranger's say-so. The `sid` only
  ever travels inside the encrypted data channel — never through the room.
- **A match paired by QR has no room, so it cannot be resumed.** `#canRejoin()` is false
  without one and the "Connection lost" panel is still the end of that game.

### When a second connection is worth building

`afterFailure(trigger, ctx)` in `net/resume.ts` is the whole rule, pure and tested; the store
only reads its own fields into it (`#afterFailure`). Both failure paths ask it: an unexpected
`transport.onclose`, and the `CONNECT_TIMEOUT_MS` watchdog in `#watchConnect`.

- A `bye`, or a room that has expired or was given up, is the end — `netPhase` goes to `lost`.
- A match in progress is rebuilt from either side (that is "Resuming a match" above).
- A handshake that never opened is retried from either side on a **timeout**, because the other
  device is still in that same handshake.
- A pairing that never opened and then **closed** is retried only by the host: the guest has no
  room of its own to re-offer into, and a host that has gone comes back with a new table.

A connection that is still being repaired keeps the board on screen. When the repair really
runs out — nobody answered the re-offer before the room expired — a started match ends in
words (`#giveUp`), not in an amber strip that never goes away, and `/play`'s panel shows that
reason plus a "Try again" button whenever a resumable session is still saved.

The host's retry is also where the one route the first attempt lacked gets tried: when no
connection of this pairing has ever opened (`#everOpen`) and the configuration has a TURN
server (`hasRelay`), the fresh offer is gathered with `iceTransportPolicy: 'relay'`, so the
second offer carries relay candidates only. The room code the player is looking at never
changes — they see the same table and, in `netNotice`, what is being tried.

`#attach(role, transport, { carryMatch, rebuild })` separates the two questions. `carryMatch`
keeps the match (its `sid`, its state, `started`) across a new connection; `rebuild` says this
transport replaces one that just died, so `#attach` must not bump `#gen`, reset `#rejoinTries`
or clear `netNotice` — the caller has already done the first and said the third. Bumping `#gen`
a second time there cancels the rebuild it is attaching, which is exactly how the host used to
publish a new offer and then stop listening for the answer.

### Why pairing is QR and not Bluetooth

A browser cannot do device-to-device radio: Web Bluetooth is central-only (two browsers
never see each other) and absent from iOS Safari, there is no web API for Wi-Fi Direct or
AWDL, and Web NFC is Android-only. So offline pairing is WebRTC over the LAN with the
handshake carried by QR or the OS share sheet. This would only change if the app were
wrapped natively.

## Identity and partners

`src/lib/partners/` holds the only long-lived identity in the app, in
`millebornes:partners:v1` — deliberately separate from the saved game, which `game.clear()`
throws away whenever someone backs out.

- `peerId` — a stable public handle for this device, sent to every peer. Knowing it grants
  nothing.
- `name` — the nickname others see (`NicknamePrompt` asks for it before the first game).
- `did` — the server-side handle for this device's push subscription, if registered. This
  one is *ours only* and is never sent to a peer.
- `partners[]` — everyone we have played with, each with the token they gave us (their
  permission to invite them) and the token we gave them.

All the logic is pure in `file.ts` and tested without a browser; `store.svelte.ts` only holds
the current value and writes it back. A revocation that fails is queued and retried by
`flushRevocations()` on the next load, so a partner removed while offline still gets cut off.

## Push invitations

The point: a partner can wake your phone with "come and play", without either of you having
an account. It is a **capability** model, not an identity one.

1. You turn on notifications (`PushToggle`). The browser gives a `PushSubscription`;
   `/api/push/device` stores it and returns a `did`.
2. For each partner you play with, `/api/push/token` mints a random token and you hand it to
   them over the data channel (`{ t: 'partner', token }`). That token is their permission to
   ring your phone, and nothing else.
3. When they later want to play, they create a room and POST the token plus the 4-digit code
   to `/api/push/invite`. The server checks the room actually exists (via
   `room-store.server.ts`), then sends an encrypted push; the worker shows a notification,
   and a tap carries the code straight into the game.
4. The invite is also **recorded against the token** (`pending: { code, at, roomAt }`), so the
   invited device can find the room without the notification: `/api/push/waiting` takes the
   tokens *we* minted and answers which of them have a room open for us right now. `/online`
   asks on open and on refocus, and `PartnerList` turns that partner's button into "Join".
   The token is the mailbox name — we minted it and handed it over, so the two of us are the
   only ones who know it, and the answer is only the room code the invitation was already
   carrying. Nothing is sent and nothing changes.

**No code between partners.** Three paths lead to the same place, and none of them asks for
four digits:

- The notification is tapped → `#c=<code>&n=<name>` → `readInviteHash` → the invite store.
- The app is already open when the push arrives → the worker posts `MB_INVITE` to every
  window (`tap: false`, so the root layout asks before taking over) → the invite store.
- The notification never arrived → `/api/push/waiting` finds the room.

`stores/invite.svelte.ts` exists because `+layout.svelte` hears about invitations wherever we
are, while only `/online` knows how to join one — and `/online` may already be the page we
are on, where `onMount` would never run again. Don't go back to carrying the invitation in a
navigation hash.

**Inviting each other at the same moment** leaves two rooms with nobody in either.
`invitePartner` looks for an open room before creating one, which settles all but true
simultaneity; for that, `yieldsTo(myPeerId, theirPeerId)` picks the side that gives its own
room up — the same side on both phones, with no extra message. The side that keeps hosting
only says so (`mutualWith`) and never joins, so the two can't swap places. A host waiting on
an invitation re-checks every `MUTUAL_CHECK_MS` (15s), which is what rescues the case where
their invitation to us was never delivered at all.

Things to preserve when touching this:

- **Being saved by someone is not the same as saving them.** An incoming
  `{ t: 'partner', token }` is written onto a partner record that already exists and never
  creates one (`keepPeerToken` in `Lobby.svelte`); otherwise the lobby's "Save partner?"
  card disappears before its button is pressed, we never issue a token of our own, and the
  other side can never invite us. Until we save them the token waits in `game.peerToken`.
  The repair for a pairing left half-finished: a saved partner holding no `ourToken` is
  issued one the next time we meet them, with no second tap — saving them was already the
  permission.
- **Tokens are stored hashed** (`hashKey`), so a dump of the store yields no working
  capability. The device record and the token record are separate blobs on purpose.
- **A recycled room code must not point at a stranger.** Codes are four digits and get
  reused, so a pending invite stores the room's `createdAt` and the lookup only answers while
  the live room is that same room, and still unanswered. `freshPending` also expires an
  invitation after `PENDING_TTL_MS` (the room's own lifetime).
- **Every limit is in `store.ts`**, not scattered through the endpoints:
  `MAX_TOKENS_PER_DEVICE` (20), `INVITE_COOLDOWN_MS` (30s), `MAX_INVITES_PER_TOKEN_PER_DAY`
  (20), `MAX_PUSHES_PER_DEVICE_PER_DAY` (40, so one device can't be buried by several
  partners at once), `DEVICE_IDLE_DAYS` (180).
- **A `gone` result prunes**: when a push service reports a dead subscription, `deleteDevice`
  cascades — the endpoint index, every token that device ever issued, and the device record
  itself. Partners then get a 410 and can re-pair. Don't turn this into a retry.
- **Everything client-side is best-effort.** `client.ts` returns a value the caller can
  shrug off instead of throwing — push is a convenience on top of the room-code flow, and
  the app must stay fully usable with it switched off or denied.
- **iOS only allows push for an app added to the Home Screen.** In a Safari tab the prompt
  never appears, so `isStandalone()` / `isIos()` exist to let the UI say so rather than
  offering a button that silently does nothing.
- Changing `VAPID_PUBLIC_KEY` invalidates every existing subscription, because browsers bind
  it at subscribe time. `client.ts` compares the served key and re-subscribes on a mismatch;
  `/api/push/key` serves it at runtime so rotating doesn't need a rebuild.

## Rendering & routing

`src/routes/+layout.ts` sets `ssr = false` and `prerender = true`: every page is a
prerendered shell hydrated on the client, so the game runs fully offline. The API routes
opt back out with `export const prerender = false` and deploy as Netlify Functions.

Consequences to respect:

- No server-side data loading. Don't add `+page.server.ts` for game routes.
- Anything touching `localStorage`, `navigator`, or `location` must be inside `onMount`,
  an `$effect`, or guarded by `browser` from `$app/environment`.
- Internal links use `{base}` from `$app/paths`.

Runes mode is forced project-wide in `vite.config.ts` (except `node_modules`). Use
`$state`/`$derived`/`$props`/`$effect` — no `export let`, no legacy stores.

`+layout.svelte` is where the app-wide wiring lives: it loads the partner store, seeds
`game.identity`, starts the PWA updater, and listens for `MB_INVITE` messages from the
service worker — accepting an invite straight away when idle, but asking first if a game is
in progress, since joining would abandon the table.

## Testing

`vitest.config.ts` deliberately does **not** load the SvelteKit Vite plugin: all tests are
pure TypeScript in the `node` environment, with only the `$lib` alias mapped. There are no
component tests and no jsdom.

- `src/lib/game/engine.test.ts` — rules invariants, built from tiny hand-crafted states
  (`D`/`RM`/`HZ`/`SF` builders at the top of the file). Reuse those helpers.
- `src/lib/game/ai.test.ts` — self-play across 40 seeds under *both* discard rules (hands
  terminate, trips complete), plus hand-built states asserting the AI won't gift a useful
  card away in Predator mode, that it stops paying for denial under classic rules, and that it
  claims a thrown-away hazard only when it holds no attack of its own.
- `src/lib/game/text.test.ts` — the "You drive" / "AI drives" conjugation.
- `src/lib/net/*.test.ts` — codec round-trips, QR encoding, redaction (including that
  `takeRule` reaches the guest), host validation of guest moves (including a take refused
  under classic rules), the hello/name handshake, the heartbeat cadence and which connection states are
  final, the match id and the saved-session rules (`resume.test.ts`), the invitation hash and
  mutual-invite tie-break, and the signal endpoint — allocate, re-offer, answer, delete, size
  cap — against an in-memory `@netlify/blobs` mock.
- `src/lib/partners/file.test.ts` — the pure partner-file functions against a fake storage.
- `src/lib/push/*.test.ts` — VAPID signing and payload encryption against known vectors, and
  the five endpoints with `@netlify/blobs`, `config.server` and `send` all mocked. That last
  mock is why `send.ts` is a separate module: it is the only thing that touches the network.
- `src/lib/server/blobs.test.ts` — the dev stand-in for Netlify Blobs and the gate in front
  of it, driven through both stores. See "Running the server routes locally".

New logic belongs in one of the pure layers where it can be tested this way. If you find
yourself wanting to test a component, that's usually a sign the logic should move down.

## PWA and updates

`src/service-worker.ts` precaches `build`/`files`/`prerendered` under a versioned cache,
serves immutable build assets cache-first, falls back to the cached shell for offline
navigations, and additionally handles `push`, `notificationclick` (focus an open tab or open
the app at the invite) and `pushsubscriptionchange` (re-register the replacement subscription
using the device id parked in Cache Storage by `swkv.ts` — a worker has no `localStorage`).

An updated worker deliberately **waits** rather than calling `skipWaiting()` on install:
swapping under a live page would pull the assets it is still using out from under it. Only
the first install takes over immediately. `src/lib/pwa.svelte.ts` drives the rest — it polls
for a new build on start-up, on refocus and every 15 minutes (an installed app may not do a
full page load for days), then sends `SKIP_WAITING` and reloads, showing `UpdateNotice`
while it happens. `pwa.deferSwap` holds the swap off during an online game, because reloading
would drop the peer connection.

`static/manifest.webmanifest` plus `static/icons/*` (regenerated from `icon.svg` by
`scripts/gen-icons.mjs`, with `icon-badge-96.png` for the notification badge) cover install.
Adding a static asset that must work offline means making sure it lands in `build`/`files`.

## Styling

TailwindCSS v4, configured entirely in `src/app.css` via `@theme` — there is no
`tailwind.config.js`. Custom tokens: the `road-*` scale, `mb-red` / `mb-green` / `mb-blue`,
`felt` / `felt-light`, `cream`, `asphalt`, and the `font-display` / `font-body` families.
Use those tokens rather than raw hex. The visual language is a green felt table with
authentic Mille Bornes card faces; buttons use a chunky `shadow-[0_5px_0_…]` + `active:translate-y-1`
press effect. `prefers-reduced-motion` is honoured globally in `app.css`.

The PWA chrome colours (`theme-color`, the manifest background) are matched to the felt so
the status bar and the area behind the iOS home indicator don't show a pale seam.

## Deployment

Netlify. `netlify.toml` runs `npm run build` and publishes `build/`;
`@sveltejs/adapter-netlify` emits the prerendered pages plus a `sveltekit-render` function
for `/api/*`. No manual redirects are needed.

`netlify.toml` also pins two cache rules, with **lowercase header names** so they merge with
the adapter's generated `_headers` instead of colliding with it: `/service-worker.js` must
revalidate (or an installed app sits on an old build forever), and `/api/*` is `no-store`.

That second rule does not reach the API responses on its own: a `[[headers]]` entry applies to
what the CDN serves and does not override a header the `sveltekit-render` function has already
set, so `/api/*` was arriving as `no-cache` in production. `src/hooks.server.ts` sets
`cache-control: no-store` on every `/api/*` response, which is the directive an installed app
needs — the host polls one unchanging `GET /api/signal?code=…` URL for minutes, and a stored
copy of the room before anyone answered would stall pairing with no reload to clear it; SDP
blobs also carry both players' IP addresses and `/api/ice` carries TURN credentials, neither of
which should be written to the browser's HTTP cache. Add an endpoint under `/api/` and it is
covered without doing anything. The service worker's own refusal to cache `/api/` is separate
and still required, because the Cache Storage API ignores `cache-control`.

Environment variables (all optional — the app degrades rather than breaking):

| Variable | Effect when unset |
| --- | --- |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | `/api/push/key` returns 503, push UI stays off |
| `METERED_API_KEY` / `METERED_APP_NAME` | falls back to public STUN + open-relay TURN |

`config.server.ts` carries a one-liner for generating a VAPID pair with no install, and
trims the values — a key pasted into the Netlify UI easily picks up a stray newline.

Note: the README's Stack section still says `@sveltejs/adapter-static` — the project moved to
`@sveltejs/adapter-netlify` when the signaling endpoint was added. Trust `vite.config.ts`.
