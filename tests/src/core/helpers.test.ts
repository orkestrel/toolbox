import type { AuditFault, ContractInterface } from '@orkestrel/contract'
import {
	createContract,
	FAULT_TEXT_LIMIT,
	integerShape,
	literalShape,
	numberShape,
	objectShape,
	optionalShape,
	stringShape,
	unionShape,
} from '@orkestrel/contract'
import { captureError, createRecorder } from '@orkestrel/test'
import { isToolError } from '@orkestrel/tool'
import { createWorkspaceManager } from '@orkestrel/workspace'
import type { QueryInput } from '@orkestrel/database'
import type { WorkflowDraft, WorkflowSteps } from '@src/core'
import type {
	LifecycleStatus,
	TaskResult,
	WorkflowDefinition,
	WorkflowResult,
} from '@orkestrel/workflow'
import {
	tagAgent,
	ToolboxError,
	buildArgumentRefusal,
	buildOptionRefusal,
	describeDefinitionMismatch,
	describeDefinitionRefusal,
	limitRefusal,
	renderCandidates,
	readToolCaller,
	requireListedPath,
	requireToolCall,
	requireToolWorkspace,
	resolveToolWorkspace,
	resolveBound,
	clampQuery,
	completeDraft,
	resolveWorkflowTarget,
	createWorkflowDraftContract,
	workflowStepsShape,
	completePhaseDraft,
	completeTaskDraft,
	deriveWorkflowDepth,
	extendLineage,
	normalizeLineage,
	normalizeQuery,
	inferDatabaseCode,
	expandInclude,
	expandSteps,
	isToolboxError,
	inferRelationCode,
	resolveLimit,
	resolveRelationModel,
	inferTerminalCode,
	tagWorkflow,
	summarizeWorkflow,
} from '@src/core'
import { TerminalError } from '@orkestrel/terminal'
import {
	buildPhaseContext,
	buildTaskContext,
	buildWorkflowContext,
	createWorkflow,
	workflowDefinitionContract,
} from '@orkestrel/workflow'
import { DatabaseError } from '@orkestrel/database'
import { RelationError } from '@orkestrel/relation'
import { describe, expect, it } from 'vitest'
import {
	buildInheritedCallers,
	buildRelationManager,
	buildShiftingCaller,
	buildUnreadableCallers,
	CallerInstance,
} from '../../setup.js'

// tests/src/core/helpers.test.ts — mirrors src/core/helpers.ts. Pure, deterministic
// synthesis (AGENTS' no-mocks rule: real inputs, no mocks): the ancestry tag namespacing, the
// workflow-tool run summary, and the draft-completion / flat-steps-expansion pipeline
// that turns the tool's LENIENT authoring surfaces into a strict WorkflowDefinition
// (`@orkestrel/workflow`).

describe('ancestry tags — tagWorkflow / tagAgent (depth/cycle chain identifiers)', () => {
	it('namespaces a workflow id and an agent name distinctly (no collision)', () => {
		expect(tagWorkflow('x')).toBe('workflow:x')
		expect(tagAgent('x')).toBe('agent:x')
		expect(tagWorkflow('x')).not.toBe(tagAgent('x'))
	})

	it('is a pure function of its input id/name', () => {
		expect(tagWorkflow('release')).toBe('workflow:release')
		expect(tagAgent('reviewer')).toBe('agent:reviewer')
	})
})

describe('workflow lineage helpers', () => {
	it('copies and freezes construction and extension without aliasing caller arrays', () => {
		const source = ['workflow:root']
		const root = normalizeLineage(source)
		source.push('agent:later')
		const nested = extendLineage(root, 'agent:a')
		expect(root).toEqual(['workflow:root'])
		expect(nested).toEqual(['workflow:root', 'agent:a'])
		expect(Object.isFrozen(root)).toBe(true)
		expect(Object.isFrozen(nested)).toBe(true)
	})

	it('throws TOOL for malformed configured chains', () => {
		for (const lineage of [
			['agent:a'],
			['workflow:a', 'workflow:b'],
			['workflow:a', 'agent:b', 'workflow:a'],
		]) {
			const error = captureError(() => normalizeLineage(lineage))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		}
	})

	it('derives uniform zero-based workflow depth', () => {
		expect(deriveWorkflowDepth([])).toBe(0)
		expect(deriveWorkflowDepth(['workflow:root'])).toBe(0)
		expect(deriveWorkflowDepth(['workflow:root', 'agent:a', 'workflow:child'])).toBe(1)
		expect(
			deriveWorkflowDepth([
				'workflow:root',
				'agent:a',
				'workflow:child',
				'agent:b',
				'workflow:leaf',
			]),
		).toBe(2)
	})
})

