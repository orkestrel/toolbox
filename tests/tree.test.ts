import * as tla from 'tla'
import {
	appendMatrixConflict,
	buildMatrixSubjects,
	collectMatrixOwed,
	dropMatrixRow,
	executeScenarios,
	filterMatrixRows,
	renderMatrixFindings,
	renderMatrixOwed,
	renderTLAFindings,
	replaceMatrixOutcome,
	replaceMatrixRow,
	replaceMatrixWhy,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import {
	listMatrices,
	listTLASpecs,
	readMatrices,
	readTLASpec,
	scanTLA,
	scanTLACitations,
} from '@orkestrel/test/server'
import { describe, expect, it } from 'vitest'
import {
	collectDatabaseDispatchCases,
	collectWorkflowLineageCases,
	collectWorkspaceDispatchCases,
	DATABASE_DISPATCH_AXES,
	DATABASE_DISPATCH_SPOKEN_RULES,
	WORKFLOW_LINEAGE_AXES,
	WORKFLOW_LINEAGE_SPOKEN_RULES,
	WORKSPACE_DISPATCH_AXES,
	WORKSPACE_DISPATCH_SPOKEN_RULES,
} from './setup.js'
import {
	buildTerminalConnectionScenarios,
	collectTerminalConnectionCases,
	createTerminalConnectionContext,
	MATRICES_DIRECTORY,
	readToolboxMatrix,
	TERMINAL_CONNECTION_EVENTS,
	TERMINAL_CONNECTION_SPOKEN_RULES,
	TERMINAL_CONNECTION_STATES,
	TLA_CASES,
	TLA_DIRECTORY,
	WORKSPACE_ROOT,
} from './setupServer.js'

const TERMINAL_MATRIX = readToolboxMatrix('terminal-connection')
const WORKSPACE_MATRIX = readToolboxMatrix('workspace-dispatch')
const DATABASE_MATRIX = readToolboxMatrix('database-dispatch')
const WORKFLOW_MATRIX = readToolboxMatrix('workflow-lineage')

describe('tracked decision and transition matrices', () => {
	it('discovers all four tracked matrices with zero structural or owed findings', () => {
		const names = listMatrices(MATRICES_DIRECTORY)
		const loaded = readMatrices(MATRICES_DIRECTORY)

		expect([...names].toSorted()).toEqual([
			'database-dispatch',
			'terminal-connection',
			'workflow-lineage',
			'workspace-dispatch',
		])
		expect(loaded).toHaveLength(4)
		for (const matrix of loaded) {
			expect(matrix.findings).toEqual([])
			expect(renderMatrixFindings(scanMatrix(matrix))).toBe('')
			expect(scanMatrix(matrix)).toEqual([])
		}
		expect(renderMatrixOwed(collectMatrixOwed(loaded))).toBe('')
		expect(collectMatrixOwed(loaded)).toEqual([])
	})
})

describe('terminal connection lifecycle matrix proofs', () => {
	it('proves completeness, determinism, reachability, terminal immutability, and spoken grounding', () => {
		const optionsRuled: Readonly<{
			readonly states: readonly string[]
			readonly events: readonly string[]
			readonly initial: readonly string[]
			readonly terminal: readonly string[]
			readonly time: 'ruled'
		}> = {
			states: [...TERMINAL_CONNECTION_STATES],
			events: [...TERMINAL_CONNECTION_EVENTS],
			initial: ['ready'],
			terminal: ['closed'],
			time: 'ruled',
		}
		const optionsToday: Readonly<{
			readonly states: readonly string[]
			readonly events: readonly string[]
			readonly initial: readonly string[]
			readonly terminal: readonly string[]
			readonly time: 'today'
		}> = {
			states: [...TERMINAL_CONNECTION_STATES],
			events: [...TERMINAL_CONNECTION_EVENTS],
			initial: ['ready'],
			terminal: ['closed'],
			time: 'today',
		}

		expect(renderMatrixFindings(scanMatrixTransitions(TERMINAL_MATRIX, optionsRuled))).toBe('')
		expect(renderMatrixFindings(scanMatrixTransitions(TERMINAL_MATRIX, optionsToday))).toBe('')
		expect(scanMatrixUnlisted(TERMINAL_MATRIX, 'from', [...TERMINAL_CONNECTION_STATES])).toEqual([])
		expect(scanMatrixUnlisted(TERMINAL_MATRIX, 'event', [...TERMINAL_CONNECTION_EVENTS])).toEqual(
			[],
		)
		expect(scanMatrixSpoken(TERMINAL_MATRIX, TERMINAL_CONNECTION_SPOKEN_RULES)).toEqual([])
	})

	it('reaches every rule row and verifies all 33 real TerminalConnection transitions live', async () => {
		const subjects = buildMatrixSubjects({
			from: TERMINAL_CONNECTION_STATES,
			event: TERMINAL_CONNECTION_EVENTS,
		})
		const cases = await collectTerminalConnectionCases()

		expect(cases).toHaveLength(33)
		expect(renderMatrixFindings(scanMatrixIdle(TERMINAL_MATRIX, subjects, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(TERMINAL_MATRIX, subjects, 'to', 'today'))).toBe(
			'',
		)
		expect(
			renderMatrixFindings(scanMatrixSilent(TERMINAL_MATRIX, subjects, 'outcome', 'today')),
		).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(TERMINAL_MATRIX, cases, 'today'))).toBe('')
		await expect(
			executeScenarios(buildTerminalConnectionScenarios(), createTerminalConnectionContext),
		).resolves.toBeUndefined()
	})

	it('catches planted transition, widening, conflict, unlisted, and prose-drift faults', () => {
		const transitionOptions = {
			states: [...TERMINAL_CONNECTION_STATES],
			events: [...TERMINAL_CONNECTION_EVENTS],
			initial: ['ready'],
			terminal: ['closed'],
		}
		const dropped = dropMatrixRow(TERMINAL_MATRIX, 'terminal-connection-1')
		const conflicted = appendMatrixConflict(TERMINAL_MATRIX, 'terminal-connection-5', 'to', 'ready')
		const unlisted = replaceMatrixOutcome(TERMINAL_MATRIX, 'terminal-connection-1', 'to', 'ghost')
		const widened = replaceMatrixRow(TERMINAL_MATRIX, 'terminal-connection-1', (row) => ({
			...row,
			checks: [],
		}))
		const ungrounded = replaceMatrixRow(TERMINAL_MATRIX, 'terminal-connection-1', (row) => ({
			...row,
			checks: row.checks.filter((check) => check.field !== 'from'),
		}))

		expect(scanMatrixTransitions(dropped, transitionOptions).length).toBeGreaterThan(0)
		expect(scanMatrixTransitions(conflicted, transitionOptions).length).toBeGreaterThan(0)
		expect(scanMatrixTransitions(unlisted, transitionOptions).length).toBeGreaterThan(0)
		expect(scanMatrixTransitions(widened, transitionOptions).length).toBeGreaterThan(0)
		expect(scanMatrixSpoken(ungrounded, TERMINAL_CONNECTION_SPOKEN_RULES).length).toBeGreaterThan(0)
	})
})

