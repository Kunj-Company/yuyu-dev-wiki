# Realtime

Yuyu has one realtime feature: when a guest is checked in, their open ticket page updates at once and "tears" without a reload. The server streams Server-Sent Events (SSE) from `GET /api/ticket/:token/events`. Check-in commits publish a message that reaches every replica through Redis pub/sub, or through an in-process `EventEmitter` when Redis is not configured. Delivery is deliberately best effort. The ticket page also re-reads its status on a timer, and publishing can never fail a check-in. Open streams are bounded per ticket, per client address and per process, so a few clients cannot use them up for everyone else. On events with per-day check-in, the ticket shows and streams today's check-in.

## Key files

| Path | Role |
| --- | --- |
| `lib/checkInMutations.ts` | `commitCheckInProjection` and `commitCheckInProjectionTx`: the single write path that sets `RSVP.checkedInAt` (and the day's `RsvpDayCheckIn` on per-day events), then publishes after commit |
| `lib/ticketCheckInEvents.ts` | `publishTicketCheckedIn`, `subscribeTicketCheckedIn`; Redis or `EventEmitter` fan-out |
| `lib/ticketCheckInState.ts` | Token shape check, minimal state lookup (today's check-in on per-day events), shared headers |
| `lib/ticketStreamRegistry.ts` | `openTicketStream`: per-ticket, per-address and per-process stream caps |
| `app/api/ticket/[token]/events/route.ts` | SSE stream |
| `app/api/ticket/[token]/status/route.ts` | JSON status fallback |
| `components/ticket/ticketCheckInWatcher.ts` | Framework-free client watcher: SSE, reconnect backoff, polling fallback |
| `components/ticket/useTicketCheckIn.ts`, `LiveTicket.tsx` | React hook and ticket UI |
| `lib/redisOptions.ts` | `REDIS_FAIL_FAST_OPTIONS`, shared with rate limiting |

## How it works

```mermaid
sequenceDiagram
  participant Desk as Check-in desk or mobile app
  participant Core as commitCheckInProjection
  participant Bus as Redis pub/sub or EventEmitter
  participant SSE as Ticket events route
  participant Page as Ticket page
  Page->>SSE: GET /api/ticket/token/events
  SSE->>Bus: subscribe to RSVP id channel
  SSE-->>Page: event state, checkedIn false
  Desk->>Core: check in
  Core->>Core: transaction sets checkedInAt and writes CheckInEvent
  Core->>Bus: publish checkedInAt and day after commit
  Bus-->>SSE: message
  SSE-->>Page: event checked-in, then close
```

### Publishing

Every path that checks a guest in (online desk scan and manual check-in, **Check in all** for a booking, fast scan, walk-in admission, offline-sync replay, venue station, the mobile app's `mobile-scan` and `mobile-manual`, and machine API and MCP check-ins with source `api`) goes through `commitCheckInProjection`, or `commitCheckInProjectionTx` when the caller already has a transaction (walk-ins create the registration and check it in together). Inside the transaction it re-reads the event's check-in mode under `FOR KEY SHARE` and refuses with "Check-in settings changed. Try again." if per-day check-in or the event's days changed since the day was resolved. It then either does an `updateMany` where `checkedInAt` is null and the status is allowed, or, on a per-day event, inserts the day's `RsvpDayCheckIn` row with `ON CONFLICT (rsvpId, day) DO NOTHING`, and inserts a `CheckInEvent`. The `Tx` variant returns an `afterCommit` callback. Only when the result is a real transition (`state: "checked-in"`) does it, **after the commit**, call:

```ts
publishTicketCheckedIn({ rsvpId: params.rsvpId, checkedInAt: result.checkedInAt, ...(result.day ? { day: result.day } : {}) });
emitWebhookEvent({ type: "checkin.created", rsvpId: params.rsvpId, checkedInAt: result.checkedInAt, ...(committedDay ? { day: committedDay } : {}) });
```

(from `commitCheckInProjectionTx`'s `afterCommit`, guard lines trimmed)

`publishTicketCheckedIn` validates the RSVP id shape and publishes `{ "checkedInAt": "<ISO>" }`, plus `"day": "YYYY-MM-DD"` for per-day events, on channel `yuyu:ticket-checkin:<rsvpId>`. It never throws. A Redis publish failure logs a warning and falls back to local dispatch. Local dispatch uses `queueMicrotask`, so listener code never runs inside the check-in request.

Undo (`commitUndoCheckInProjection`) emits a `checkin.undone` webhook (with `day` on per-day events) but publishes nothing on the ticket channel. Undoing a walk-in's check-in also removes the walk-in registration and emits `registration.status_changed` (to `CANCELLED`). If that frees a place on an event that takes online registration, the oldest waitlisted registration is promoted and a second `registration.status_changed` (to `CONFIRMED`) follows.

### Fan-out: Redis or `globalThis`

`usesRedis()` is true when `REDIS_URL` starts with `redis://` or `rediss://`.

- **With Redis:** one lazily created publisher and one subscriber connection per process. The subscriber subscribes to a channel when that channel's first local listener appears and unsubscribes when the last one leaves (reference counting through `emitter.listenerCount`). Incoming messages are parsed, validated and re-emitted on the local emitter.
- **Without Redis:** messages go straight to the local `EventEmitter`. This only reaches ticket pages connected to the same process.

The emitter lives on `globalThis` under `Symbol.for("yuyu.ticketCheckInEmitter")`, because Next.js can load the module twice in one process (Server Action and route-handler bundles). A module-scoped emitter would leave the check-in and the stream on different copies.

### The SSE route

`GET /api/ticket/:token/events`:

1. `parseTicketToken` (`/^[A-Za-z0-9_-]{8,128}$/`). A malformed token gets an empty 404.
2. `checkRateLimitById("ticketEvents", "ip:<client address>")`. When limited, it returns an empty 429 with `Retry-After`.
3. `findTicketCheckIn(token)` returns only the RSVP id, `checkedInAt` and, on per-day events, the event's days, today and the day check-ins. Unknown tokens get an empty 404.
4. If already checked in (today, on a per-day event), it sends one `state` frame and closes.
5. `openTicketStream(rsvpId, clientAddress, close)` takes a slot (see the caps below). If the client address is at its maximum, it returns an empty 429.
6. Otherwise it subscribes **before** reading state (waiting up to 2 seconds for the subscription), re-reads the state, sends `event: state`, and then either closes or waits. A message that arrives between subscribing and the first frame is held and sent right after it. On a per-day event, a message for another day is ignored.
7. While waiting: `: ping` every 25 seconds. On check-in it sends `event: checked-in` (with `day` on per-day events) and closes. The stream closes after 10 minutes, and `EventSource` reconnects.

**Stream caps** (`lib/ticketStreamRegistry.ts`, one registry per process on `globalThis`):

| Cap | Value | When reached |
| --- | --- | --- |
| Per ticket | `MAX_STREAMS_PER_TICKET = 4` | A new stream replaces that ticket's oldest one |
| Per client address | 200 (`TICKET_STREAMS_PER_ADDRESS`, 1 to the process limit) | The new stream is refused with 429, so it never replaces another attendee's stream on the same venue network |
| Per process | `MAX_OPEN_TICKET_STREAMS = 5000` | A new stream replaces the oldest stream of the address that holds the most |

A replaced stream is closed without a message. The ticket page reconnects or falls back to its status check, so no check-in is missed.

Headers: `Content-Type: text/event-stream`, `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`, `Referrer-Policy: no-referrer`.

`GET /api/ticket/:token/status` returns `{ checkedIn, checkedInAt }` with the same token check and its own `ticketStatus` rate limit. On a per-day event, `checkedIn` and `checkedInAt` describe today, and a `days` array lists each day's check-in. `next.config.ts` sends `Referrer-Policy: no-referrer` on everything under `/api/ticket/:token/`.

### The client watcher

`watchTicketCheckIn` in `components/ticket/ticketCheckInWatcher.ts` takes an injectable environment (`EventSource`, `fetch`, `document`, timers), so it is unit-testable without a browser.

| Constant | Value | Meaning |
| --- | --- | --- |
| `TICKET_SAFETY_CHECK_MS` | 15 s | Re-read `/status` while the stream is open, to recover a dropped message |
| `TICKET_RECONNECT_BASE_MS` / `TICKET_RECONNECT_MAX_MS` | 1 s / 30 s | Exponential reconnect backoff |
| `TICKET_MAX_STREAM_FAILURES` | 4 | Consecutive failures before switching to polling |
| `TICKET_POLL_INTERVAL_MS` | 4 s | Poll interval without `EventSource` |
| `TICKET_POLL_MAX_BACKOFF_MS` | 60 s | A 429 from the status route doubles the poll interval up to this, because attendees on one network share its per-address budget |

It also re-checks when the tab becomes visible again. The ticket token appears only in the request URL and is never logged or stored by the watcher.

## Invariants

- **Publish only from `commitCheckInProjection`, only after commit, only on a real transition.** Never call `publishTicketCheckedIn` from a core, action or route directly.
- **Channels are keyed by RSVP id, never by the ticket token.** The bearer token must not pass through Redis, its monitoring or logs.
- **Publishing never fails or slows a check-in.** It is fire-and-forget, never throws, and local listeners run in a microtask.
- **The public ticket routes return only check-in state** (`{ checkedIn, checkedInAt }`, plus per-day check-in times on per-day events), validate the token shape, are rate limited per client address (`ticketStatus`, `ticketEvents`), and send `no-store` and `no-referrer`.
- **Open streams are always bounded.** Take a slot with `openTicketStream` before creating a stream, and release it on every close path.
- **Multi-replica deployments need `REDIS_URL`.** Without it, a ticket only updates live when the check-in hit the same instance (the 15-second safety check still catches up). Production startup requires Redis.
- **Shared singletons go on `globalThis` with `Symbol.for(...)`**, not module scope.
- **Reverse proxies must not buffer `text/event-stream`.** Set `proxy_buffering off` for `/api/ticket/` on nginx-style proxies and allow idle reads of at least 30 seconds.

## Making changes

- **A new check-in path** (another device or source): call `commitCheckInProjection` with a new `CheckInSource`. Then add the value to the `CheckInSource` type and widen the `CheckInEvent_known_source` CHECK constraint in a migration (see [Data model](/architecture/data-model)).
- **Another realtime topic:** follow the same shape. Use a separate channel prefix, an id-keyed channel, publish after commit, the `globalThis` emitter, an SSE route with per-subject, per-address and per-process stream caps, a rate limit and a polling fallback that backs off on 429. Keep payloads to non-sensitive state.
- **Changing stream timings:** keep the ping interval under typical proxy idle timeouts, and update `docs/ARCHITECTURE.md` and [Deployment](/reference/deployment) if proxy settings change.

## Testing

| What | File |
| --- | --- |
| Pub/sub module, Redis and local modes | `tests/unit/ticket-check-in-events.test.ts` |
| Publish only after a committed transition | `tests/unit/ticket-check-in-publish.test.ts` |
| SSE and status routes | `tests/unit/ticket-check-in-routes.test.ts` |
| Client watcher and hook | `tests/unit/ticket-check-in-watcher.test.ts`, `tests/unit/use-ticket-check-in.test.ts` |
| Stream caps | `tests/unit/ticket-stream-registry.test.ts` |
| Check-in transaction on PostgreSQL | `tests/integration/check-in.db.test.ts`, `tests/integration/daily-check-in-races.db.test.ts` |

```bash
npx vitest run tests/unit/ticket-check-in-events.test.ts tests/unit/ticket-check-in-routes.test.ts tests/unit/ticket-check-in-watcher.test.ts
npm run test:e2e:production   # includes the ticket flows
```

## Further reading

- [ARCHITECTURE.md, "Realtime ticket check-in"](https://github.com/twilighty-abhi/yuyu/blob/main/docs/ARCHITECTURE.md), [SECURITY.md, "Tokens and sensitive links"](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md)
- [Tickets and check-in](/features/tickets-and-check-in), [Mutation cores](/architecture/mutation-cores), [Deployment](/reference/deployment), [Configuration](/reference/configuration)