describe('summarizeWorkflow — WorkflowResult → the plain handler summary', () => {
	it('summarizes a run as the terminal status + the result count', () => {
		const workflowContext = buildWorkflowContext({ id: 'wf-1', name: 'WF' })
		const phaseContext = buildPhaseContext(workflowContext, { id: 'p', name: 'P' })
		const statuses: readonly LifecycleStatus[] = ['completed', 'failed']
		const results: readonly TaskResult[] = statuses.map((status, index) => ({
			task: buildTaskContext(phaseContext, { id: `t${index}`, name: `t${index}` }),
			phase: phaseContext,
			workflow: workflowContext,
			status,
			timestamp: 0,
		}))
		const result: WorkflowResult = {
			workflow: createWorkflow({ id: 'wf-1', name: 'WF', phases: [] }),
			status: 'completed',
			results,
			durable: true,
			fault: {
				checkpoint: 'settlement',
				message: 'temporary refusal',
			},
		}
		expect(summarizeWorkflow(result)).toEqual({
			status: 'completed',
			count: 2,
			durable: true,
			fault: {
				checkpoint: 'settlement',
				message: 'temporary refusal',
			},
		})
	})

	it('summarizes an empty result list to count 0', () => {
		const result: WorkflowResult = {
			workflow: createWorkflow({ id: 'wf-2', name: 'WF2', phases: [] }),
			status: 'completed',
			results: [],
		}
		expect(summarizeWorkflow(result)).toEqual({ status: 'completed', count: 0 })
	})
})

describe('completeDraft — synthesize omitted ids/names into a strict definition', () => {
	it('fills EVERY missing id positionally + defaults each name to its (resolved) id', () => {
		const draft: WorkflowDraft = {
			phases: [{ tasks: [{ behavior: 'a' }, { behavior: 'b' }] }, { tasks: [{ behavior: 'c' }] }],
		}
		const definition = completeDraft(draft)
		expect(workflowDefinitionContract.is(definition)).toBe(true)
		expect(definition.id).toBe('wf')
		expect(definition.name).toBe('wf')
		expect(definition.phases.map((phase) => phase.id)).toEqual(['phase-0', 'phase-1'])
		expect(definition.phases[0]?.name).toBe('phase-0')
		expect(definition.phases[0]?.tasks.map((task) => task.id)).toEqual([
			'phase-0-task-0',
			'phase-0-task-1',
		])
		expect(definition.phases[0]?.tasks[0]?.name).toBe('phase-0-task-0')
		expect(definition.phases[1]?.tasks[0]?.id).toBe('phase-1-task-0')
		expect(definition.phases[0]?.tasks[0]?.behavior).toBe('a')
		expect(definition.phases[1]?.tasks[0]?.behavior).toBe('c')
	})

	it('preserves a provided id/name verbatim and nests synthesized task ids under a provided phase id', () => {
		const definition = completeDraft({
			id: 'mine',
			phases: [{ id: 'p', name: 'Phase', tasks: [{ name: 'T', behavior: 'f' }] }],
		})
		expect(definition.id).toBe('mine')
		expect(definition.name).toBe('mine')
		expect(definition.phases[0]?.id).toBe('p')
		expect(definition.phases[0]?.name).toBe('Phase')
		expect(definition.phases[0]?.tasks[0]?.id).toBe('p-task-0')
		expect(definition.phases[0]?.tasks[0]?.name).toBe('T')
	})

	it('carries over description / concurrency / bail / retries / timeout unchanged', () => {
		const definition = completeDraft({
			description: 'desc',
			bail: true,
			phases: [
				{
					description: 'pd',
					concurrency: 3,
					bail: false,
					tasks: [{ behavior: 'x', retries: 2, timeout: 500, description: 'leaf' }],
				},
			],
		})
		expect(definition.description).toBe('desc')
		expect(definition.bail).toBe(true)
		expect(definition.phases[0]?.description).toBe('pd')
		expect(definition.phases[0]?.concurrency).toBe(3)
		expect(definition.phases[0]?.bail).toBe(false)
		expect(definition.phases[0]?.tasks[0]?.retries).toBe(2)
		expect(definition.phases[0]?.tasks[0]?.timeout).toBe(500)
		expect(definition.phases[0]?.tasks[0]?.description).toBe('leaf')
	})

	it('omits behavior/retries/timeout when the draft task declares none (no undefined keys)', () => {
		const definition = completeDraft({ phases: [{ tasks: [{}] }] })
		const task = definition.phases[0]?.tasks[0]
		expect(task && 'behavior' in task).toBe(false)
		expect(task && 'retries' in task).toBe(false)
		expect(task && 'timeout' in task).toBe(false)
	})

	it('is deterministic — the same draft always yields the same definition', () => {
		const draft: WorkflowDraft = { phases: [{ tasks: [{ behavior: 'x' }] }] }
		expect(completeDraft(draft)).toEqual(completeDraft(draft))
	})

	it('completes an empty-phases draft to a valid definition with no phases', () => {
		const definition = completeDraft({ phases: [] })
		expect(workflowDefinitionContract.is(definition)).toBe(true)
		expect(definition.phases).toEqual([])
	})

	it('synthesizes phase and task ids at their positional index', () => {
		expect(completePhaseDraft({ tasks: [] }, 2).id).toBe('phase-2')
		expect(completeTaskDraft({ behavior: 't' }, 'phase-2', 5).id).toBe('phase-2-task-5')
	})

	it('preserves a provided phase id/name and its concurrency/bail', () => {
		const phase = completePhaseDraft(
			{ id: 'custom', name: 'Custom', tasks: [], concurrency: 4, bail: true },
			0,
		)
		expect(phase.id).toBe('custom')
		expect(phase.name).toBe('Custom')
		expect(phase.concurrency).toBe(4)
		expect(phase.bail).toBe(true)
	})

	it('preserves a provided task id/name', () => {
		const task = completeTaskDraft({ id: 'fixed', name: 'Fixed', behavior: 'f' }, 'phase-0', 0)
		expect(task.id).toBe('fixed')
		expect(task.name).toBe('Fixed')
	})
})