describe('workspace dispatch matrix proofs', () => {
	it('covers all workspace dispatch axes and verifies every live case without idle or silent cells', async () => {
		const cases = await collectWorkspaceDispatchCases()
		const subjects = cases.map((entry) => entry.subject)

		expect(WORKSPACE_MATRIX.rows).toHaveLength(20)
		expect(scanMatrixUnlisted(WORKSPACE_MATRIX, 'caller', WORKSPACE_DISPATCH_AXES.caller)).toEqual(
			[],
		)
		expect(scanMatrixUnlisted(WORKSPACE_MATRIX, 'active', WORKSPACE_DISPATCH_AXES.active)).toEqual(
			[],
		)
		expect(scanMatrixUnlisted(WORKSPACE_MATRIX, 'path', WORKSPACE_DISPATCH_AXES.path)).toEqual([])
		expect(
			scanMatrixUnlisted(WORKSPACE_MATRIX, 'operation', WORKSPACE_DISPATCH_AXES.operation),
		).toEqual([])
		expect(scanMatrixSpoken(WORKSPACE_MATRIX, WORKSPACE_DISPATCH_SPOKEN_RULES)).toEqual([])
		expect(renderMatrixFindings(scanMatrixIdle(WORKSPACE_MATRIX, subjects, 'today'))).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(WORKSPACE_MATRIX, subjects, 'admitted', 'today')),
		).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(WORKSPACE_MATRIX, subjects, 'behavior', 'today')),
		).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(WORKSPACE_MATRIX, subjects, 'error', 'today')),
		).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(WORKSPACE_MATRIX, cases, 'today'))).toBe('')
	})

	it('detects planted negative faults on the workspace dispatch matrix', async () => {
		const cases = await collectWorkspaceDispatchCases()
		const filtered = filterMatrixRows(WORKSPACE_MATRIX, (row) => row.id !== 'workspace-dispatch-17')
		const wrongBehavior = replaceMatrixOutcome(
			WORKSPACE_MATRIX,
			'workspace-dispatch-17',
			'behavior',
			'mutates',
		)
		const conflicted = appendMatrixConflict(
			WORKSPACE_MATRIX,
			'workspace-dispatch-4',
			'behavior',
			'empty',
		)
		const badWhy = replaceMatrixWhy(
			WORKSPACE_MATRIX,
			'workspace-dispatch-1',
			'A malformedCaller rejects an unlisted path.',
		)

		expect(
			scanMatrixSilent(
				filtered,
				cases.map((entry) => entry.subject),
				'behavior',
				'today',
			).length,
		).toBeGreaterThan(0)
		expect(scanMatrixCases(filtered, cases, 'today').length).toBeGreaterThan(0)
		expect(scanMatrixCases(wrongBehavior, cases, 'today').length).toBeGreaterThan(0)
		expect(scanMatrixCases(conflicted, cases, 'today').length).toBeGreaterThan(0)
		expect(scanMatrixSpoken(badWhy, WORKSPACE_DISPATCH_SPOKEN_RULES).length).toBeGreaterThan(0)
	})
})

