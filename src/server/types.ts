import type { SSEStreamInterface } from '@orkestrel/server'
import type { TimerHandler } from '@orkestrel/terminal'

// Server-package types — the structural route contract this barrel returns, kept local (never
// imports `@orkestrel/router`) so a consumer mounts the returned GET and POST routes against any
// router that accepts this shape; these types are the source of truth.

/** Represents the HTTP method literal a {@link TerminalRoute} declares — the same union `@orkestrel/router`'s `Method` type accepts. */
export type TerminalRouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS'

/**
 * Represents the minimal route-dispatch context a {@link TerminalRoute} handler reads — exactly the frozen,
 * URL-decoded `:name` path param slice a router hands a matched handler.
 */
export interface TerminalRouteContext {
	readonly params: Readonly<Record<string, string>>
}

/**
 * Represents one structural route record {@link import('./factories.js').createTerminalRoutes}
 * returns — a plain `{ method, path, handler }` shape carrying no dependency on
 * `@orkestrel/router`'s own `Route` type, so a consumer mounts it against any router that accepts a
 * two-arg `(request, context) => Response | Promise<Response>` handler keyed by `method` and
 * `path`.
 */
export interface TerminalRoute {
	readonly method: TerminalRouteMethod
	readonly path: string
	readonly handler: (
		request: Request,
		context: TerminalRouteContext,
	) => Response | Promise<Response>
}

/**
 * Represents the `token` gate {@link TerminalRoutesOptions} requires — a plain string compared
 * for equality against the `x-orkestrel-token` header, or a validator function the consumer fully
 * controls, enabling the expiry and rotation a fixed string cannot express (a JWT `exp` check, a
 * revocation-list lookup, anything time-varying). The explicit open is the validator `() => true`.
 */
export type TerminalToken = string | ((value: string | undefined) => boolean)

/**
 * Represents the options {@link import('./factories.js').createTerminalRoutes} takes — the shared
 * route, authorization, keepalive, timer, and body-limit configuration both routes read.
 *
 * @remarks
 * - `path` — the shared `:name`-templated path both the GET (SSE) and POST (answer) routes
 *   mount under; defaults to {@link import('./constants.js').TERMINAL_ROUTES_PATH}.
 * - `token` — a {@link TerminalToken}: a string is compared for equality against the
 *   `x-orkestrel-token` header; a function receives the header's value (`undefined` when absent)
 *   and returns whether it validates, letting the consumer roll/expire tokens out-of-band.
 *   Validated at GET connect, on every POST, and re-validated on every keepalive tick of a live
 *   SSE stream — a stream whose presented token stops validating (rotated, expired, revoked) is
 *   torn down (the abort/self-heal teardown path, no `shutdown` frame) rather than left open
 *   forever; the client reconnects and re-authenticates. Required: omitting it, or passing an empty
 *   string or a value that is neither a string nor a function, throws at construction, so routes
 *   never open by accident; `token: () => true` is the explicit open. Because
 *   re-validation only happens on the keepalive tick, the revocation window equals the keepalive
 *   interval — a token rejected/expired between ticks keeps streaming until the next one. A
 *   validator function that throws is treated as rejection (fail-closed) at every call site.
 * - `keepalive` — the SSE comment-ping interval in milliseconds, a positive finite number; defaults
 *   to {@link import('./constants.js').TERMINAL_KEEPALIVE_MS}. Any other value throws at construction.
 * - `timer` — the injected {@link TimerHandler} driving the keepalive interval (default the host
 *   `setTimeout`/`clearTimeout`), so a test drives the keepalive deterministically.
 * - `limit` — the maximum POST answer body size in bytes, streamed and enforced before JSON
 *   parsing (ignoring any `Content-Length` header, so a lying header can never bypass the cap);
 *   a body exceeding it is rejected `413` and `manager.answer` is never called. A positive safe
 *   integer; any other value throws at construction. Defaults to `@orkestrel/server`'s own
 *   `DEFAULT_BODY_LIMIT` (1 MiB).
 */
export interface TerminalRoutesOptions {
	readonly path?: string
	readonly token: TerminalToken
	readonly keepalive?: number
	readonly timer?: TimerHandler
	readonly limit?: number
}

/**
 * Represents the behavior of a terminal bridge — the shared route options, token gate, and bound
 * GET stream and POST answer handlers of one terminal manager projected onto the wire.
 */
export interface TerminalBridgeInterface {
	/** Projects the bound GET stream route followed by the POST answer route. */
	routes(): readonly TerminalRoute[]
}

/**
 * Represents the behavior of one terminal SSE connection — replay, subscriptions, keepalive, and
 * teardown over a single request.
 */
export interface TerminalConnectionInterface {
	/** Opens the connection by replaying pending forms, subscribing, and arming keepalive handling; repeat calls return the same response. */
	open(): Response
}

/**
 * Represents the options a terminal connection takes beside its terminal manager — the endpoint,
 * request, stream, and token validator needed to stream one terminal endpoint over one request.
 *
 * @remarks
 * - `name` — the terminal endpoint this connection streams.
 * - `request` — the request whose abort signal owns the connection lifetime; its
 *   `x-orkestrel-token` header is the presented token re-validated on every keepalive tick.
 * - `stream` — the open `SSEStreamInterface` (`@orkestrel/server`) the connection writes to.
 * - `token` — the presented-token validator the keepalive tick calls with the request's
 *   `x-orkestrel-token` header value (`undefined` when absent); a throw is treated as rejection.
 * - `timer` — the {@link TimerHandler} driving the keepalive interval. Defaults to the host
 *   `setTimeout`/`clearTimeout` pair (`defaultTimer`).
 * - `keepalive` — the keepalive interval in milliseconds, a positive finite number. Defaults to
 *   {@link import('./constants.js').TERMINAL_KEEPALIVE_MS}.
 */
export interface TerminalConnectionOptions {
	readonly name: string
	readonly request: Request
	readonly stream: SSEStreamInterface
	readonly token: (value: string | undefined) => boolean
	readonly timer?: TimerHandler
	readonly keepalive?: number
}