describe('expandSteps — flatten a steps blob into a one-task-phase-per-step definition', () => {
	it('maps each step to a one-task phase IN ORDER (a step`s name becomes the task`s behavior)', () => {
		const flat: WorkflowSteps = {
			name: 'pipeline',
			steps: [{ name: 'fetch' }, { name: 'scan' }, { name: 'audit' }],
		}
		const definition = expandSteps(flat)
		expect(workflowDefinitionContract.is(definition)).toBe(true)
		expect(definition.id).toBe('pipeline')
		expect(definition.name).toBe('pipeline')
		expect(definition.phases).toHaveLength(3)
		expect(definition.phases.map((phase) => phase.tasks.length)).toEqual([1, 1, 1])
		expect(definition.phases.map((phase) => phase.id)).toEqual(['phase-0', 'phase-1', 'phase-2'])
		expect(definition.phases[0]?.tasks[0]?.id).toBe('phase-0-task-0')
		expect(definition.phases[0]?.tasks[0]?.behavior).toBe('fetch')
		expect(definition.phases[1]?.tasks[0]?.behavior).toBe('scan')
		expect(definition.phases[2]?.tasks[0]?.behavior).toBe('audit')
	})

	it('defaults the workflow id (and name) when no name is supplied', () => {
		const definition = expandSteps({ steps: [{ name: 'only' }] })
		expect(definition.id).toBe('wf')
		expect(definition.name).toBe('wf')
	})

	it('expands an empty steps list to a valid, phase-less definition', () => {
		const definition: WorkflowDefinition = expandSteps({ steps: [] })
		expect(workflowDefinitionContract.is(definition)).toBe(true)
		expect(definition.phases).toEqual([])
	})
})

describe('inferTerminalCode — classify a caught error into a ToolboxErrorCode', () => {
	it('maps DEADLOCK and EXPIRE to their own code', () => {
		expect(inferTerminalCode(new TerminalError('DEADLOCK', 'cycle'))).toBe('DEADLOCK')
		expect(inferTerminalCode(new TerminalError('EXPIRE', 'timed out'))).toBe('EXPIRE')
	})

	it('maps every other TerminalErrorCode to the generic TOOL code', () => {
		expect(inferTerminalCode(new TerminalError('TARGET', 'unknown terminal'))).toBe('TOOL')
		expect(inferTerminalCode(new TerminalError('CANCEL', 'aborted'))).toBe('TOOL')
		expect(inferTerminalCode(new TerminalError('DRIVER', 'io failure'))).toBe('TOOL')
	})

	it('returns undefined for a non-TerminalError value', () => {
		expect(inferTerminalCode(new Error('plain'))).toBeUndefined()
		expect(inferTerminalCode('nope')).toBeUndefined()
		expect(inferTerminalCode(undefined)).toBeUndefined()
	})
})

describe('inferDatabaseCode / inferRelationCode — classify a caught error into its granular code', () => {
	it('maps a real DatabaseError to its code in inferDatabaseCode', () => {
		expect(inferDatabaseCode(new DatabaseError('NOT_FOUND', 'missing row'))).toBe('NOT_FOUND')
		expect(inferDatabaseCode(new DatabaseError('CONFLICT', 'dup'))).toBe('CONFLICT')
	})

	it('returns undefined in inferDatabaseCode for a non-DatabaseError value', () => {
		expect(inferDatabaseCode(new Error('plain'))).toBeUndefined()
		expect(inferDatabaseCode(undefined)).toBeUndefined()
		expect(inferDatabaseCode('nope')).toBeUndefined()
	})

	it('maps a real RelationError to its code in inferRelationCode', () => {
		expect(inferRelationCode(new RelationError('INVALID', 'bad include'))).toBe('INVALID')
		expect(inferRelationCode(new RelationError('UNKNOWN_RELATION', 'missing'))).toBe(
			'UNKNOWN_RELATION',
		)
	})

	it('returns undefined in inferRelationCode for a non-RelationError value', () => {
		expect(inferRelationCode(new Error('plain'))).toBeUndefined()
		expect(inferRelationCode(undefined)).toBeUndefined()
		expect(inferRelationCode('nope')).toBeUndefined()
	})
})