describe('database dispatch matrix proofs', () => {
	it('covers all database dispatch axes and verifies every live case without idle or silent cells', async () => {
		const subjects = buildMatrixSubjects(DATABASE_DISPATCH_AXES)
		const cases = await collectDatabaseDispatchCases()

		expect(DATABASE_MATRIX.rows).toHaveLength(14)
		expect(
			scanMatrixUnlisted(DATABASE_MATRIX, 'readonly', DATABASE_DISPATCH_AXES.readonly),
		).toEqual([])
		expect(
			scanMatrixUnlisted(DATABASE_MATRIX, 'operation', DATABASE_DISPATCH_AXES.operation),
		).toEqual([])
		expect(
			scanMatrixUnlisted(DATABASE_MATRIX, 'location', DATABASE_DISPATCH_AXES.location),
		).toEqual([])
		expect(scanMatrixUnlisted(DATABASE_MATRIX, 'driver', DATABASE_DISPATCH_AXES.driver)).toEqual([])
		expect(scanMatrixSpoken(DATABASE_MATRIX, DATABASE_DISPATCH_SPOKEN_RULES)).toEqual([])
		expect(renderMatrixFindings(scanMatrixIdle(DATABASE_MATRIX, subjects, 'today'))).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(DATABASE_MATRIX, subjects, 'admitted', 'today')),
		).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(DATABASE_MATRIX, subjects, 'outcome', 'today')),
		).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(DATABASE_MATRIX, subjects, 'error', 'today')),
		).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(DATABASE_MATRIX, cases, 'today'))).toBe('')
	})

	it('detects planted negative faults on the database dispatch matrix', async () => {
		const cases = await collectDatabaseDispatchCases()
		const dropped = dropMatrixRow(DATABASE_MATRIX, 'database-dispatch-9')
		const wrongOutcome = replaceMatrixOutcome(
			DATABASE_MATRIX,
			'database-dispatch-7',
			'outcome',
			'executes',
		)
		const badWhy = replaceMatrixWhy(
			DATABASE_MATRIX,
			'database-dispatch-5',
			'When readonly is on, a cached read executes.',
		)

		expect(scanMatrixCases(dropped, cases, 'today').length).toBeGreaterThan(0)
		expect(scanMatrixCases(wrongOutcome, cases, 'today').length).toBeGreaterThan(0)
		expect(scanMatrixSpoken(badWhy, DATABASE_DISPATCH_SPOKEN_RULES).length).toBeGreaterThan(0)
	})
})

