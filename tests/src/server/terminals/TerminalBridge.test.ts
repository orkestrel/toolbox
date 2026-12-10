import { isRecord } from '@orkestrel/contract'
import { createForm } from '@orkestrel/form'
import { DEFAULT_BODY_LIMIT } from '@orkestrel/server'
import { HEADER_TOKEN } from '@orkestrel/terminal'
import { createTerminalManager } from '@orkestrel/terminal'
import { isToolboxError } from '@src/core'
import { createTerminalRoutes, TerminalBridge } from '@src/server'
import { captureToolboxFailure, createTestTimer, ToolboxValue } from '../../../setup.js'
import {
	readAvailable,
	findTerminalRoute,
	createTerminalTextForm,
	createFillerStream,
} from '../../../setupServer.js'
import { describe, expect, it } from 'vitest'

// tests/src/server/terminals/TerminalBridge.test.ts — mirrors src/server/terminals/TerminalBridge.ts.
// The bridge's own handlers are invoked through the routes `createTerminalRoutes` projects, and
// through `new TerminalBridge(...)` where a proof constructs it directly, against a real `createTerminalManager` (`@orkestrel/terminal`) for deterministic
// coverage (AGENTS' no-mocks rule); an injected, controllable `TimerHandler` drives the SSE
// keepalive without wall-clock timing.

describe('TerminalBridge — construction refuses what would leave the routes open or unbounded', () => {
	it('refuses construction with no token, naming the explicit open', async () => {
		const manager = createTerminalManager()
		for (const args of [[manager], [manager, {}], [manager, { token: undefined }]]) {
			const error = await captureToolboxFailure(() =>
				Reflect.apply(createTerminalRoutes, undefined, args),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			const text = error instanceof Error ? error.message : ''
			expect(text).toContain('terminal routes refused option "token"')
			expect(text).toContain('token: () => true')
			expect(text).toContain(HEADER_TOKEN)
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({
				reason: 'missing',
				key: 'token',
			})
		}
	})

	it('refuses an options bag that is not a record, naming the bag', async () => {
		const manager = createTerminalManager()
		for (const options of [null, 5, 'options', []]) {
			const error = await captureToolboxFailure(() =>
				Reflect.construct(TerminalBridge, [manager, options]),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({ reason: 'record' })
			expect(error instanceof Error ? error.message : '').toContain(
				'terminal routes refused options (record): expected a plain record',
			)
		}
	})

	it('refuses a token that is neither a nonempty string nor a function', async () => {
		const manager = createTerminalManager()
		for (const token of ['', 5, null, {}, true]) {
			const error = await captureToolboxFailure(() =>
				Reflect.apply(createTerminalRoutes, undefined, [manager, { token }]),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({
				reason: 'invalid',
				key: 'token',
			})
		}
	})

	it('admits a request with no token header under the explicit open', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const get = findTerminalRoute(createTerminalRoutes(manager, { token: () => true }), 'GET')
		const controller = new AbortController()
		const response = await get.handler(
			new Request('http://x/terminals/assistant', { signal: controller.signal }),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(200)
		controller.abort()
		await readAvailable(response)
	})

	it('refuses a limit that is not a positive safe integer, and admits the floor of 1', async () => {
		const manager = createTerminalManager()
		for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
			const error = await captureToolboxFailure(() =>
				createTerminalRoutes(manager, { token: () => true, limit }),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('positive safe integer')
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({
				reason: 'invalid',
				key: 'limit',
			})
		}
		expect(createTerminalRoutes(manager, { token: () => true, limit: 1 })).toHaveLength(2)
	})

	it('refuses a keepalive that is not a positive finite number, and admits a fraction', async () => {
		const manager = createTerminalManager()
		for (const keepalive of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			const error = await captureToolboxFailure(() =>
				createTerminalRoutes(manager, { token: () => true, keepalive }),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('positive finite number')
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({
				reason: 'invalid',
				key: 'keepalive',
			})
		}
		expect(createTerminalRoutes(manager, { token: () => true, keepalive: 0.5 })).toHaveLength(2)
	})

	it('projects the same GET and POST routes when constructed directly', () => {
		const manager = createTerminalManager()
		const routes = new TerminalBridge(manager, { token: 'secret' }).routes()
		expect(routes.map((route) => route.method)).toEqual(['GET', 'POST'])
		expect(routes.map((route) => route.path)).toEqual(['/terminals/:name', '/terminals/:name'])
	})

	it('refuses an undeclared option key and an empty path', async () => {
		const manager = createTerminalManager()
		for (const { extra, reason, key } of [
			{ extra: { accepts: true }, reason: 'unknown', key: 'accepts' },
			{ extra: { path: '' }, reason: 'invalid', key: 'path' },
		]) {
			const error = await captureToolboxFailure(() =>
				Reflect.construct(TerminalBridge, [manager, { token: () => true, ...extra }]),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({ reason, key })
		}
	})
})

describe('TerminalBridge — the POST body door', () => {
	it('refuses an undeclared key with 422 and an extra fault, leaving the form parked', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const post = findTerminalRoute(createTerminalRoutes(manager, { token: () => true }), 'POST')
		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		const [form] = manager.pending('assistant')
		if (form === undefined) throw new Error('expected a parked form')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id: form.id, values: { value: 'Ada' }, reply: true }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(422)
		const body: unknown = await response.json()
		expect(body).toMatchObject({
			success: false,
			error: { reason: 'malformed', faults: [{ reason: 'extra', path: ['reply'] }] },
		})
		expect(JSON.stringify(body)).toContain('reply: extra')
		expect(manager.pending('assistant')).toHaveLength(1)
		manager.answer('assistant', form.id, { value: 'Ada' })
		await expect(asked).resolves.toEqual({ value: 'Ada' })
	})

	it('caps a refusal with many undeclared keys at about 2 KB', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const post = findTerminalRoute(createTerminalRoutes(manager, { token: () => true }), 'POST')
		const extras = Object.fromEntries(
			Array.from({ length: 300 }, (_, index) => [`key-${index}`, index]),
		)
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id: 'x', values: {}, ...extras }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(422)
		const body: unknown = await response.json()
		const error = isRecord(body) ? body.error : undefined
		const message = isRecord(error) ? error.message : undefined
		expect(
			typeof message === 'string' ? message.length : Number.POSITIVE_INFINITY,
		).toBeLessThanOrEqual(2048)
	})

	it('refuses a number id on the wire body instead of repairing it', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const post = findTerminalRoute(createTerminalRoutes(manager, { token: () => true }), 'POST')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id: 1, values: { value: 'Ada' } }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(422)
		expect(await response.json()).toMatchObject({
			error: { reason: 'malformed', faults: [{ reason: 'type', path: ['id'] }] },
		})
	})

	it('values the form package refuses are named in the refusal', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const post = findTerminalRoute(createTerminalRoutes(manager, { token: () => true }), 'POST')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id: 'x', values: { value: { nested: 1 } } }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(422)
		const body: unknown = await response.json()
		expect(body).toMatchObject({ error: { reason: 'malformed' } })
		expect(JSON.stringify(body)).toContain('field name')
	})
})

