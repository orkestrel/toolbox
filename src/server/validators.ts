import { isFiniteNumber } from '@orkestrel/contract'

// Toolbox server guards — the total `(value: unknown) => value is T` narrows the terminal classes
// apply to their options.

/**
 * Narrows an unknown value to a terminal keepalive interval, a positive finite number of
 * milliseconds.
 *
 * @param value - The value to inspect
 * @returns True if `value` is a finite number greater than zero; false otherwise
 *
 * @example
 * ```ts
 * import { isTerminalKeepalive } from '@orkestrel/toolbox/server'
 *
 * isTerminalKeepalive(15_000) // true
 * isTerminalKeepalive(0) // false
 * isTerminalKeepalive(Number.NaN) // false
 * ```
 */
export function isTerminalKeepalive(value: unknown): value is number {
	return isFiniteNumber(value) && value > 0
}