describe('resolveLimit — pick the effective row limit from a request and a cap', () => {
	it('resolves an omitted request to the cap', () => {
		expect(resolveLimit(undefined, 100)).toBe(100)
	})

	it('honors a request below the cap', () => {
		expect(resolveLimit(10, 100)).toBe(10)
	})

	it('clamps a request above the cap down to the cap', () => {
		expect(resolveLimit(500, 100)).toBe(100)
	})

	it('floors a negative request at 0', () => {
		expect(resolveLimit(-1, 100)).toBe(0)
	})

	it('floors a negative cap at 0', () => {
		expect(resolveLimit(undefined, -1)).toBe(0)
		expect(resolveLimit(10, -1)).toBe(0)
	})
})

describe('clampQuery — clamp a records call to a row cap + build the probe query', () => {
	it('caps an undefined query at the given cap with a probe of cap+1', () => {
		const { query, limit } = clampQuery(undefined, 100)
		expect(limit).toBe(100)
		expect(query.limit).toBe(101)
	})

	it('honors a requested limit below the cap (probe = requested+1)', () => {
		const { query, limit } = clampQuery({ limit: 10 }, 100)
		expect(limit).toBe(10)
		expect(query.limit).toBe(11)
	})

	it('clamps a requested limit above the cap down to the cap', () => {
		const { query, limit } = clampQuery({ limit: 500 }, 100)
		expect(limit).toBe(100)
		expect(query.limit).toBe(101)
	})

	it('floors a limit of 0 at 0 (probe requests exactly 1 row)', () => {
		const { query, limit } = clampQuery({ limit: 0 }, 100)
		expect(limit).toBe(0)
		expect(query.limit).toBe(1)
	})

	it('preserves conditions / order / offset unchanged', () => {
		const input: QueryInput = {
			conditions: [{ column: 'x', operator: 'equals', values: [1], connector: 'and' }],
			order: [{ column: 'x', direction: 'ascending' }],
			offset: 5,
			limit: 10,
		}
		const { query } = clampQuery(input, 100)
		expect(query.conditions).toEqual(input.conditions)
		expect(query.order).toEqual(input.order)
		expect(query.offset).toBe(5)
	})
})

describe('normalizeQuery — normalize a parsed wire query into a live QueryInput', () => {
	it('returns undefined when the input is undefined', () => {
		expect(normalizeQuery(undefined)).toBeUndefined()
	})

	it('defaults an omitted condition connector to "and", preserving an explicit one', () => {
		const result = normalizeQuery({
			conditions: [
				{ column: 'a', operator: 'equals', values: [1] },
				{ column: 'b', operator: 'equals', values: [2], connector: 'or' },
			],
		})
		expect(result?.conditions).toEqual([
			{ column: 'a', operator: 'equals', values: [1], connector: 'and' },
			{ column: 'b', operator: 'equals', values: [2], connector: 'or' },
		])
	})

	it('passes order / limit / offset through unchanged, omitting fields not supplied', () => {
		const result = normalizeQuery({
			order: [{ column: 'a', direction: 'descending' }],
			limit: 5,
			offset: 2,
		})
		expect(result).toEqual({
			order: [{ column: 'a', direction: 'descending' }],
			limit: 5,
			offset: 2,
		})
		expect('conditions' in (result ?? {})).toBe(false)
	})

	it('yields an empty result for an empty query object', () => {
		expect(normalizeQuery({})).toEqual({})
	})
})