describe('workflow lineage matrix proofs', () => {
	it('covers all workflow lineage axes and verifies every live case without idle or silent cells', async () => {
		const cases = await collectWorkflowLineageCases()
		const subjects = cases.map((entry) => entry.subject)

		expect(WORKFLOW_MATRIX.rows).toHaveLength(5)
		expect(scanMatrixUnlisted(WORKFLOW_MATRIX, 'form', WORKFLOW_LINEAGE_AXES.form)).toEqual([])
		expect(
			scanMatrixUnlisted(WORKFLOW_MATRIX, 'soundness', WORKFLOW_LINEAGE_AXES.soundness),
		).toEqual([])
		expect(scanMatrixUnlisted(WORKFLOW_MATRIX, 'cycle', WORKFLOW_LINEAGE_AXES.cycle)).toEqual([])
		expect(scanMatrixUnlisted(WORKFLOW_MATRIX, 'depth', WORKFLOW_LINEAGE_AXES.depth)).toEqual([])
		expect(scanMatrixSpoken(WORKFLOW_MATRIX, WORKFLOW_LINEAGE_SPOKEN_RULES)).toEqual([])
		expect(renderMatrixFindings(scanMatrixIdle(WORKFLOW_MATRIX, subjects, 'today'))).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(WORKFLOW_MATRIX, subjects, 'admitted', 'today')),
		).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(WORKFLOW_MATRIX, subjects, 'outcome', 'today')),
		).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(WORKFLOW_MATRIX, subjects, 'error', 'today')),
		).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(WORKFLOW_MATRIX, cases, 'today'))).toBe('')
	})

	it('detects planted negative faults on the workflow lineage matrix', async () => {
		const cases = await collectWorkflowLineageCases()
		const dropped = dropMatrixRow(WORKFLOW_MATRIX, 'workflow-lineage-3')
		const wrongError = replaceMatrixOutcome(WORKFLOW_MATRIX, 'workflow-lineage-2', 'error', 'DEPTH')
		const badWhy = replaceMatrixWhy(
			WORKFLOW_MATRIX,
			'workflow-lineage-1',
			'A malformed call with an ancestor cycle rejects at arguments.',
		)

		expect(scanMatrixCases(dropped, cases, 'today').length).toBeGreaterThan(0)
		expect(scanMatrixCases(wrongError, cases, 'today').length).toBeGreaterThan(0)
		expect(scanMatrixSpoken(badWhy, WORKFLOW_LINEAGE_SPOKEN_RULES).length).toBeGreaterThan(0)
	})
})

describe('TLA-ts concurrency models', () => {
	it('covers every fixture file under tests/fixtures/tla', () => {
		expect(listTLASpecs(TLA_DIRECTORY)).toStrictEqual(
			TLA_CASES.map((entry) => entry.name).toSorted((left, right) =>
				left.localeCompare(right, 'en'),
			),
		)
	})

	it.for(TLA_CASES)(
		'model-checks $name and fails every planted control',
		{ timeout: 60_000 },
		async (entry) => {
			const source = readTLASpec(TLA_DIRECTORY, entry.name)
			expect(renderTLAFindings(scanTLACitations(WORKSPACE_ROOT, entry, source))).toBe('')
			const result = await scanTLA(tla, entry, source)
			expect(renderTLAFindings(result.findings)).toBe('')
			expect(result.distinct).toBeGreaterThan(0)
		},
	)
})