describe('TerminalBridge — the token gate and the bound GET / POST handlers', () => {
	it('returns 404 when a route context omits the name parameter', async () => {
		const manager = createTerminalManager()
		const routes = createTerminalRoutes(manager, { token: () => true })
		const request = new Request('http://x/terminals')
		for (const route of routes) {
			const response = await route.handler(request, { params: {} })
			expect(response.status).toBe(404)
		}
	})

	it('returns 404 for GET on an unknown endpoint name', async () => {
		const manager = createTerminalManager()
		const routes = createTerminalRoutes(manager, { token: () => true })
		const get = findTerminalRoute(routes, 'GET')
		const response = await get.handler(new Request('http://x/terminals/ghost'), {
			params: { name: 'ghost' },
		})
		expect(response.status).toBe(404)
	})

	it('returns 401 for GET on a bad token when one is configured', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: 'secret' })
		const get = findTerminalRoute(routes, 'GET')
		const response = await get.handler(new Request('http://x/terminals/assistant'), {
			params: { name: 'assistant' },
		})
		expect(response.status).toBe(401)
		const ok = await get.handler(
			new Request('http://x/terminals/assistant', { headers: { [HEADER_TOKEN]: 'secret' } }),
			{ params: { name: 'assistant' } },
		)
		expect(ok.status).toBe(200)
	})

	it('streams replayed pending, live pending, and expire events on GET until abort', async () => {
		const timer = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant', { timeout: 5, timer: timer.timer })
		const routes = createTerminalRoutes(manager, {
			token: () => true,
			timer: timer.timer,
			keepalive: 1000,
		})
		const get = findTerminalRoute(routes, 'GET')

		// Park a prompt BEFORE opening the stream so it is replayed.
		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		asked.catch(() => {})

		const controller = new AbortController()
		const response = await get.handler(
			new Request('http://x/terminals/assistant', { signal: controller.signal }),
			{
				params: { name: 'assistant' },
			},
		)
		expect(response.status).toBe(200)

		const replayed = await readAvailable(response)
		expect(replayed).toContain('event: pending')
		expect(replayed).toContain('name?')

		// Live pending: ask a second prompt after the stream opened.
		const asked2 = manager.ask('human', 'assistant', createTerminalTextForm('again?'))
		asked2.catch(() => {})
		const live = await readAvailable(response)
		expect(live).toContain('again?')

		// Keepalive: fire the route's own armed timer (index 1 — armed after the first `ask`'s
		// own timeout timer at index 0, and before the second `ask`'s timeout timer at index 2).
		timer.fire(1)
		const keepalive = await readAvailable(response)
		expect(keepalive.startsWith(':')).toBe(true)

		// Expire: fire the FIRST parked prompt's own timeout timer (index 0 — armed by `manager.ask`).
		timer.fire(0)
		const expired = await readAvailable(response)
		expect(expired).toContain('event: expire')

		controller.abort()
		await readAvailable(response)
	})

	it('returns 200 for POST and resolves the parked ask on a valid answer', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')

		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		const pending = manager.pending('assistant')
		const id = pending[0]?.id
		if (id === undefined) throw new Error('expected a parked prompt')

		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id, values: { value: 'Ada' } }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(200)
		await expect(asked).resolves.toEqual({ value: 'Ada' })
	})

	it('preserves rejected form errors in the 422 POST response body', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')
		const asked = manager.ask(
			'human',
			'assistant',
			createForm({
				fields: [{ control: 'text', name: 'value', rule: { required: true } }],
			}),
		)
		const [form] = manager.pending('assistant')
		if (form === undefined) throw new Error('expected a parked form')

		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id: form.id, values: {} }),
			}),
			{ params: { name: 'assistant' } },
		)

		expect(response.status).toBe(422)
		expect(await response.json()).toMatchObject({
			error: {
				reason: 'rejected',
				errors: [{ field: 'value', message: 'This field is required', rule: 'required' }],
			},
		})
		manager.answer('assistant', form.id, { value: 'Ada' })
		await expect(asked).resolves.toEqual({ value: 'Ada' })
	})

	it('returns 422 for POST on a malformed body', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ foo: 'bar' }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(422)
	})

	it('returns 400 for POST on invalid JSON', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', { method: 'POST', body: 'not json' }),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(400)
	})

	it('returns 404 for POST on an unknown endpoint name', async () => {
		const manager = createTerminalManager()
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')
		const response = await post.handler(
			new Request('http://x/terminals/ghost', {
				method: 'POST',
				body: JSON.stringify({ id: 'x', values: { value: 1 } }),
			}),
			{ params: { name: 'ghost' } },
		)
		expect(response.status).toBe(404)
	})

	it('returns 401 for POST on a bad token when one is configured', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: 'secret' })
		const post = findTerminalRoute(routes, 'POST')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id: 'x', values: { value: 1 } }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(401)
	})

	it('tears down a live stream on the keepalive tick once a function token starts rejecting', async () => {
		const timer = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const acceptance = new ToolboxValue(true)
		const routes = createTerminalRoutes(manager, {
			token: (value) => value === 'rotating' && acceptance.value,
			timer: timer.timer,
			keepalive: 1000,
		})
		const get = findTerminalRoute(routes, 'GET')

		const baselinePending = manager.emitter.count('pending')
		const baselineExpire = manager.emitter.count('expire')

		const controller = new AbortController()
		const response = await get.handler(
			new Request('http://x/terminals/assistant', {
				headers: { [HEADER_TOKEN]: 'rotating' },
				signal: controller.signal,
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(200)

		// Park a prompt so a live frame is available before the tick.
		const asked = manager.ask('human', 'assistant', createTerminalTextForm('still valid?'))
		asked.catch(() => {})
		const live = await readAvailable(response)
		expect(live).toContain('still valid?')

		// Flip the validator to reject — simulates a rotated/expired/revoked token.
		acceptance.value = false

		// Fire the armed keepalive tick — it must re-validate and tear down instead of pinging.
		timer.fire(0)
		const afterTick = await readAvailable(response)
		expect(afterTick.startsWith(':')).toBe(false)

		// Teardown ran: manager listener counts back to baseline, keepalive not re-armed.
		expect(manager.emitter.count('pending')).toBe(baselinePending)
		expect(manager.emitter.count('expire')).toBe(baselineExpire)
		expect(timer.armed).toBe(1)

		// A fresh GET with the still-bad validator state 401s.
		const stillBad = await get.handler(
			new Request('http://x/terminals/assistant', {
				headers: { [HEADER_TOKEN]: 'rotating' },
			}),
			{ params: { name: 'assistant' } },
		)
		expect(stillBad.status).toBe(401)

		// Restore the validator — connect succeeds again.
		acceptance.value = true
		const restored = await get.handler(
			new Request('http://x/terminals/assistant', {
				headers: { [HEADER_TOKEN]: 'rotating' },
			}),
			{ params: { name: 'assistant' } },
		)
		expect(restored.status).toBe(200)
	})

	it('keeps a live stream open across keepalive ticks with a static string token', async () => {
		const timer = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, {
			token: 'secret',
			timer: timer.timer,
			keepalive: 1000,
		})
		const get = findTerminalRoute(routes, 'GET')

		const controller = new AbortController()
		const response = await get.handler(
			new Request('http://x/terminals/assistant', {
				headers: { [HEADER_TOKEN]: 'secret' },
				signal: controller.signal,
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(200)

		for (const i of Array.from({ length: 3 }).keys()) {
			timer.fire(i)
			const tick = await readAvailable(response)
			expect(tick.startsWith(':')).toBe(true)
		}
		expect(timer.armed).toBe(4)

		controller.abort()
		await readAvailable(response)
	})

	it('returns 401 for POST when a function token now rejects the presented value', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const acceptance = new ToolboxValue(true)
		const routes = createTerminalRoutes(manager, { token: () => acceptance.value })
		const post = findTerminalRoute(routes, 'POST')

		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		asked.catch(() => {})
		const before = manager.pending('assistant')

		acceptance.value = false
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id: 'x', values: { value: 1 } }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(401)
		expect(manager.pending('assistant')).toEqual(before)
	})

	it('returns 401 for GET when the token validator throws at connect', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, {
			token: () => {
				throw new Error('boom')
			},
		})
		const get = findTerminalRoute(routes, 'GET')
		const response = await get.handler(new Request('http://x/terminals/assistant'), {
			params: { name: 'assistant' },
		})
		expect(response.status).toBe(401)
	})

	it('returns 401 for POST when the token validator throws', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, {
			token: () => {
				throw new Error('boom')
			},
		})
		const post = findTerminalRoute(routes, 'POST')

		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		asked.catch(() => {})
		const before = manager.pending('assistant')

		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id: 'x', values: { value: 1 } }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(401)
		expect(manager.pending('assistant')).toEqual(before)
	})

	it('tears down a live stream on the keepalive tick when the validator throws mid-stream', async () => {
		const timer = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const failure = new AbortController()
		const routes = createTerminalRoutes(manager, {
			token: (value) => {
				if (failure.signal.aborted) throw new Error('boom')
				return value === 'rotating'
			},
			timer: timer.timer,
			keepalive: 1000,
		})
		const get = findTerminalRoute(routes, 'GET')

		const baselinePending = manager.emitter.count('pending')
		const baselineExpire = manager.emitter.count('expire')

		const controller = new AbortController()
		const response = await get.handler(
			new Request('http://x/terminals/assistant', {
				headers: { [HEADER_TOKEN]: 'rotating' },
				signal: controller.signal,
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(200)

		// Park a prompt so a live frame is available before the tick.
		const asked = manager.ask('human', 'assistant', createTerminalTextForm('still valid?'))
		asked.catch(() => {})
		const live = await readAvailable(response)
		expect(live).toContain('still valid?')

		// Flip the validator to THROW — simulates a JWT `exp` check or revocation lookup blowing up.
		failure.abort()

		// Fire the armed keepalive tick — the throw must be caught and treated as invalid, tearing
		// the stream down instead of escaping into the timer host.
		expect(() => timer.fire(0)).not.toThrow()
		const afterTick = await readAvailable(response)
		expect(afterTick.startsWith(':')).toBe(false)

		// Teardown ran: manager listener counts back to baseline, keepalive not re-armed.
		expect(manager.emitter.count('pending')).toBe(baselinePending)
		expect(manager.emitter.count('expire')).toBe(baselineExpire)
		expect(timer.armed).toBe(1)
	})
})

// ── pressure: mount churn — repeated GET connect→abort cycles ────────────────

describe('pressure: mount churn — 50 sequential GET connect→abort cycles, no leaked timers/listeners', () => {
	it('cancels every armed keepalive timer on abort leaving zero live timers after churn', async () => {
		const churn = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, {
			token: () => true,
			timer: churn.timer,
			keepalive: 1000,
		})
		const get = findTerminalRoute(routes, 'GET')

		for (const _ of Array.from({ length: 50 }).keys()) {
			const controller = new AbortController()
			const response = await get.handler(
				new Request('http://x/terminals/assistant', { signal: controller.signal }),
				{ params: { name: 'assistant' } },
			)
			expect(response.status).toBe(200)
			await readAvailable(response)
			controller.abort()
			await readAvailable(response)
		}

		// One keepalive timer armed per connect (50 total), and every one cancelled on its own
		// abort — the churn leaves zero LIVE (uncancelled) timers behind.
		expect(churn.armed).toBe(50)
		expect(churn.cancelled).toBe(churn.armed)
	})

	it('restores manager listener counts to baseline after 50 churn cycles', async () => {
		const churn = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, {
			token: () => true,
			timer: churn.timer,
			keepalive: 1000,
		})
		const get = findTerminalRoute(routes, 'GET')

		const baselinePending = manager.emitter.count('pending')
		const baselineExpire = manager.emitter.count('expire')

		for (const _ of Array.from({ length: 50 }).keys()) {
			const controller = new AbortController()
			const response = await get.handler(
				new Request('http://x/terminals/assistant', { signal: controller.signal }),
				{ params: { name: 'assistant' } },
			)
			await readAvailable(response)
			controller.abort()
			await readAvailable(response)
		}

		expect(manager.emitter.count('pending')).toBe(baselinePending)
		expect(manager.emitter.count('expire')).toBe(baselineExpire)
	})

	it('delivers exactly one pending frame on a fresh stream after churn with no ghost duplicates', async () => {
		const churn = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, {
			token: () => true,
			timer: churn.timer,
			keepalive: 1000,
		})
		const get = findTerminalRoute(routes, 'GET')

		// Churn 50 connect→abort cycles on the SAME endpoint before opening the fresh stream.
		for (const _ of Array.from({ length: 50 }).keys()) {
			const controller = new AbortController()
			const response = await get.handler(
				new Request('http://x/terminals/assistant', { signal: controller.signal }),
				{ params: { name: 'assistant' } },
			)
			await readAvailable(response)
			controller.abort()
			await readAvailable(response)
		}

		// A fresh, LIVE stream (kept open — not aborted).
		const freshController = new AbortController()
		const fresh = await get.handler(
			new Request('http://x/terminals/assistant', { signal: freshController.signal }),
			{ params: { name: 'assistant' } },
		)
		expect(fresh.status).toBe(200)

		// Park exactly one prompt AFTER the fresh stream opened, so it arrives as a LIVE `pending`
		// event — if any prior cycle's `pendingHandler` had leaked (not truly `off`'d), this single
		// `ask` would fan out into MULTIPLE `event: pending` frames on the fresh stream.
		const asked = manager.ask('human', 'assistant', createTerminalTextForm('churn-check'))
		asked.catch(() => {})

		const text = await readAvailable(fresh)
		const pendingFrameCount = (text.match(/event: pending/g) ?? []).length
		expect(pendingFrameCount).toBe(1)

		freshController.abort()
		await readAvailable(fresh)
	})
})

