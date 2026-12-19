import type { TerminalRoute } from '@src/server'
import type { Matrix, MatrixCase, StateScenario, StateTransition, TLACase } from '@orkestrel/test'
import type { TerminalManagerInterface } from '@orkestrel/terminal'
import type { SSEMessage, SSEStreamInterface } from '@orkestrel/server'
import type { DistributionStage } from './setupDistribution.js'
import type { TestTimerInterface } from './setup.js'
import { createForm } from '@orkestrel/form'
import { createStream } from '@orkestrel/server'
import { createTerminalManager, HEADER_TOKEN } from '@orkestrel/terminal'
import { filterMatrixDistinct, resolveMatrix, resolveRoot, waitForDelay } from '@orkestrel/test'
import { readMatrix } from '@orkestrel/test/server'
import { TerminalConnection } from '@src/server'
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTestTimer } from './setup.js'
import {
	readDistributionOutput,
	runDistributionNode,
	writeDistributionFile,
} from './setupDistribution.js'

/** Resolves the repository root from this setup module. */
export const WORKSPACE_ROOT = fileURLToPath(resolveRoot(import.meta))

/** Locates the directory holding tracked Markdown decision and transition matrices. */
export const MATRICES_DIRECTORY = join(WORKSPACE_ROOT, 'tests', 'fixtures', 'matrices')

/** Locates the directory holding tracked TLA-ts concurrency specifications. */
export const TLA_DIRECTORY = join(WORKSPACE_ROOT, 'tests', 'fixtures', 'tla')

/** Lists every tracked TLA-ts model check, its source citations, and its pure-deletion controls. */
export const TLA_CASES: readonly TLACase[] = Object.freeze([
	Object.freeze({
		name: 'agentFunctionBinding',
		subjects: Object.freeze(['src/core/factories.ts']),
		deadlock: false,
		states: 64,
		invariants: Object.freeze([
			'activeRunKeepsBoundTool',
			'preAbortedNeverMutatesTool',
			'noRunnerPreservesUserTool',
			'syncThrowRestoresTool',
		]),
		controls: Object.freeze([
			Object.freeze({
				target: 'activeRunKeepsBoundTool',
				from: "\tif (state.agentStatus === 'running') return\n",
				to: '',
			}),
			Object.freeze({
				target: 'preAbortedNeverMutatesTool',
				from: "\tstate.hasRunner = true\n\tif (state.signalAborted) {\n\t\tstate.agentStatus = 'running'\n\t\treturn\n\t}\n",
				to: '\tstate.hasRunner = true\n',
			}),
			Object.freeze({
				target: 'noRunnerPreservesUserTool',
				from: "\tif (state.tool === 'user') {\n\t\tstate.agentStatus = 'running'\n\t\treturn\n\t}\n",
				to: '',
			}),
			Object.freeze({
				target: 'syncThrowRestoresTool',
				from: '\tstate.tool = state.savedTool\n',
				to: '',
			}),
		]),
	}),
	Object.freeze({
		name: 'databaseResolverLifecycle',
		subjects: Object.freeze(['src/core/databases/DatabaseResolver.ts', 'src/core/factories.ts']),
		deadlock: false,
		states: 48,
		invariants: Object.freeze([
			'evictedBeforeAwait',
			'destroyedDatabaseNeverResurrects',
			'noHandleLeakAfterDestroy',
		]),
		controls: Object.freeze([
			Object.freeze({
				target: 'evictedBeforeAwait',
				from: "\tstate.destroyHeld = state.cached !== 'none'\n\tstate.cached = 'none'\n",
				to: "\tstate.destroyHeld = state.cached !== 'none'\n",
			}),
			Object.freeze({
				target: 'destroyedDatabaseNeverResurrects',
				from: "\tif (state.resolveGen !== state.generation) {\n\t\tstate.resolveState = state.cached !== 'none' ? 'done' : 'rejected'\n\t\treturn\n\t}\n",
				to: '',
			}),
			Object.freeze({
				target: 'noHandleLeakAfterDestroy',
				from: "\tif (state.cached === 'h2') {\n\t\tstate.openHandles -= 1\n\t\tstate.cached = 'none'\n\t}\n",
				to: '',
			}),
		]),
	}),
	Object.freeze({
		name: 'terminalConnectionTeardown',
		subjects: Object.freeze(['src/server/terminals/TerminalConnection.ts']),
		deadlock: false,
		states: 56,
		invariants: Object.freeze([
			'noCommentWhenDead',
			'noOpenTimerWhenDead',
			'closedReleasesAllResources',
		]),
		controls: Object.freeze([
			Object.freeze({
				target: 'noCommentWhenDead',
				from: "\tif (state.streamClosed || state.signalAborted) {\n\t\tstate.listeners = false\n\t\tstate.timerArmed = false\n\t\tstate.streamClosed = true\n\t\tstate.phase = 'closed'\n\t\treturn\n\t}\n\tstate.comments += 1",
				to: '\tstate.comments += 1',
			}),
			Object.freeze({
				target: 'noOpenTimerWhenDead',
				from: "\tif (state.signalAborted || state.streamClosed) {\n\t\tstate.listeners = false\n\t\tstate.timerArmed = false\n\t\tstate.streamClosed = true\n\t\tstate.phase = 'closed'\n\t\treturn\n\t}\n\tstate.listeners = true",
				to: '\tstate.listeners = true',
			}),
			Object.freeze({
				target: 'closedReleasesAllResources',
				from: "\tstate.listeners = false\n\tstate.timerArmed = false\n\tstate.streamClosed = true\n\tstate.tickPhase = 'idle'\n\tstate.phase = 'closed'\n}",
				to: "\tstate.timerArmed = false\n\tstate.streamClosed = true\n\tstate.tickPhase = 'idle'\n\tstate.phase = 'closed'\n}",
			}),
		]),
	}),
])

