import { isTerminalKeepalive } from '@src/server'
import { describe, expect, it } from 'vitest'

// tests/src/server/validators.test.ts — mirrors src/server/validators.ts.

describe('isTerminalKeepalive', () => {
	it('admits a positive finite number, a fraction included', () => {
		for (const value of [1, 0.5, 15_000, Number.MAX_VALUE, Number.MIN_VALUE]) {
			expect(isTerminalKeepalive(value)).toBe(true)
		}
	})

	it('refuses zero, a negative, NaN, and an infinity', () => {
		for (const value of [
			0,
			-0,
			-1,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			Number.NEGATIVE_INFINITY,
		]) {
			expect(isTerminalKeepalive(value)).toBe(false)
		}
	})

	it('refuses a value that is not a number', () => {
		for (const value of ['1000', null, undefined, {}, [], true, 10n]) {
			expect(isTerminalKeepalive(value)).toBe(false)
		}
	})
})