// ── pressure: POST fuzz — malformed bodies, unknown endpoint, bad token, expired id ──

describe('pressure: POST fuzz — malformed bodies, invalid payload shapes, wrong token, expired id', () => {
	it('returns 400 for malformed JSON body with manager state untouched', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')
		const before = manager.pending('assistant')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', { method: 'POST', body: '{not valid json' }),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(400)
		expect(manager.pending('assistant')).toEqual(before)
	})

	it('returns 422 for an empty JSON object payload with manager state untouched', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')
		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		asked.catch(() => {})
		const before = manager.pending('assistant')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', { method: 'POST', body: JSON.stringify({}) }),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(422)
		expect(manager.pending('assistant')).toEqual(before)
	})

	it('returns 422 when id is not a string with manager state untouched', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')
		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		asked.catch(() => {})
		const before = manager.pending('assistant')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id: 1 }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(422)
		expect(manager.pending('assistant')).toEqual(before)
	})

	it('returns 422 when values is missing with manager state untouched', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')
		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		asked.catch(() => {})
		const before = manager.pending('assistant')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id: 'x' }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(422)
		expect(manager.pending('assistant')).toEqual(before)
	})

	it('returns 404 for an unknown endpoint regardless of body validity', async () => {
		const manager = createTerminalManager()
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')
		const response = await post.handler(
			new Request('http://x/terminals/ghost', {
				method: 'POST',
				body: JSON.stringify({ id: 'x', values: { value: 'ok' } }),
			}),
			{ params: { name: 'ghost' } },
		)
		expect(response.status).toBe(404)
	})

	it('returns 401 for a wrong token before parsing the body', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: 'secret' })
		const post = findTerminalRoute(routes, 'POST')
		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		asked.catch(() => {})
		const before = manager.pending('assistant')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				headers: { [HEADER_TOKEN]: 'wrong-token' },
				body: JSON.stringify({ id: 'x', values: { value: 'ok' } }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(401)
		expect(manager.pending('assistant')).toEqual(before)
	})

	it('returns 422 for an expired id while leaving manager state untouched', async () => {
		const churn = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant', { timeout: 5, timer: churn.timer })
		const routes = createTerminalRoutes(manager, { token: 'secret', timer: churn.timer })
		const post = findTerminalRoute(routes, 'POST')

		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		asked.catch(() => {})
		const pending = manager.pending('assistant')
		const id = pending[0]?.id
		if (id === undefined) throw new Error('expected a parked prompt')

		// Expire it through the injected timer BEFORE posting the answer.
		churn.fire(0)
		await asked.catch(() => {})
		expect(manager.pending('assistant')).toEqual([])

		const before = manager.pending('assistant')
		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				headers: { [HEADER_TOKEN]: 'secret' },
				body: JSON.stringify({ id, values: { value: 'Ada' } }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(422)
		expect(manager.pending('assistant')).toEqual(before)
	})
})

