import { createAgentFunction, isAgentFunction, isWorkflowLineage } from '@src/core'
import { createAgent } from '@orkestrel/agent'
import { describe, expect, it } from 'vitest'
import { ScriptedProvider } from '../../setup.js'

// tests/src/core/validators.test.ts — mirrors src/core/validators.ts. Every guard is driven with
// real values (AGENTS' no-mocks rule): live lineages and a live agent adapter.

describe('isWorkflowLineage — narrow to a strict alternating workflow/agent chain', () => {
	it('validates strict alternating unique nonempty tags beginning with workflow', () => {
		expect(isWorkflowLineage([])).toBe(true)
		expect(isWorkflowLineage(['workflow:root', 'agent:a', 'workflow:child'])).toBe(true)
		for (const invalid of [
			['agent:a'],
			['workflow:'],
			['workflow:a', 'workflow:b'],
			['workflow:a', 'agent:b', 'workflow:a'],
			['workflow:a', 'agent:b', 'agent:c'],
		]) {
			expect(isWorkflowLineage(invalid)).toBe(false)
		}
		const revoked = Proxy.revocable<readonly string[]>(['workflow:root'], {})
		revoked.revoke()
		expect(isWorkflowLineage(revoked.proxy)).toBe(false)
	})
})

describe('isAgentFunction — narrow to a minted agent adapter', () => {
	it('recognizes only frozen agent adapters carrying frozen valid metadata', () => {
		const fn = createAgentFunction(createAgent(new ScriptedProvider([{ content: 'ok' }])))
		expect(isAgentFunction(fn)).toBe(true)
		expect(isAgentFunction(() => 'opaque')).toBe(false)
		expect(
			isAgentFunction(
				Object.freeze(
					Object.assign(() => 'spoof', {
						category: 'agent',
						lineage: ['agent:wrong'],
					}),
				),
			),
		).toBe(false)
		const revoked = Proxy.revocable(() => 'revoked', {})
		revoked.revoke()
		expect(isAgentFunction(revoked.proxy)).toBe(false)
	})
})
