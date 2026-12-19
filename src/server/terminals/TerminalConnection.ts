import type {
	PendingForm,
	TerminalManagerInterface,
	TimerCancelFunction,
	TimerHandler,
	WireEvent,
} from '@orkestrel/terminal'
import type { SSEStreamInterface } from '@orkestrel/server'
import type { TerminalConnectionInterface, TerminalConnectionOptions } from '../types.js'
import { defaultTimer, HEADER_TOKEN, serializeExpire, serializePending } from '@orkestrel/terminal'
import {
	defaultOption,
	isFunction,
	isInstance,
	isNonEmptyString,
	isObject,
	preview,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { buildOptionRefusal, ToolboxError } from '@src/core'
import { TERMINAL_KEEPALIVE_LIMIT, TERMINAL_KEEPALIVE_MS } from '../constants.js'
import { isTerminalKeepalive } from '../validators.js'

/**
 * Owns one terminal SSE connection's replay, subscriptions, keepalive, and teardown.
 *
 * @remarks
 * `createTerminalRoutes` builds one per accepted GET request; construct it directly to stream one
 * terminal endpoint over a request and an open SSE stream of your own. The constructor refuses a
 * `name` the manager does not hold and a `keepalive` that is not a positive finite number.
 *
 * @example
 * ```ts
 * import { TerminalConnection } from '@orkestrel/toolbox/server'
 * import { createStream } from '@orkestrel/server'
 * import { createTerminalManager } from '@orkestrel/terminal'
 *
 * const manager = createTerminalManager()
 * manager.add('assistant')
 * const connection = new TerminalConnection(manager, {
 * 	name: 'assistant',
 * 	request: new Request('http://localhost/terminals/assistant'),
 * 	stream: createStream(),
 * 	token: () => true,
 * })
 * const response = connection.open()
 * ```
 */
export class TerminalConnection implements TerminalConnectionInterface {
	readonly #manager: TerminalManagerInterface
	readonly #name: string
	readonly #request: Request
	readonly #stream: SSEStreamInterface
	readonly #accepts: (presented: string | undefined) => boolean
	readonly #timer: TimerHandler
	readonly #keepalive: number
	readonly #presented: string | undefined
	#cancel: TimerCancelFunction | undefined
	readonly #destroyHandler: () => void
	readonly #pendingHandler: (form: PendingForm) => void
	readonly #expireHandler: (to: string, id: string) => void
	readonly #tickHandler: () => void

	/**
	 * Creates a terminal stream connection.
	 *
	 * @param manager - Terminal manager supplying pending forms and lifecycle events
	 * @param options - Endpoint name, request, stream, and token validator, plus optional timer and keepalive
	 * @throws {ToolboxError} Thrown with code `TOOL` for a missing or malformed option, a `keepalive`
	 *   that is not a positive finite number, or a `name` the manager holds no terminal for
	 */
	constructor(manager: TerminalManagerInterface, options: TerminalConnectionOptions) {
		const resolved = resolveOptions(
			options,
			{
				name: requiredOption(isNonEmptyString, { limit: 'a non-empty terminal name' }),
				request: requiredOption((value): value is Request => isInstance(value, Request), {
					limit: 'a Request whose abort signal owns the connection',
				}),
				stream: requiredOption(
					(value): value is SSEStreamInterface =>
						isObject(value) &&
						isInstance(Reflect.get(value, 'response'), Response) &&
						isFunction(Reflect.get(value, 'write')) &&
						isFunction(Reflect.get(value, 'comment')) &&
						isFunction(Reflect.get(value, 'end')),
					{ limit: 'an open SSE stream from createStream' },
				),
				token: requiredOption(
					(value): value is TerminalConnectionOptions['token'] => isFunction(value),
					{ limit: 'a function that decides whether a presented token validates' },
				),
				timer: defaultOption((value): value is TimerHandler => isFunction(value), defaultTimer, {
					limit: 'a TimerHandler function',
				}),
				keepalive: defaultOption(isTerminalKeepalive, TERMINAL_KEEPALIVE_MS, {
					limit: TERMINAL_KEEPALIVE_LIMIT,
				}),
			},
			{
				door: 'TerminalConnection',
				refuse: (fault) => buildOptionRefusal('terminal connection', fault),
			},
		)
		if (manager.terminal(resolved.name) === undefined) {
			throw new ToolboxError(
				'TOOL',
				`terminal connection names unknown terminal ${preview(resolved.name)}; add it to the manager first`,
				{ name: resolved.name },
			)
		}
		this.#manager = manager
		this.#name = resolved.name
		this.#request = resolved.request
		this.#stream = resolved.stream
		this.#accepts = resolved.token
		this.#timer = resolved.timer
		this.#keepalive = resolved.keepalive
		this.#presented = resolved.request.headers.get(HEADER_TOKEN) ?? undefined
		this.#destroyHandler = this.#destroy.bind(this)
		this.#pendingHandler = this.#pending.bind(this)
		this.#expireHandler = this.#expire.bind(this)
		this.#tickHandler = this.#tick.bind(this)
	}

	/**
	 * Opens the connection by replaying pending forms, subscribing, and arming keepalive handling.
	 *
	 * @returns The SSE response
	 */
	open(): Response {
		if (this.#stream.closed || this.#request.signal.aborted) {
			this.#destroy()
			return this.#stream.response
		}
		if (this.#cancel !== undefined) return this.#stream.response
		for (const form of this.#manager.pending(this.#name)) {
			if (this.#stream.closed || this.#request.signal.aborted) {
				this.#destroy()
				return this.#stream.response
			}
			this.#write(serializePending(form))
		}
		if (this.#stream.closed || this.#request.signal.aborted) {
			this.#destroy()
			return this.#stream.response
		}
		this.#manager.emitter.on('pending', this.#pendingHandler)
		this.#manager.emitter.on('expire', this.#expireHandler)
		this.#cancel = this.#timer(this.#tickHandler, this.#keepalive)
		this.#request.signal.addEventListener('abort', this.#destroyHandler)
		return this.#stream.response
	}

	#write(wire: WireEvent): void {
		this.#stream.write({
			event: wire.event,
			data: wire.data,
			...(wire.id === undefined ? {} : { id: wire.id }),
		})
	}

	#pending(form: PendingForm): void {
		if (form.to !== this.#name) return
		if (this.#stream.closed || this.#request.signal.aborted) {
			this.#destroy()
			return
		}
		this.#write(serializePending(form))
		if (this.#stream.closed || this.#request.signal.aborted) {
			this.#destroy()
		}
	}

	#expire(to: string, id: string): void {
		if (to !== this.#name) return
		if (this.#stream.closed || this.#request.signal.aborted) {
			this.#destroy()
			return
		}
		this.#write(serializeExpire(id))
		if (this.#stream.closed || this.#request.signal.aborted) {
			this.#destroy()
		}
	}

	#tick(): void {
		if (this.#stream.closed || this.#request.signal.aborted || !this.#accepted()) {
			this.#destroy()
			return
		}
		if (this.#stream.closed || this.#request.signal.aborted) {
			this.#destroy()
			return
		}
		this.#stream.comment('')
		if (this.#stream.closed || this.#request.signal.aborted) {
			this.#destroy()
			return
		}
		this.#cancel = this.#timer(this.#tickHandler, this.#keepalive)
	}

	#accepted(): boolean {
		try {
			return this.#accepts(this.#presented)
		} catch {
			return false
		}
	}

	#destroy(): void {
		const cancel = this.#cancel
		this.#cancel = undefined
		cancel?.()
		this.#manager.emitter.off('pending', this.#pendingHandler)
		this.#manager.emitter.off('expire', this.#expireHandler)
		this.#request.signal.removeEventListener('abort', this.#destroyHandler)
		this.#stream.end()
	}
}