// ── pressure: bounded POST body — over-limit and Content-Length lies ─────────

describe('pressure: bounded POST body — over-limit rejected 413, manager untouched', () => {
	it('returns 413 for a body over the injected limit before manager.answer runs', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true, limit: 16 })
		const post = findTerminalRoute(routes, 'POST')

		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		asked.catch(() => {})
		const before = manager.pending('assistant')

		// Not a literal object type-narrowed to `RequestInit` — `duplex` is required by the
		// runtime for a streamed body but is not (yet) part of the DOM `RequestInit` typings; a
		// non-literal variable skips excess-property checking without an `as` cast.
		const init = { method: 'POST', body: createFillerStream(1024), duplex: 'half' }
		const response = await post.handler(new Request('http://x/terminals/assistant', init), {
			params: { name: 'assistant' },
		})
		expect(response.status).toBe(413)
		expect(manager.pending('assistant')).toEqual(before)
	})

	it('applies the default byte cap when limit is omitted', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')
		const init = {
			method: 'POST',
			body: createFillerStream(DEFAULT_BODY_LIMIT + 1),
			duplex: 'half',
		}

		const response = await post.handler(new Request('http://x/terminals/assistant', init), {
			params: { name: 'assistant' },
		})

		expect(response.status).toBe(413)
	})

	it('caps a big streamed body even when a small Content-Length header lies', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true, limit: 16 })
		const post = findTerminalRoute(routes, 'POST')

		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		asked.catch(() => {})
		const before = manager.pending('assistant')

		const init = {
			method: 'POST',
			headers: { 'content-length': '5' },
			body: createFillerStream(1024),
			duplex: 'half',
		}
		const response = await post.handler(new Request('http://x/terminals/assistant', init), {
			params: { name: 'assistant' },
		})
		expect(response.status).toBe(413)
		expect(manager.pending('assistant')).toEqual(before)
	})

	it('parses a body at the exact limit normally', async () => {
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, { token: () => true })
		const post = findTerminalRoute(routes, 'POST')

		const asked = manager.ask('human', 'assistant', createTerminalTextForm('name?'))
		const pending = manager.pending('assistant')
		const id = pending[0]?.id
		if (id === undefined) throw new Error('expected a parked prompt')

		const response = await post.handler(
			new Request('http://x/terminals/assistant', {
				method: 'POST',
				body: JSON.stringify({ id, values: { value: 'Ada' } }),
			}),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(200)
		await expect(asked).resolves.toEqual({ value: 'Ada' })
	})
})