const IDLE_READ: Readonly<{ done: true; value: undefined }> = Object.freeze({
	done: true,
	value: undefined,
})

/**
 * Reads every chunk buffered on an SSE response body.
 *
 * @param response - Streaming response to drain until it closes or becomes idle
 * @returns The available decoded text
 */
export async function readAvailable(response: Response): Promise<string> {
	const reader = response.body?.getReader()
	if (reader === undefined) return ''
	const decoder = new TextDecoder()
	const chunks: string[] = []
	const timeout = waitForDelay(20).then(() => IDLE_READ)
	while (true) {
		const result = await Promise.race([reader.read(), timeout])
		if (result.done) break
		chunks.push(decoder.decode(result.value, { stream: true }))
	}
	reader.releaseLock()
	return chunks.join('')
}

/** Wraps a real SSE stream with write/comment observation and deterministic re-entrant callbacks. */
export class RecordingSSEStream implements SSEStreamInterface {
	readonly #backing = createStream()
	readonly #onWrite: ((message: SSEMessage, stream: SSEStreamInterface) => void) | undefined
	readonly #onComment: ((text: string, stream: SSEStreamInterface) => void) | undefined
	readonly writes: string[] = []
	readonly comments: string[] = []

	constructor(options?: {
		readonly onWrite?: (message: SSEMessage, stream: SSEStreamInterface) => void
		readonly onComment?: (text: string, stream: SSEStreamInterface) => void
	}) {
		this.#onWrite = options?.onWrite
		this.#onComment = options?.onComment
	}

	get response(): Response {
		return this.#backing.response
	}

	get closed(): boolean {
		return this.#backing.closed
	}

	write(message: SSEMessage): boolean {
		this.writes.push(message.event ?? '')
		const capacity = this.#backing.write(message)
		this.#onWrite?.(message, this.#backing)
		return capacity
	}

	comment(text: string): void {
		this.comments.push(text)
		this.#backing.comment(text)
		this.#onComment?.(text, this.#backing)
	}

	drain(): Promise<void> {
		return this.#backing.drain()
	}

	end(): void {
		this.#backing.end()
	}
}

export function findTerminalRoute(
	routes: readonly TerminalRoute[],
	method: TerminalRoute['method'],
): TerminalRoute {
	const route = routes.find((r) => r.method === method)
	if (route === undefined) throw new Error(`no ${method} route`)
	return route
}

export function createTerminalTextForm(label: string) {
	return createForm({ fields: [{ control: 'text', name: 'value', label }] })
}

