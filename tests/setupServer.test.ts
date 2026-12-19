import { createTerminalManager } from '@orkestrel/terminal'
import { createScratch } from '@orkestrel/test/server'
import { createTerminalRoutes } from '@src/server'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
	buildTerminalConnectionScenarios,
	buildTerminalConnectionTransitions,
	checkBrandedErrorsAcrossCopies,
	collectTerminalConnectionCases,
	createFillerStream,
	createTerminalConnectionContext,
	createTerminalTextForm,
	FillerSource,
	findTerminalRoute,
	MATRICES_DIRECTORY,
	readAvailable,
	readToolboxMatrix,
	RecordingSSEStream,
	TERMINAL_CONNECTION_EVENTS,
	TERMINAL_CONNECTION_SPOKEN_RULES,
	TERMINAL_CONNECTION_STATES,
	TerminalConnectionScenarioContext,
	TLA_CASES,
	TLA_DIRECTORY,
	WORKSPACE_ROOT,
} from './setupServer.js'

describe('setupServer', () => {
	it('resolves the workspace root and tracked matrices directory', () => {
		expect(existsSync(join(WORKSPACE_ROOT, 'package.json'))).toBe(true)
		expect(existsSync(MATRICES_DIRECTORY)).toBe(true)
	})

	it('decodes chunks from a live stream within its idle window via readAvailable', async () => {
		const encoder = new TextEncoder()
		const capture = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>()
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode('first-chunk'))
				capture.resolve(controller)
			},
		})
		const response = new Response(body)

		expect(await readAvailable(response)).toBe('first-chunk')
		const controller = await capture.promise
		controller.enqueue(encoder.encode('second-chunk'))
		expect(await readAvailable(response)).toBe('second-chunk')
	})

	it('returns an empty string from readAvailable on a closed stream or null body', async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.close()
			},
		})

		expect(await readAvailable(new Response(body))).toBe('')
		expect(await readAvailable(new Response(null))).toBe('')
	})

	it('selects matching routes with findTerminalRoute and throws when absent', () => {
		const manager = createTerminalManager()
		const routes = createTerminalRoutes(manager, { token: () => true })
		const getRoute = findTerminalRoute(routes, 'GET')
		const postRoute = findTerminalRoute(routes, 'POST')

		expect(getRoute.method).toBe('GET')
		expect(postRoute.method).toBe('POST')
		expect(() => findTerminalRoute([getRoute], 'POST')).toThrow('no POST route')
	})

	it('builds a single-field text form schema via createTerminalTextForm', () => {
		expect(createTerminalTextForm('Enter token').schema).toEqual({
			fields: [{ control: 'text', name: 'value', label: 'Enter token' }],
		})
	})

	it('streams deterministic filler chunks and closes via FillerSource and createFillerStream', async () => {
		const source = new FillerSource(5, 3)
		const stream = new ReadableStream(source)
		const directReader = stream.getReader()
		const first = await directReader.read()
		const second = await directReader.read()
		const done = await directReader.read()
		const decoder = new TextDecoder()
		expect([decoder.decode(first.value), decoder.decode(second.value)]).toEqual(['aaa', 'aa'])
		expect(done.done).toBe(true)

		const filler = await new Response(createFillerStream(10, 4)).text()
		expect(filler).toBe('aaaaaaaaaa')
	})

	it('passes and rejects negative controls in checkBrandedErrorsAcrossCopies', () => {
		const commonBody = `const BRAND = Symbol.for('@orkestrel/toolbox.ToolboxError')
const CODES = new Set(['TOOL', 'DEPTH', 'DEADLOCK', 'EXPIRE', 'ANSWER', 'DATABASE', 'RELATION'])
class ToolboxError extends Error {
	constructor(code, message, context) {
		super(message)
		this.code = code
		if (context !== undefined) this.context = context
		Object.defineProperty(this, BRAND, { value: this })
	}
}
function isToolboxError(value) {
	if (!(value instanceof Error) || Object.getPrototypeOf(value) === Error.prototype) return false
	if (!CODES.has(value.code)) return false
	if (value.context !== undefined && (value.context === null || (typeof value.context !== 'object' && typeof value.context !== 'function'))) return false
	const desc = Object.getOwnPropertyDescriptor(value, BRAND)
	return desc !== undefined && desc.value === value && !desc.enumerable && !desc.writable && !desc.configurable
}
`
		const esmSource = `${commonBody}export { ToolboxError, isToolboxError }\n`
		const cjsSource = `${commonBody}module.exports = { ToolboxError, isToolboxError }\n`

		const scratch = createScratch({
			prefix: 'toolbox-setup-server-',
			files: {
				'consumer/package.json': JSON.stringify({
					name: 'consumer',
					private: true,
					type: 'module',
				}),
				'consumer/node_modules/@orkestrel/toolbox/package.json': JSON.stringify({
					name: '@orkestrel/toolbox',
					version: '0.0.0',
					type: 'module',
					exports: {
						'.': {
							import: './dist/src/core/index.js',
							require: './dist/src/core/index.cjs',
						},
					},
				}),
				'consumer/node_modules/@orkestrel/toolbox/dist/src/core/index.js': esmSource,
				'consumer/node_modules/@orkestrel/toolbox/dist/src/core/index.cjs': cjsSource,
			},
		})
		try {
			const consumer = join(scratch.path, 'consumer')
			const installed = join(consumer, 'node_modules', '@orkestrel', 'toolbox')
			const passed = checkBrandedErrorsAcrossCopies({ installed, consumer })
			expect(passed.output).toBe('')
			expect(passed.status).toBe(0)

			scratch.write(
				'consumer/node_modules/@orkestrel/toolbox/dist/src/core/index.cjs',
				cjsSource.replace('return desc !== undefined', 'return false && desc !== undefined'),
			)
			const failed = checkBrandedErrorsAcrossCopies({ installed, consumer })
			expect(failed.status).not.toBe(0)
		} finally {
			scratch.destroy()
		}
	})

	it('loads tracked matrices and exports terminal connection lifecycle helpers', async () => {
		const matrix = readToolboxMatrix('terminal-connection')
		expect(matrix.rows).toHaveLength(12)
		expect(TERMINAL_CONNECTION_STATES).toEqual(['ready', 'open', 'closed'])
		expect(TERMINAL_CONNECTION_EVENTS).toHaveLength(11)
		expect(TERMINAL_CONNECTION_SPOKEN_RULES.length).toBeGreaterThan(0)

		const transitions = buildTerminalConnectionTransitions()
		const scenarios = buildTerminalConnectionScenarios()
		expect(transitions).toHaveLength(33)
		expect(scenarios).toHaveLength(33)

		const directContext = new TerminalConnectionScenarioContext()
		await directContext.arrange('ready')
		await directContext.act('openLive')
		directContext.assert('open', 'subscribed')
		expect(directContext.outcome).toBe('subscribed')
		await directContext.act('abort')
		directContext.assert('closed', 'destroyed')

		const factoryContext = createTerminalConnectionContext()
		expect(factoryContext).toBeInstanceOf(TerminalConnectionScenarioContext)

		const cases = await collectTerminalConnectionCases()
		expect(cases).toHaveLength(33)
	})

	it('records writes, comments, and runs re-entrant hooks in RecordingSSEStream', async () => {
		const observed: string[] = []
		const stream = new RecordingSSEStream({
			onWrite: (message) => observed.push(`write:${message.event ?? ''}`),
			onComment: (_text, inner) => {
				observed.push('comment')
				inner.end()
			},
		})
		const reading = readAvailable(stream.response)
		expect(stream.write({ event: 'pending', data: '{}' })).toBeTypeOf('boolean')
		await stream.drain()
		stream.comment('')
		expect(stream.writes).toEqual(['pending'])
		expect(stream.comments).toEqual([''])
		expect(observed).toEqual(['write:pending', 'comment'])
		expect(stream.closed).toBe(true)
		expect(await reading).toContain('event: pending')
	})
})