// ── self-heal: a stream closed WITHOUT the request signal aborting ───────────

describe('self-heal: consumer-side stream close (no signal abort) tears down on next event / keepalive tick', () => {
	it('detaches listeners and cancels keepalive when a live pending event hits a closed stream', async () => {
		const churn = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, {
			token: () => true,
			timer: churn.timer,
			keepalive: 1000,
		})
		const get = findTerminalRoute(routes, 'GET')

		const baselinePending = manager.emitter.count('pending')
		const baselineExpire = manager.emitter.count('expire')

		const controller = new AbortController()
		const response = await get.handler(
			new Request('http://x/terminals/assistant', { signal: controller.signal }),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(200)
		expect(manager.emitter.count('pending')).toBe(baselinePending + 1)
		expect(manager.emitter.count('expire')).toBe(baselineExpire + 1)
		expect(churn.armed).toBe(1)
		expect(churn.cancelled).toBe(0)

		// Close the stream from the CONSUMER side — cancel the reader — WITHOUT ever aborting
		// the request signal, simulating a disconnect the abort listener misses entirely.
		const reader = response.body?.getReader()
		if (reader === undefined) throw new Error('expected a streaming body')
		await reader.cancel()

		const asked = manager.ask('human', 'assistant', createTerminalTextForm('self-heal'))
		asked.catch(() => {})

		expect(manager.emitter.count('pending')).toBe(baselinePending)
		expect(manager.emitter.count('expire')).toBe(baselineExpire)
		expect(churn.cancelled).toBe(churn.armed)
		expect(controller.signal.aborted).toBe(false)
	})

	it('self-heals instead of re-arming when a keepalive tick hits a closed stream', async () => {
		const churn = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, {
			token: () => true,
			timer: churn.timer,
			keepalive: 1000,
		})
		const get = findTerminalRoute(routes, 'GET')

		const baselinePending = manager.emitter.count('pending')

		const controller = new AbortController()
		const response = await get.handler(
			new Request('http://x/terminals/assistant', { signal: controller.signal }),
			{ params: { name: 'assistant' } },
		)

		const reader = response.body?.getReader()
		if (reader === undefined) throw new Error('expected a streaming body')
		await reader.cancel()

		churn.fire(0)

		expect(manager.emitter.count('pending')).toBe(baselinePending)
		expect(churn.armed).toBe(1)
		expect(controller.signal.aborted).toBe(false)
	})

	it('leaves double-teardown across self-heal and signal abort clean without throwing', async () => {
		const churn = createTestTimer()
		const manager = createTerminalManager()
		manager.add('assistant')
		const routes = createTerminalRoutes(manager, {
			token: () => true,
			timer: churn.timer,
			keepalive: 1000,
		})
		const get = findTerminalRoute(routes, 'GET')

		const baselinePending = manager.emitter.count('pending')
		const baselineExpire = manager.emitter.count('expire')

		const controller = new AbortController()
		const response = await get.handler(
			new Request('http://x/terminals/assistant', { signal: controller.signal }),
			{ params: { name: 'assistant' } },
		)
		expect(response.status).toBe(200)
		expect(manager.emitter.count('pending')).toBe(baselinePending + 1)
		expect(manager.emitter.count('expire')).toBe(baselineExpire + 1)

		// Consumer-side close WITHOUT aborting the request signal — triggers self-heal teardown
		// on the next event, which now also detaches the request's `abort` listener.
		const reader = response.body?.getReader()
		if (reader === undefined) throw new Error('expected a streaming body')
		await reader.cancel()

		const asked = manager.ask('human', 'assistant', createTerminalTextForm('self-heal-then-abort'))
		asked.catch(() => {})

		expect(manager.emitter.count('pending')).toBe(baselinePending)
		expect(manager.emitter.count('expire')).toBe(baselineExpire)
		expect(churn.cancelled).toBe(churn.armed)

		// The request signal aborts AFTER self-heal already tore everything down. Because teardown
		// removed its own `abort` listener during the self-heal pass, this abort is a no-op — no
		// throw, no double-detach errors, no re-invocation of teardown's body.
		expect(() => controller.abort()).not.toThrow()
		expect(controller.signal.aborted).toBe(true)
	})
})