/** Streams a bounded filler body with state owned by its source. */
export class FillerSource implements UnderlyingDefaultSource<Uint8Array> {
	readonly #total: number
	readonly #chunk: number
	#sent = 0
	constructor(total: number, chunk: number) {
		this.#total = total
		this.#chunk = chunk
	}
	pull(controller: ReadableStreamDefaultController<Uint8Array>): void {
		if (this.#sent >= this.#total) {
			controller.close()
			return
		}
		const size = Math.min(this.#chunk, this.#total - this.#sent)
		controller.enqueue(new Uint8Array(size).fill(97))
		this.#sent += size
	}
}
/** Creates the stream used to prove POST byte limits. */
export function createFillerStream(total: number, chunk = 64): ReadableStream<Uint8Array> {
	return new ReadableStream(new FillerSource(total, chunk))
}

/**
 * Verifies that `ToolboxError` and `isToolboxError` recognize branded errors across ESM, CJS,
 * and a duplicated installed package copy while rejecting lookalikes, proxies, and bare objects.
 */
export function checkBrandedErrorsAcrossCopies(
	stage: Pick<DistributionStage, 'installed' | 'consumer'>,
): { readonly status: number | null; readonly output: string } {
	const destination = join(stage.consumer, 'node_modules', '@orkestrel', 'toolbox-copy')
	cpSync(stage.installed, destination, { recursive: true })
	const driver = join(stage.consumer, 'errors.mjs')
	writeDistributionFile(
		driver,
		`import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const require = createRequire(import.meta.url)
const originals = await import('@orkestrel/toolbox')
const copied = await import(pathToFileURL(process.argv[2]).href)
const copyRequire = require(process.argv[3])
const entries = [originals, require('@orkestrel/toolbox'), copied, copyRequire]
assert.equal(new Set(entries.map((entry) => entry.ToolboxError)).size, entries.length)
for (const source of entries) {
	const error = new source.ToolboxError('TOOL', 'failure', { detail: 1 })
	class Derived extends source.ToolboxError {}
	const subclass = new Derived('DEPTH', 'depth')
	subclass.name = 'Derived'
	const key = Symbol.for('@orkestrel/toolbox.ToolboxError')
	assert.deepEqual(Object.getOwnPropertyDescriptor(error, key), {
		value: error,
		enumerable: false,
		writable: false,
		configurable: false,
	})
	for (const target of entries) {
		assert.equal(target.isToolboxError(error), true)
		assert.equal(target.isToolboxError(subclass), true)
		const lookalike = Object.assign(new Error('failure'), { code: 'TOOL' })
		assert.equal(target.isToolboxError(lookalike), false)
		assert.equal(target.isToolboxError(new Proxy(error, {})), false)
		const branded = {}
		Object.defineProperty(branded, key, { value: branded })
		assert.equal(target.isToolboxError(branded), false)
		for (const code of ['TOOL', 'DEPTH', 'DEADLOCK', 'EXPIRE', 'ANSWER', 'DATABASE', 'RELATION']) {
			assert.equal(target.isToolboxError(new source.ToolboxError(code, 'failure')), true)
		}
		class Context {}
		for (const context of [new Context(), () => undefined, [], {}]) {
			assert.equal(target.isToolboxError(new source.ToolboxError('TOOL', 'failure', context)), true)
		}
		for (const context of [null, 7, false, 'invalid']) {
			assert.equal(target.isToolboxError(new source.ToolboxError('TOOL', 'failure', context)), false)
		}
		assert.equal(target.isToolboxError(new source.ToolboxError('INVALID', 'failure')), false)
	}
}
`,
	)
	const result = runDistributionNode(
		[
			driver,
			join(destination, 'dist', 'src', 'core', 'index.js'),
			join(destination, 'dist', 'src', 'core', 'index.cjs'),
		],
		stage.consumer,
	)
	return { status: result.status, output: readDistributionOutput(result) }
}

/** Names a modeled `TerminalConnection` lifecycle state. */
export type TerminalConnectionState = 'ready' | 'open' | 'closed'

/** Names a modeled `TerminalConnection` lifecycle event. */
export type TerminalConnectionEvent =
	| 'openLive'
	| 'openAborted'
	| 'pendingOpen'
	| 'pendingClosed'
	| 'pendingOther'
	| 'expireOpen'
	| 'expireClosed'
	| 'expireOther'
	| 'tickValid'
	| 'tickRevoked'
	| 'abort'

/** Enumerates all modeled `TerminalConnection` lifecycle states. */
export const TERMINAL_CONNECTION_STATES: readonly TerminalConnectionState[] = Object.freeze([
	'ready',
	'open',
	'closed',
])

/** Enumerates all modeled `TerminalConnection` lifecycle events. */
export const TERMINAL_CONNECTION_EVENTS: readonly TerminalConnectionEvent[] = Object.freeze([
	'openLive',
	'openAborted',
	'pendingOpen',
	'pendingClosed',
	'pendingOther',
	'expireOpen',
	'expireClosed',
	'expireOther',
	'tickValid',
	'tickRevoked',
	'abort',
])

/** Maps prose concepts in `terminal-connection.md` to condition columns that ground them. */
export const TERMINAL_CONNECTION_SPOKEN_RULES: ReadonlyArray<
	readonly [pattern: RegExp, fields: readonly string[]]
> = Object.freeze([
	[/\bwhile ready\b|\bwhile open\b|\bwhile closed\b/iu, ['from']],
	[/\bopenLive\b|\bopenAborted\b|\bpendingOpen\b|\bexpireOpen\b|\btickValid\b/u, ['event']],
])

/** Reads and parses one tracked Markdown matrix under {@link MATRICES_DIRECTORY}. */
export function readToolboxMatrix(name: string): Matrix {
	return readMatrix(MATRICES_DIRECTORY, name)
}

function narrowConnectionState(value: string): TerminalConnectionState {
	if (value === 'ready' || value === 'open' || value === 'closed') return value
	throw new Error(`Invalid connection state: ${value}`)
}

function narrowConnectionEvent(value: string): TerminalConnectionEvent {
	if (
		value === 'openLive' ||
		value === 'openAborted' ||
		value === 'pendingOpen' ||
		value === 'pendingClosed' ||
		value === 'pendingOther' ||
		value === 'expireOpen' ||
		value === 'expireClosed' ||
		value === 'expireOther' ||
		value === 'tickValid' ||
		value === 'tickRevoked' ||
		value === 'abort'
	) {
		return value
	}
	throw new Error(`Invalid connection event: ${value}`)
}

/** Drives a live `TerminalConnection` against real stream, timer, and manager emissions for matrix scenarios. */
export class TerminalConnectionScenarioContext {
	readonly #manager: TerminalManagerInterface
	readonly #askTimer: TestTimerInterface
	readonly #connTimer: TestTimerInterface
	readonly #stream: SSEStreamInterface
	readonly #controller: AbortController
	readonly #request: Request
	readonly #connection: TerminalConnection
	readonly #basePending: number
	readonly #baseExpire: number
	#accepted = true
	#outcome = ''