describe('TLA_CASES', () => {
	it('resolves the tracked TLA-ts directory and deeply freezes sorted case definitions', () => {
		expect(existsSync(WORKSPACE_ROOT)).toBe(true)
		expect(existsSync(TLA_DIRECTORY)).toBe(true)
		const names = TLA_CASES.map((entry) => entry.name)
		expect(names).toEqual(names.toSorted((left, right) => left.localeCompare(right, 'en')))
		expect(Object.isFrozen(TLA_CASES)).toBe(true)
		for (const entry of TLA_CASES) {
			expect(existsSync(join(TLA_DIRECTORY, `${entry.name}.tla.ts`))).toBe(true)
			expect(readFileSync(join(TLA_DIRECTORY, `${entry.name}.tla.ts`), 'utf8')).toContain(
				'// Traces:',
			)
			expect(Object.isFrozen(entry)).toBe(true)
			expect(Object.isFrozen(entry.subjects)).toBe(true)
			expect(Object.isFrozen(entry.invariants)).toBe(true)
			expect(Object.isFrozen(entry.controls)).toBe(true)
			expect(entry.invariants.length).toBeGreaterThan(0)
			expect(entry.controls.length).toBeGreaterThan(0)
			for (const control of entry.controls) {
				expect(Object.isFrozen(control)).toBe(true)
			}
		}
	})
})
