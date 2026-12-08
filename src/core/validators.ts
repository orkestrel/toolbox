import type { AgentFunction, WorkflowLineage } from './types.js'
import { attempt, isArray, isFunction, isString } from '@orkestrel/contract'

// Toolbox guards — the total `(value: unknown) => value is T` narrows this package applies at its
// untrusted boundaries: an authored lineage and a frozen agent adapter.

/**
 * Narrows an unknown value to a valid alternating workflow lineage.
 *
 * @param value - The value to inspect
 * @returns True if `value` is a unique, nonempty-tagged workflow/agent chain; false otherwise
 */
export function isWorkflowLineage(value: unknown): value is WorkflowLineage {
	const inspected = attempt(() => {
		if (!isArray(value)) return false
		const seen = new Set<string>()
		for (const [index, tag] of value.entries()) {
			if (!isString(tag)) return false
			const prefix = index % 2 === 0 ? 'workflow:' : 'agent:'
			if (!tag.startsWith(prefix) || tag.length === prefix.length || seen.has(tag)) return false
			seen.add(tag)
		}
		return true
	})
	return inspected.success && inspected.value
}

/**
 * Narrows an unknown callable to Toolbox's frozen contextual agent adapter metadata.
 *
 * @param value - The value to inspect
 * @returns True if it is a frozen {@link AgentFunction} with a frozen valid lineage; false otherwise
 */
export function isAgentFunction(value: unknown): value is AgentFunction {
	const inspected = attempt(() => {
		if (!isFunction(value) || !Object.isFrozen(value)) return false
		const category = Reflect.getOwnPropertyDescriptor(value, 'category')
		const lineage = Reflect.getOwnPropertyDescriptor(value, 'lineage')
		return (
			category?.value === 'agent' &&
			lineage !== undefined &&
			'value' in lineage &&
			Object.isFrozen(lineage.value) &&
			isWorkflowLineage(lineage.value)
		)
	})
	return inspected.success && inspected.value
}