describe('expandInclude — expand a flat dot-path include list into a nested Include tree', () => {
	it('turns a single-segment path into a bare true leaf', () => {
		expect(expandInclude(['contacts'], 3)).toEqual({ contacts: true })
	})

	it('nests a multi-segment path', () => {
		expect(expandInclude(['contacts.account'], 3)).toEqual({ contacts: { account: true } })
		expect(expandInclude(['a.b.c'], 3)).toEqual({ a: { b: { c: true } } })
	})

	it('merges sibling paths under a shared prefix', () => {
		expect(expandInclude(['contacts.account', 'contacts.notes'], 3)).toEqual({
			contacts: { account: true, notes: true },
		})
	})

	it('subsumes a shorter sibling bare true without overwriting the deeper chain', () => {
		expect(expandInclude(['contacts', 'contacts.account'], 3)).toEqual({
			contacts: { account: true },
		})
		expect(expandInclude(['contacts.account', 'contacts'], 3)).toEqual({
			contacts: { account: true },
		})
	})

	it('throws a typed TOOL ToolboxError when a path exceeds the depth cap', () => {
		expect(() => expandInclude(['a.b.c'], 2)).toThrow(ToolboxError)
		const caught = captureError(() => expandInclude(['a.b.c'], 2))
		expect(isToolboxError(caught) ? caught.code : undefined).toBe('TOOL')
	})

	it('throws a typed TOOL ToolboxError for an empty segment', () => {
		expect(() => expandInclude(['.a'], 3)).toThrow(ToolboxError)
		expect(() => expandInclude(['a..b'], 3)).toThrow(ToolboxError)
		expect(() => expandInclude(['a.'], 3)).toThrow(ToolboxError)
	})

	it('yields the empty Include for an undefined paths list', () => {
		expect(expandInclude(undefined, 3)).toEqual({})
	})

	it('yields the empty Include for an empty array', () => {
		expect(expandInclude([], 3)).toEqual({})
	})
})
describe('resolveWorkflowTarget', () => {
	it('keeps the wrapped definition and resolves both authored forms through real contracts', () => {
		const definition = completeDraft({ id: 'wrapped', phases: [{ tasks: [{}] }] })
		const steps: ContractInterface<WorkflowSteps> = createContract(workflowStepsShape)
		const draft = createWorkflowDraftContract()
		expect(resolveWorkflowTarget({}, definition, steps, draft)).toBe(definition)
		const flat = { steps: [{ name: 'compile' }] }
		expect(resolveWorkflowTarget(flat, definition, steps, draft)).toEqual(expandSteps(flat))
		const nested = { phases: [{ tasks: [{ behavior: 'compile' }] }] }
		expect(resolveWorkflowTarget(nested, definition, steps, draft)).toEqual(completeDraft(nested))
	})
	it('refuses a flat or draft input with the chosen form`s own faults', () => {
		const definition = completeDraft({ phases: [{ tasks: [{}] }] })
		const steps: ContractInterface<WorkflowSteps> = createContract(workflowStepsShape)
		const draft = createWorkflowDraftContract()
		const flat = captureError(() =>
			resolveWorkflowTarget({ steps: [{}] }, definition, steps, draft),
		)
		expect(isToolError(flat) ? flat.context?.faults : undefined).toMatchObject([
			{ reason: 'missing', path: ['steps', '0', 'name'] },
		])
		const nested = captureError(() =>
			resolveWorkflowTarget({ phases: false }, definition, steps, draft),
		)
		expect(isToolError(nested) ? nested.context?.faults : undefined).toMatchObject([
			{ reason: 'type', path: ['phases'] },
		])
	})

	it('routes a non-array steps to the flat form, not the draft form', () => {
		const definition = completeDraft({ phases: [{ tasks: [{}] }] })
		const steps: ContractInterface<WorkflowSteps> = createContract(workflowStepsShape)
		const draft = createWorkflowDraftContract()
		const error = captureError(() =>
			resolveWorkflowTarget({ steps: 'compile' }, definition, steps, draft),
		)
		expect(isToolError(error) ? error.context?.faults : undefined).toMatchObject([
			{ reason: 'type', path: ['steps'] },
		])
	})
})

describe('requireToolCall', () => {
	const contract = createContract(objectShape({ amount: numberShape() }))

	it('returns what parse returns, repairing a coercible leaf', () => {
		expect(requireToolCall(contract, { amount: 3 })).toEqual({ amount: 3 })
		expect(requireToolCall(contract, { amount: '3' })).toEqual({ amount: 3 })
	})

	it('refuses an undeclared key that parse alone would strip', () => {
		const error = captureError(() => requireToolCall(contract, { amount: 3, extra: 1 }))
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(isToolError(error) ? error.context?.faults : undefined).toEqual([
			{ reason: 'extra', path: ['extra'] },
		])
		expect(error instanceof Error ? error.message : '').toContain('extra: extra')
	})

	it('refuses arguments it cannot read, with no faults to carry', () => {
		const revoked = Proxy.revocable<Record<string, unknown>>({}, {})
		revoked.revoke()
		const error = captureError(() => requireToolCall(contract, revoked.proxy))
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(error instanceof Error ? error.message : '').toContain('could not be read')
	})
})

