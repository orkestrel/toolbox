import { createStream } from '@orkestrel/server'
import { createTerminalManager } from '@orkestrel/terminal'
import { isToolboxError } from '@src/core'
import { TerminalConnection } from '@src/server'
import { captureToolboxFailure, createTestTimer } from '../../../setup.js'
import { constructTerminalConnection, readAvailable } from '../../../setupServer.js'
import { describe, expect, it } from 'vitest'

describe('TerminalConnection', () => {
	it('opens once without duplicating listeners or keepalive timers', async () => {
		const timer = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const pending = manager.emitter.count('pending')
		const expire = manager.emitter.count('expire')
		const controller = new AbortController()
		const request = new Request('http://x/terminals/assistant', {
			signal: controller.signal,
		})
		const connection = new TerminalConnection(manager, {
			name: 'assistant',
			request,
			stream: createStream(),
			token: () => true,
			timer: timer.timer,
			keepalive: 1000,
		})

		const first = connection.open()
		const second = connection.open()

		expect(second).toBe(first)
		expect(manager.emitter.count('pending')).toBe(pending + 1)
		expect(manager.emitter.count('expire')).toBe(expire + 1)
		expect(timer.armed).toBe(1)

		controller.abort()
		await readAvailable(first)
		expect(manager.emitter.count('pending')).toBe(pending)
		expect(manager.emitter.count('expire')).toBe(expire)
		expect(timer.cancelled).toBe(1)
	})

	it('closes immediately when the request is already aborted', async () => {
		const timer = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const pending = manager.emitter.count('pending')
		const expire = manager.emitter.count('expire')
		const controller = new AbortController()
		controller.abort()
		const connection = new TerminalConnection(manager, {
			name: 'assistant',
			request: new Request('http://x/terminals/assistant', { signal: controller.signal }),
			stream: createStream(),
			token: () => true,
			timer: timer.timer,
			keepalive: 1000,
		})

		const response = connection.open()
		await readAvailable(response)

		expect(manager.emitter.count('pending')).toBe(pending)
		expect(manager.emitter.count('expire')).toBe(expire)
		expect(timer.armed).toBe(0)
	})

	it('fails closed when a direct token validator throws', async () => {
		const timer = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const pending = manager.emitter.count('pending')
		const connection = new TerminalConnection(manager, {
			name: 'assistant',
			request: new Request('http://x/terminals/assistant'),
			stream: createStream(),
			token: () => {
				throw new Error('invalid token')
			},
			timer: timer.timer,
			keepalive: 1000,
		})

		const response = connection.open()
		expect(() => timer.fire(0)).not.toThrow()
		await readAvailable(response)

		expect(manager.emitter.count('pending')).toBe(pending)
		expect(timer.armed).toBe(1)
		expect(timer.cancelled).toBe(1)
	})

	it('arms the default keepalive interval and host timer when neither is given', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const controller = new AbortController()
		const connection = new TerminalConnection(manager, {
			name: 'assistant',
			request: new Request('http://x/terminals/assistant', { signal: controller.signal }),
			stream: createStream(),
			token: () => true,
		})

		const response = connection.open()
		controller.abort()
		await readAvailable(response)

		expect(manager.emitter.count('pending')).toBe(0)
	})
})

describe('TerminalConnection — construction refuses what would arm a hot loop or stream nothing', () => {
	it('refuses a keepalive that is zero, negative, NaN, or infinite, and admits a fraction', async () => {
		for (const keepalive of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '1000']) {
			const error = await captureToolboxFailure(() => constructTerminalConnection({ keepalive }))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('positive finite number')
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({
				reason: 'invalid',
				key: 'keepalive',
			})
		}
		expect(constructTerminalConnection({ keepalive: 0.5 })).toBeInstanceOf(TerminalConnection)
	})

	it('refuses a token that is not a function', async () => {
		for (const token of ['secret', 5, null, {}, undefined]) {
			const error = await captureToolboxFailure(() => constructTerminalConnection({ token }))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('token')
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({
				reason: token === undefined ? 'missing' : 'invalid',
				key: 'token',
			})
		}
	})

	it('refuses an empty or non-string name at the option, never as an unknown terminal', async () => {
		for (const name of ['', 5, null, undefined]) {
			const error = await captureToolboxFailure(() => constructTerminalConnection({ name }))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('refused option "name"')
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({
				reason: name === undefined ? 'missing' : 'invalid',
				key: 'name',
			})
		}
	})

	it('refuses an options bag that is not a record, naming the bag', async () => {
		const manager = createTerminalManager()
		for (const options of [null, 5, 'options', []]) {
			const error = await captureToolboxFailure(() =>
				Reflect.construct(TerminalConnection, [manager, options]),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({ reason: 'record' })
			expect(error instanceof Error ? error.message : '').toContain(
				'terminal connection refused options (record): expected a plain record',
			)
		}
	})

	it('refuses a name the manager holds no terminal for', async () => {
		const error = await captureToolboxFailure(() => constructTerminalConnection({}, 'ghost'))
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(error instanceof Error ? error.message : '').toContain('unknown terminal "ghost"')
	})

	it('refuses a missing request or stream', async () => {
		for (const key of ['request', 'stream']) {
			const error = await captureToolboxFailure(() =>
				constructTerminalConnection({ [key]: undefined }),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain(key)
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({
				reason: 'missing',
				key,
			})
		}
	})
})