	constructor() {
		this.#manager = createTerminalManager()
		this.#askTimer = createTestTimer()
		this.#connTimer = createTestTimer()
		this.#manager.add('assistant', { timeout: 5, timer: this.#askTimer.timer })
		this.#manager.add('other', { timeout: 5, timer: this.#askTimer.timer })
		this.#manager.ask('human', 'assistant', createTerminalTextForm('pre-open')).catch(() => {})
		this.#manager.ask('human', 'other', createTerminalTextForm('pre-other')).catch(() => {})
		this.#basePending = this.#manager.emitter.count('pending')
		this.#baseExpire = this.#manager.emitter.count('expire')
		this.#stream = createStream()
		this.#controller = new AbortController()
		this.#request = new Request('https://example.com/terminals/assistant/events', {
			headers: { [HEADER_TOKEN]: 'secret' },
			signal: this.#controller.signal,
		})
		this.#connection = new TerminalConnection(this.#manager, {
			name: 'assistant',
			request: this.#request,
			stream: this.#stream,
			token: () => this.#accepted,
			timer: this.#connTimer.timer,
			keepalive: 1000,
		})
	}

	/** Exposes the observed operation outcome after `act`. */
	get outcome(): string {
		return this.#outcome
	}

	/** Puts the connection into the specified lifecycle state. */
	async arrange(state: TerminalConnectionState): Promise<void> {
		if (state === 'ready') return
		this.#connection.open()
		await readAvailable(this.#stream.response)
		if (state === 'closed') {
			this.#controller.abort()
		}
	}

	/** Applies one lifecycle event against the live `TerminalConnection` and records its outcome. */
	async act(event: TerminalConnectionEvent): Promise<void> {
		const beforeArmed = this.#connTimer.armed
		const wasSubscribed = this.#manager.emitter.count('pending') > this.#basePending
		switch (event) {
			case 'openLive': {
				this.#connection.open()
				if (this.#stream.closed) {
					this.#outcome = 'destroyed'
					return
				}
				await readAvailable(this.#stream.response)
				this.#outcome = this.#connTimer.armed > beforeArmed ? 'subscribed' : 'reused'
				return
			}
			case 'openAborted': {
				this.#controller.abort()
				this.#connection.open()
				this.#outcome = 'destroyed'
				return
			}
			case 'pendingOpen': {
				this.#manager.ask('human', 'assistant', createTerminalTextForm('live')).catch(() => {})
				if (!wasSubscribed) {
					this.#outcome = 'ignored'
					return
				}
				const text = await readAvailable(this.#stream.response)
				this.#outcome = text.includes('event: pending') ? 'wrotePending' : 'ignored'
				return
			}
			case 'pendingClosed': {
				if (wasSubscribed) this.#stream.end()
				this.#manager.ask('human', 'assistant', createTerminalTextForm('late')).catch(() => {})
				this.#outcome = wasSubscribed ? 'destroyed' : 'ignored'
				return
			}
			case 'pendingOther': {
				this.#manager.ask('human', 'other', createTerminalTextForm('other')).catch(() => {})
				if (wasSubscribed) await readAvailable(this.#stream.response)
				this.#outcome = 'ignored'
				return
			}
			case 'expireOpen': {
				this.#askTimer.fire(0)
				if (!wasSubscribed) {
					this.#outcome = 'ignored'
					return
				}
				const text = await readAvailable(this.#stream.response)
				this.#outcome = text.includes('event: expire') ? 'wroteExpire' : 'ignored'
				return
			}
			case 'expireClosed': {
				if (wasSubscribed) this.#stream.end()
				this.#askTimer.fire(0)
				this.#outcome = wasSubscribed ? 'destroyed' : 'ignored'
				return
			}
			case 'expireOther': {
				this.#askTimer.fire(1)
				if (wasSubscribed) await readAvailable(this.#stream.response)
				this.#outcome = 'ignored'
				return
			}
			case 'tickValid': {
				if (!wasSubscribed) {
					this.#outcome = 'ignored'
					return
				}
				this.#connTimer.fire(0)
				const text = await readAvailable(this.#stream.response)
				this.#outcome =
					text.startsWith(':') && this.#connTimer.armed > beforeArmed ? 'keepalive' : 'ignored'
				return
			}
			case 'tickRevoked': {
				if (!wasSubscribed) {
					this.#outcome = 'ignored'
					return
				}
				this.#accepted = false
				this.#connTimer.fire(0)
				this.#outcome = 'destroyed'
				return
			}
			case 'abort': {
				this.#controller.abort()
				this.#outcome = !wasSubscribed
					? this.#stream.closed
						? 'ignored'
						: 'signalAborted'
					: 'destroyed'
			}
		}
	}

	/** Verifies that live observable stream, listener, and timer invariants match `expectedState` and the matrix outcome. */
	assert(expectedState: TerminalConnectionState, rowOutcome: string): void {
		if (this.#outcome !== rowOutcome) {
			throw new Error(`Expected outcome '${rowOutcome}', observed '${this.#outcome}'`)
		}
		const hasPendingListener = this.#manager.emitter.count('pending') > this.#basePending
		const hasExpireListener = this.#manager.emitter.count('expire') > this.#baseExpire
		if (expectedState === 'ready') {
			if (
				this.#stream.closed ||
				hasPendingListener ||
				hasExpireListener ||
				this.#connTimer.armed > 0
			) {
				throw new Error(
					'Expected connection to remain ready with no stream close, listeners, or armed timers',
				)
			}
			return
		}
		if (expectedState === 'open') {
			if (
				this.#stream.closed ||
				!hasPendingListener ||
				!hasExpireListener ||
				this.#connTimer.armed <= this.#connTimer.cancelled
			) {
				throw new Error(
					'Expected connection to be open with live stream, listeners, and active timer',
				)
			}
			return
		}
		if (
			!this.#stream.closed ||
			hasPendingListener ||
			hasExpireListener ||
			this.#connTimer.cancelled !== this.#connTimer.armed
		) {
			throw new Error(
				'Expected connection to be closed with ended stream, detached listeners, and cancelled timers',
			)
		}
	}
}

/** Creates a fresh {@link TerminalConnectionScenarioContext} for `executeScenarios`. */
export function createTerminalConnectionContext(): TerminalConnectionScenarioContext {
	return new TerminalConnectionScenarioContext()
}

/**
 * Constructs a `TerminalConnection` over a manager holding `assistant`, with `patch` laid over a
 * valid option bag so a guard proof breaks exactly one option; `name` overrides the endpoint.
 */
export function constructTerminalConnection(
	patch: Readonly<Record<string, unknown>>,
	name = 'assistant',
): unknown {
	const manager = createTerminalManager()
	manager.add('assistant')
	return Reflect.construct(TerminalConnection, [
		manager,
		{
			name,
			request: new Request('http://x/terminals/assistant'),
			stream: createStream(),
			token: () => true,
			...patch,
		},
	])
}

/** Builds typed `StateTransition` records for every `(from × event)` cell of `terminal-connection.md`. */
export function buildTerminalConnectionTransitions(): ReadonlyArray<
	StateTransition<TerminalConnectionState, TerminalConnectionEvent>
> {
	const matrix = readToolboxMatrix('terminal-connection')
	return TERMINAL_CONNECTION_STATES.flatMap((fromValue) =>
		TERMINAL_CONNECTION_EVENTS.map((eventValue) => {
			const from = narrowConnectionState(fromValue)
			const event = narrowConnectionEvent(eventValue)
			const resolved = resolveMatrix(matrix, { from, event }, 'today')
			return {
				name: `${from} --(${event})--> ${String(resolved.to)}`,
				from,
				event,
				to: narrowConnectionState(String(resolved.to)),
			}
		}),
	)
}

/** Builds executable `StateScenario` records covering all `(from × event)` cells of `terminal-connection.md`. */
export function buildTerminalConnectionScenarios(): ReadonlyArray<
	StateScenario<TerminalConnectionState, TerminalConnectionEvent, TerminalConnectionScenarioContext>
> {
	const matrix = readToolboxMatrix('terminal-connection')
	return buildTerminalConnectionTransitions().map((transition) => {
		const resolved = resolveMatrix(
			matrix,
			{ from: transition.from, event: transition.event },
			'today',
		)
		const expectedOutcome = String(resolved.outcome)
		return {
			transition,
			async arrange(context, state) {
				await context.arrange(state)
			},
			async act(context, event) {
				await context.act(event)
			},
			assert(context, state) {
				context.assert(state, expectedOutcome)
			},
		}
	})
}

/** Executes every `(from × event)` transition against a live `TerminalConnection` and returns distinct `MatrixCase` entries. */
export async function collectTerminalConnectionCases(): Promise<readonly MatrixCase[]> {
	const matrix = readToolboxMatrix('terminal-connection')
	const cases: MatrixCase[] = []
	for (const transition of buildTerminalConnectionTransitions()) {
		const resolved = resolveMatrix(
			matrix,
			{ from: transition.from, event: transition.event },
			'today',
		)
		const expectedOutcome = String(resolved.outcome)
		const context = createTerminalConnectionContext()
		await context.arrange(transition.from)
		await context.act(transition.event)
		context.assert(transition.to, expectedOutcome)
		cases.push({
			label: transition.name,
			subject: { from: transition.from, event: transition.event },
			observed: { to: transition.to, outcome: context.outcome },
		})
	}
	return filterMatrixDistinct(cases)
}