describe('buildArgumentRefusal', () => {
	const { schema } = createContract(
		unionShape(
			objectShape({
				operation: literalShape(['read']),
				path: stringShape(),
				limit: optionalShape(integerShape({ min: 1 })),
			}),
			objectShape({ operation: literalShape(['list']) }),
		),
	)

	it('reports the faults as given for a schema that is no operation union', () => {
		const flat = createContract(objectShape({ amount: numberShape() }))
		const faults = flat.audit({ extra: 1 })
		const error = buildArgumentRefusal(flat.schema, { extra: 1 }, faults)
		expect(error.context?.faults).toEqual(faults)
		expect(error.message).toContain('amount: missing')
	})

	it('names the required and optional keys of the operation the call selects', () => {
		const error = buildArgumentRefusal(schema, { operation: 'read' }, [])
		expect(error.code).toBe('ARGUMENTS')
		expect(error.message).toContain('path: missing; expected string')
		expect(error.context?.faults).toMatchObject([{ reason: 'missing', path: ['path'] }])
	})

	it('says an operation with no fields takes no other key', () => {
		const error = buildArgumentRefusal(schema, { operation: 'list', depth: 1 }, [])
		expect(error.message).toContain('depth: extra')
	})

	it('keeps the alternatives for an unknown or missing operation and a non-record', () => {
		for (const value of [{ operation: 'nope' }, {}, 'read', null]) {
			const error = buildArgumentRefusal(schema, value, [])
			expect(error.message).toContain('variant')
			expect(error.message).toContain('"read"')
			expect(error.message).toContain('"list"')
			expect(error.context?.faults).toEqual(
				expect.arrayContaining([expect.objectContaining({ reason: 'variant', path: [] })]),
			)
		}
	})

	it('caps the complete text, where a long head meets a full report', () => {
		const extras = Object.fromEntries(
			Array.from({ length: 200 }, (_, index) => [`key-${index}`, index]),
		)
		const error = buildArgumentRefusal(schema, { operation: 'read', path: 'a', ...extras }, [])
		expect(error.message.length).toBeLessThanOrEqual(FAULT_TEXT_LIMIT)
	})

	it('keeps the union`s faults when the selected form finds none', () => {
		const faults: readonly AuditFault[] = [{ reason: 'variant', path: [], variants: 2 }]
		const error = buildArgumentRefusal(schema, { operation: 'list' }, faults)
		expect(error.context?.faults).toEqual(faults)
	})
})

describe('buildOptionRefusal', () => {
	it('names the options bag, with no key, for a record fault', () => {
		const error = buildOptionRefusal('terminal routes', {
			reason: 'record',
			path: [],
			received: null,
		})
		expect(error.code).toBe('TOOL')
		expect(error.message).toBe(
			'terminal routes refused options (record): expected a plain record; received null',
		)
		expect(error.context).toEqual({ reason: 'record' })
	})

	it('names the key, the reason, and the limit for an invalid option', () => {
		const error = buildOptionRefusal('terminal routes', {
			reason: 'invalid',
			path: ['keepalive'],
			key: 'keepalive',
			limit: 'a positive finite number of milliseconds',
			received: 0,
		})
		expect(error.code).toBe('TOOL')
		expect(error.message).toBe(
			'terminal routes refused option "keepalive" (invalid): expected a positive finite number of milliseconds; received 0',
		)
		expect(error.context).toEqual({ reason: 'invalid', key: 'keepalive' })
	})

	it('expects a known option for an undeclared key and a missing one', () => {
		const unknown = buildOptionRefusal('database resolver', {
			reason: 'unknown',
			path: ['handles'],
			key: 'handles',
			received: {},
		})
		expect(unknown.message).toBe(
			'database resolver refused option "handles" (unknown): expected a known option; received object',
		)
		expect(unknown.context).toEqual({ reason: 'unknown', key: 'handles' })
		const missing = buildOptionRefusal('database resolver', {
			reason: 'missing',
			path: ['drivers'],
			key: 'drivers',
			limit: 'a record of driver factories keyed by driver name',
		})
		expect(missing.message).toContain('refused option "drivers" (missing)')
		expect(missing.message).toContain('received undefined')
		expect(missing.context).toEqual({ reason: 'missing', key: 'drivers' })
	})
})

