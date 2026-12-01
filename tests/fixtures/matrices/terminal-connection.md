# Terminal Connection

How does `TerminalConnection` transition across `ready`, `open`, and `closed` lifecycle states across `open`, terminal event delivery, keepalive ticks, and request aborts?

## Reading

- Each row matches the connection lifecycle state (`from`) and the incoming `event`.
- `| ` separates multiple scalar values inside a cell.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `closed` is terminal: after entry, every event keeps the connection in `closed`.

## Axes

| column  | part      | from                                                                                                                                                                           |
| ------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| from    | condition | Connection lifecycle state before the event (`ready`, `open`, `closed`)                                                                                                        |
| event   | condition | Connection event (`openLive`, `openAborted`, `pendingOpen`, `pendingClosed`, `pendingOther`, `expireOpen`, `expireClosed`, `expireOther`, `tickValid`, `tickRevoked`, `abort`) |
| to      | outcome   | Connection lifecycle state after the event (`ready`, `open`, `closed`)                                                                                                         |
| outcome | outcome   | Observed operation result (`subscribed`, `reused`, `destroyed`, `wrotePending`, `wroteExpire`, `keepalive`, `signalAborted`, `ignored`)                                        |

## Transitions

| id                     | from   | event                                                                                                                          | to     | outcome       | why                                                                                                        | state | today |
| ---------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------ | ------ | ------------- | ---------------------------------------------------------------------------------------------------------- | ----- | ----- |
| terminal-connection-1  | ready  | openLive                                                                                                                       | open   | subscribed    | While `ready`, `openLive` replays pending forms, subscribes listeners, and arms keepalive.                 | holds |       |
| terminal-connection-2  | ready  | openAborted                                                                                                                    | closed | destroyed     | While `ready`, `openAborted` destroys the connection immediately and ends the stream.                      | holds |       |
| terminal-connection-3  | ready  | pendingOpen \| pendingClosed \| pendingOther \| expireOpen \| expireClosed \| expireOther \| tickValid \| tickRevoked          | ready  | ignored       | While `ready`, manager emissions and un-armed timer ticks are ignored before `open` subscribes listeners.  | holds |       |
| terminal-connection-4  | ready  | abort                                                                                                                          | ready  | signalAborted | While `ready`, `abort` marks the signal aborted while keeping the un-opened connection ready until opened. | holds |       |
| terminal-connection-5  | open   | openLive                                                                                                                       | open   | reused        | While `open`, `openLive` returns the active stream response without re-subscribing or re-arming keepalive. | holds |       |
| terminal-connection-6  | open   | openAborted \| pendingClosed \| expireClosed \| tickRevoked \| abort                                                           | closed | destroyed     | While `open`, closing events (`openAborted`, closed stream, `tickRevoked`, or `abort`) destroy listeners.  | holds |       |
| terminal-connection-7  | open   | pendingOpen                                                                                                                    | open   | wrotePending  | While `open`, `pendingOpen` writes the serialized pending frame and keeps the stream open.                 | holds |       |
| terminal-connection-8  | open   | pendingOther \| expireOther                                                                                                    | open   | ignored       | While `open`, events for another terminal name are ignored without ending or writing to this stream.       | holds |       |
| terminal-connection-9  | open   | expireOpen                                                                                                                     | open   | wroteExpire   | While `open`, `expireOpen` writes the serialized expire frame and keeps the stream open.                   | holds |       |
| terminal-connection-10 | open   | tickValid                                                                                                                      | open   | keepalive     | While `open`, `tickValid` writes a heartbeat comment and re-arms the keepalive timer.                      | holds |       |
| terminal-connection-11 | closed | openLive \| openAborted                                                                                                        | closed | destroyed     | While `closed`, re-calling open sees the closed stream and re-runs teardown idempotently in `closed`.      | holds |       |
| terminal-connection-12 | closed | pendingOpen \| pendingClosed \| pendingOther \| expireOpen \| expireClosed \| expireOther \| tickValid \| tickRevoked \| abort | closed | ignored       | While `closed`, all listeners and timers are detached so subsequent events stay ignored in `closed`.       | holds |       |
