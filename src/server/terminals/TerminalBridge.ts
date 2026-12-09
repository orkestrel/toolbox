import type { AuditFault, ContractInterface, Infer } from '@orkestrel/contract'
import type { TerminalManagerInterface, TimerHandler } from '@orkestrel/terminal'
import type {
	TerminalBridgeInterface,
	TerminalRoute,
	TerminalRouteContext,
	TerminalRoutesOptions,
	TerminalToken,
} from '../types.js'
import { isPositiveSafeInteger } from '@orkestrel/agent'
import { defaultTimer, HEADER_TOKEN } from '@orkestrel/terminal'
import { isFieldValue, isFormValues } from '@orkestrel/form'
import {
	createContract,
	defaultOption,
	isFunction,
	isInstance,
	isNonEmptyString,
	parseJSON,
	preview,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import {
	collectRequestBody,
	ContentTooLargeError,
	createStream,
	DEFAULT_BODY_LIMIT,
} from '@orkestrel/server'
import { describeFaults } from '@orkestrel/contract'
import { buildOptionRefusal, limitRefusal } from '@src/core'
import {
	TERMINAL_KEEPALIVE_LIMIT,
	TERMINAL_KEEPALIVE_MS,
	TERMINAL_ROUTES_PATH,
} from '../constants.js'
import { terminalAnswerShape } from '../shapers.js'
import { isTerminalKeepalive } from '../validators.js'
import { TerminalConnection } from './TerminalConnection.js'

/**
 * Bridges a terminal manager onto the wire — owns the shared route options, the token gate, and
 * the bound GET stream and POST answer handlers.
 *
 * @remarks
 * `createTerminalRoutes` wraps this class; construct it directly to hold the bridge and project its
 * routes later. The constructor refuses a missing or malformed `token`, a `keepalive` that is not a
 * positive finite number, and a `limit` that is not a positive safe integer.
 *
 * @example
 * ```ts
 * import { TerminalBridge } from '@orkestrel/toolbox/server'
 * import { createTerminalManager } from '@orkestrel/terminal'
 *
 * const manager = createTerminalManager()
 * manager.add('assistant')
 * const routes = new TerminalBridge(manager, { token: 'secret' }).routes()
 * ```
 */
export class TerminalBridge implements TerminalBridgeInterface {
	readonly #manager: TerminalManagerInterface
	readonly #path: string
	readonly #token: TerminalToken
	readonly #keepalive: number
	readonly #timer: TimerHandler
	readonly #limit: number
	readonly #answer: ContractInterface<Infer<typeof terminalAnswerShape>>
	readonly #accepts: (presented: string | undefined) => boolean
	readonly #get: TerminalRoute['handler']
	readonly #post: TerminalRoute['handler']

	/**
	 * Creates a terminal bridge.
	 *
	 * @param manager - Terminal manager bridged onto HTTP
	 * @param options - Required token, plus shared route, keepalive, timer, and body-limit options
	 * @throws {ToolboxError} Thrown with code `TOOL` for a missing or malformed `token`, a `keepalive`
	 *   that is not a positive finite number, or a `limit` that is not a positive safe integer
	 */
	constructor(manager: TerminalManagerInterface, options: TerminalRoutesOptions) {
		// An untyped caller can omit the options, which is the same refusal as omitting the token.
		const resolved = resolveOptions(
			options,
			{
				path: defaultOption(isNonEmptyString, TERMINAL_ROUTES_PATH, {
					limit: 'a non-empty :name-templated path',
				}),
				token: requiredOption(
					(value): value is TerminalToken => isNonEmptyString(value) || isFunction(value),
					{
						limit: `a non-empty string compared with the ${HEADER_TOKEN} header, or a function deciding each value; pass token: () => true to leave the routes open`,
					},
				),
				keepalive: defaultOption(isTerminalKeepalive, TERMINAL_KEEPALIVE_MS, {
					limit: TERMINAL_KEEPALIVE_LIMIT,
				}),
				timer: defaultOption((value): value is TimerHandler => isFunction(value), defaultTimer, {
					limit: 'a TimerHandler function',
				}),
				limit: defaultOption(isPositiveSafeInteger, DEFAULT_BODY_LIMIT, {
					limit: 'a positive safe integer of bytes',
				}),
			},
			{
				door: 'TerminalBridge',
				refuse: (fault) => buildOptionRefusal('terminal routes', fault),
			},
		)
		this.#manager = manager
		this.#path = resolved.path
		this.#token = resolved.token
		this.#keepalive = resolved.keepalive
		this.#timer = resolved.timer
		this.#limit = resolved.limit
		this.#answer = createContract(terminalAnswerShape)
		this.#accepts = this.#valid.bind(this)
		this.#get = this.#handleGet.bind(this)
		this.#post = this.#handlePost.bind(this)
	}

	/**
	 * Projects the bound GET and POST route records.
	 *
	 * @returns The GET stream route followed by the POST answer route
	 */
	routes(): readonly TerminalRoute[] {
		return [
			{ method: 'GET', path: this.#path, handler: this.#get },
			{ method: 'POST', path: this.#path, handler: this.#post },
		]
	}

	#valid(presented: string | undefined): boolean {
		try {
			return typeof this.#token === 'function' ? this.#token(presented) : presented === this.#token
		} catch {
			return false
		}
	}

	#authorized(request: Request): boolean {
		return this.#valid(request.headers.get(HEADER_TOKEN) ?? undefined)
	}

	#handleGet(request: Request, context: TerminalRouteContext): Response {
		if (!this.#authorized(request)) return new Response(null, { status: 401 })
		const name = context.params.name
		if (name === undefined || this.#manager.terminal(name) === undefined) {
			return new Response(null, { status: 404 })
		}
		const connection = new TerminalConnection(this.#manager, {
			name,
			request,
			stream: createStream(),
			token: this.#accepts,
			timer: this.#timer,
			keepalive: this.#keepalive,
		})
		return connection.open()
	}

	async #handlePost(request: Request, context: TerminalRouteContext): Promise<Response> {
		if (!this.#authorized(request)) return new Response(null, { status: 401 })
		const name = context.params.name
		if (name === undefined || this.#manager.terminal(name) === undefined) {
			return new Response(null, { status: 404 })
		}
		const bytes = await this.#readBody(request)
		if (bytes instanceof Response) return bytes

		const body = parseJSON(new TextDecoder().decode(bytes))
		if (body === undefined) {
			return new Response(null, { status: 400 })
		}
		if (!this.#answer.is(body)) return this.#refuse(this.#answer.audit(body))
		const { id, values } = body
		if (!isFormValues(values)) {
			return this.#refuse(
				Object.entries(values)
					.filter(([, value]) => !isFieldValue(value))
					.map(([key, value]) => ({
						reason: 'type',
						path: ['values', key],
						expected: 'union',
						received: preview(value),
					})),
			)
		}

		const result = this.#manager.answer(name, id, values)
		if (result.success) return Response.json(result)
		if (result.error.reason === 'target') return Response.json(result, { status: 404 })
		return Response.json(result, { status: 422 })
	}

	// A malformed body answers in the manager's result envelope, so a client reads one body shape.
	#refuse(faults: readonly AuditFault[]): Response {
		const message = limitRefusal(
			`an answer body is { id, values }, where values maps each field name to a string, a finite number, a boolean, or a list of strings; correct each line and send it again:\n${describeFaults(faults, this.#answer.schema)}`,
		)
		return Response.json(
			{ success: false, error: { reason: 'malformed', message, faults } },
			{ status: 422 },
		)
	}

	async #readBody(request: Request): Promise<Uint8Array | Response> {
		try {
			return await collectRequestBody(request, this.#limit)
		} catch (error) {
			if (isInstance(error, ContentTooLargeError)) return new Response(null, { status: 413 })
			throw error
		}
	}
}