describe('resolveBound', () => {
	it('takes the fallback when omitted and the value when it is a positive safe integer', () => {
		expect(resolveBound(undefined, 100, 'database limit')).toBe(100)
		expect(resolveBound(1, 100, 'database limit')).toBe(1)
		expect(resolveBound(Number.MAX_SAFE_INTEGER, 100, 'database limit')).toBe(
			Number.MAX_SAFE_INTEGER,
		)
	})

	it('refuses anything else, naming the subject, what it received, and the default', () => {
		for (const value of [0, -0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
			const error = captureError(() => resolveBound(value, 100, 'database limit'))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			const text = error instanceof Error ? error.message : ''
			expect(text).toContain('database limit must be a positive safe integer')
			expect(text).toContain('default 100')
		}
	})
})

describe('readToolCaller', () => {
	it('returns a frozen copy of an AgentCaller, its files copied once', () => {
		const manager = createWorkspaceManager()
		const returns = manager.add({ id: 'returns' })
		const files = ['notes.md']
		const read = readToolCaller({ workspace: returns, files })
		expect(read).toEqual({ workspace: returns, files: ['notes.md'] })
		expect(read?.workspace).toBe(returns)
		expect(read?.files).not.toBe(files)
		expect(Object.isFrozen(read)).toBe(true)
		expect(Object.isFrozen(read?.files)).toBe(true)
		expect(readToolCaller({ workspace: undefined, files: undefined })).toEqual({
			workspace: undefined,
			files: undefined,
		})
		expect(
			readToolCaller(Object.assign(Object.create(null), { workspace: undefined, files: [] })),
		).toEqual({ workspace: undefined, files: [] })
	})

	it.each([
		{ label: 'undefined', value: undefined },
		{ label: 'null', value: null },
		{ label: 'a string', value: 'returns' },
		{ label: 'a number', value: 7 },
		{ label: 'an empty record', value: {} },
		{ label: 'a record with no workspace key', value: { subject: 'reader' } },
	])('reads $label as no Agent caller', ({ value }) => {
		expect(readToolCaller(value)).toBeUndefined()
	})

	it('reads each member once, so a member that changes between reads cannot change the call', () => {
		const reads = createRecorder<readonly []>()
		expect(readToolCaller(buildShiftingCaller(reads))?.files).toEqual(['notes.md'])
		expect(reads.calls).toHaveLength(1)
	})

	it('refuses an object that holds a workspace key and is no AgentCaller, and throws nothing else', () => {
		const returns = createWorkspaceManager().add({ id: 'returns' })
		for (const value of [
			{ workspace: 'returns' },
			{ workspace: undefined },
			{ workspace: returns },
			{ workspace: null, files: undefined },
			{ workspace: returns, files: 'notes.md' },
			{ workspace: returns, files: [7] },
			{ workspace: returns, files: null },
			{ workspace: returns, files: undefined, subject: 'reader' },
			...buildUnreadableCallers(returns),
			new CallerInstance(returns, ['notes.md']),
			new CallerInstance(undefined, undefined),
			Object.create({ workspace: undefined, files: undefined }),
			...buildInheritedCallers(returns),
		]) {
			const error = captureError(() => readToolCaller(value))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain(
				'holds a "workspace" key and is no AgentCaller',
			)
		}
	})
})

describe('resolveToolWorkspace', () => {
	it('picks the active workspace with no caller, the caller`s registered workspace, or none', () => {
		const manager = createWorkspaceManager()
		const orders = manager.add({ id: 'orders' })
		const returns = manager.add({ id: 'returns' })
		expect(resolveToolWorkspace(manager, undefined)).toBe(orders)
		expect(resolveToolWorkspace(manager, { workspace: returns, files: undefined })).toBe(returns)
		expect(resolveToolWorkspace(manager, { workspace: undefined, files: ['notes.md'] })).toBe(
			undefined,
		)
		expect(resolveToolWorkspace(createWorkspaceManager(), undefined)).toBeUndefined()
	})

	it('refuses a workspace the manager does not hold by identity, naming the remedy', () => {
		const manager = createWorkspaceManager()
		const returns = manager.add({ id: 'returns' })
		const other = createWorkspaceManager().add({ id: 'returns' })
		for (const workspace of [other, new Proxy(returns, {})]) {
			const error = captureError(() =>
				resolveToolWorkspace(manager, { workspace, files: undefined }),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			const text = error instanceof Error ? error.message : ''
			expect(text).toContain("the run's workspace is not one this tool's manager holds")
			expect(text).toContain('createWorkspaceTool({ manager: agent.context.workspaces })')
		}
		manager.remove('returns')
		expect(
			isToolboxError(
				captureError(() => resolveToolWorkspace(manager, { workspace: returns, files: undefined })),
			),
		).toBe(true)
	})
})

describe('requireToolWorkspace', () => {
	it('returns the workspace and refuses none with what the caller can do', () => {
		const workspace = createWorkspaceManager().add()
		expect(requireToolWorkspace(workspace, undefined, 'remove')).toBe(workspace)
		const host = captureError(() => requireToolWorkspace(undefined, undefined, 'remove'))
		expect(isToolboxError(host) ? host.code : undefined).toBe('TOOL')
		expect(host instanceof Error ? host.message : '').toBe(
			'operation "remove" needs an active workspace and none is; call "write" to create one',
		)
		const run = captureError(() =>
			requireToolWorkspace(undefined, { workspace: undefined, files: undefined }, 'write'),
		)
		expect(isToolboxError(run) ? run.code : undefined).toBe('TOOL')
		expect(run instanceof Error ? run.message : '').toBe(
			'operation "write" needs a workspace and the run shows none; the host selects the workspace a run shows',
		)
	})
})

describe('requireListedPath', () => {
	it('admits every path with no list and a listed path under one', () => {
		expect(requireListedPath(undefined, 'secret.md')).toBeUndefined()
		expect(requireListedPath(['notes.md', 'draft.md'], 'draft.md')).toBeUndefined()
	})

	it('refuses an unlisted path naming it and the listed paths, and an empty list reaches none', () => {
		const error = captureError(() => requireListedPath(['notes.md', 'draft.md'], 'secret.md'))
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(error instanceof Error ? error.message : '').toBe(
			'path "secret.md" is outside the files this run reaches; name one of "notes.md", "draft.md"',
		)
		expect(captureError(() => requireListedPath([], 'notes.md'))).toMatchObject({
			message: 'path "notes.md" is outside the files this run reaches; this run reaches no file',
		})
		expect(captureError(() => requireListedPath(['notes.md'], 'Notes.md'))).toBeInstanceOf(
			ToolboxError,
		)
	})

	it('bounds an untrusted path and a long list in the refusal', () => {
		const error = captureError(() =>
			requireListedPath(
				Array.from({ length: 50 }, (_, index) => `${'x'.repeat(200)}${index}.md`),
				`${'y'.repeat(5000)}\nforged`,
			),
		)
		const text = error instanceof Error ? error.message : ''
		expect(text.length).toBeLessThanOrEqual(FAULT_TEXT_LIMIT)
		expect(text).not.toContain('\nforged')
		expect(text).toContain('more')
	})
})

describe('renderCandidates', () => {
	it('encodes each candidate and bounds the count', () => {
		expect(renderCandidates(['a', 'b'])).toBe('"a", "b"')
		expect(renderCandidates([])).toBe('')
		expect(renderCandidates(['line\nbreak'])).toBe('"line\\nbreak"')
		const many = renderCandidates(Array.from({ length: 20 }, (_, index) => `n${index}`))
		expect(many).toContain('"n11"')
		expect(many).not.toContain('"n12"')
		expect(many).toContain('and 8 more')
	})

	it('caps a long candidate', () => {
		expect(renderCandidates(['x'.repeat(5000)]).length).toBeLessThan(100)
	})
})

describe('limitRefusal', () => {
	it('returns text at the limit unchanged', () => {
		const text = 'x'.repeat(FAULT_TEXT_LIMIT)
		expect(limitRefusal(text)).toBe(text)
		expect(limitRefusal('short')).toBe('short')
	})

	it('cuts text past the limit to the limit, and says that it stopped', () => {
		const cut = limitRefusal('x'.repeat(FAULT_TEXT_LIMIT + 1))
		expect(cut.length).toBe(FAULT_TEXT_LIMIT)
		expect(cut).toContain('the message stops here')
	})

	it('leaves no lone surrogate where the cut lands inside a pair', () => {
		for (const offset of [0, 1]) {
			const cut = limitRefusal(`${'x'.repeat(offset)}${'😀'.repeat(FAULT_TEXT_LIMIT)}`)
			expect(cut.length).toBe(FAULT_TEXT_LIMIT)
			expect(cut.isWellFormed()).toBe(true)
		}
	})
})

describe('describeDefinitionMismatch', () => {
	it('names the id the row holds, the id it must hold, and the remedy', () => {
		const text = describeDefinitionMismatch('shop', 'other')
		expect(text).toBe(
			'database "shop" holds a definition that names id "other"; its id must be "shop"; read the row through your own table and set its id to "shop", or delete it with store.delete("shop")',
		)
	})

	it('encodes and bounds both ids', () => {
		const text = describeDefinitionMismatch('a'.repeat(5000), `${'b'.repeat(5000)}\nfake`)
		expect(text.length).toBeLessThanOrEqual(2048)
		expect(text).not.toContain('\nfake')
	})
})

describe('describeDefinitionRefusal', () => {
	it('names an undeclared key at the root and below it, with the remedy', () => {
		const root = describeDefinitionRefusal('shop', [{ reason: 'extra', path: ['keys'] }])
		expect(root).toContain('database "shop" holds a definition this version refuses')
		expect(root).toContain('extra key "keys" at the root')
		expect(root).toContain('rewrite it without the key')
		expect(root).toContain('store.delete("shop")')
		const nested = describeDefinitionRefusal('shop', [
			{ reason: 'extra', path: ['tables', 'items', 'note'] },
		])
		expect(nested).toContain('extra key "note" at "tables.items"')
	})

	it('names another fault by its reason and path, or the root, and an empty report plainly', () => {
		const fault = describeDefinitionRefusal('shop', [
			{ reason: 'missing', path: ['tables'], expected: 'object' },
		])
		expect(fault).toContain('missing at "tables"')
		expect(fault).toContain('rewrite it to the declared shape')
		const root = describeDefinitionRefusal('shop', [
			{ reason: 'type', path: [], expected: 'object', received: '"x"' },
		])
		expect(root).toContain('type at the root')
		expect(describeDefinitionRefusal('shop', [])).toContain('a value its shape cannot name')
	})

	it('keeps an untrusted id bounded', () => {
		expect(describeDefinitionRefusal('x'.repeat(20_000), []).length).toBeLessThanOrEqual(2048)
	})
})

describe('resolveRelationModel', () => {
	it('returns the repository for a declared relation table and rejects an unknown name', () => {
		const manager = buildRelationManager()
		const repository = resolveRelationModel(manager, 'accounts')
		expect(repository.name).toBe('accounts')
		const error = captureError(() => resolveRelationModel(manager, 'ghost'))
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
	})
})
