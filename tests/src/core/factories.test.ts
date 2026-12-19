import type { ToolboxAsk } from '../../setup.js'
import type { DatabaseDefinition } from '@orkestrel/database'
import type { WorkflowDraft } from '@src/core'
import type { WorkflowDefinition, WorkflowFunction, WorkflowRegistry } from '@orkestrel/workflow'
import type { FormValues } from '@orkestrel/form'
import { createForm } from '@orkestrel/form'
import type { ToolCall, ToolContext, ToolResult } from '@orkestrel/tool'
import type { WorkspaceInterface } from '@orkestrel/workspace'
import {
	createAgent,
	createAgentRegistry,
	createConversation,
	createInMemoryConversationStore,
	isAgentCaller,
	WORKSPACE_SECTION_HEADER,
} from '@orkestrel/agent'
import { createInMemoryWorkspaceStore, createWorkspaceManager } from '@orkestrel/workspace'
import { createTool, createToolManager, isToolError } from '@orkestrel/tool'
import { isNumber, isRecord, numberShape, objectShape, stringShape } from '@orkestrel/contract'
import {
	createInMemoryWorkflowStorage,
	createWorkflowRunner,
	isWorkflowError,
	WorkflowError,
} from '@orkestrel/workflow'

const WORKFLOW_MAX_TIMEOUT_MS = 2_147_483_647
import {
	AGENT_TOOL_DEPTH,
	AGENT_TOOL_SUMMARY,
	ANSWER_TOOL_NAME,
	createAgentFunction,
	createAgentTool,
	createAnswerTool,
	DatabaseDefinitionStore,
	createDatabaseTool,
	createDescribeTool,
	createEndpointTool,
	createInferTool,
	createInMemoryDefinitionStore,
	createPromptTool,
	createRelationTool,
	createToolFunction,
	createWorkflowDraftContract,
	createWorkflowFunctions,
	createWorkflowTool,
	createWorkspaceTool,
	DATABASE_TOOL_NAME,
	DATABASE_TOOL_MUTATIONS,
	DESCRIBE_TOOL_NAME,
	INFER_TOOL_NAME,
	isToolboxError,
	MAX_WORKFLOW_CHAIN,
	PROMPT_TOOL_NAME,
	RELATION_TOOL_NAME,
	WORKFLOW_TOOL_DESCRIPTION,
	WORKFLOW_TOOL_FLAT_EXAMPLE,
	WORKFLOW_TOOL_NAME,
	WORKFLOW_TOOL_SUMMARY,
	WORKSPACE_TOOL_DESCRIPTION,
	WORKSPACE_TOOL_SUMMARY,
} from '@src/core'
import { createTerminalManager, TerminalError } from '@orkestrel/terminal'
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { RelationError } from '@orkestrel/relation'
import { afterEach, describe, expect, it } from 'vitest'
import { captureError, createRecorder, waitForAbort, waitForDelay } from '@orkestrel/test'
import {
	buildAgentDesk,
	buildInheritedCallers,
	CallerInstance,
	buildDatabaseStoreWithTable,
	collectOwnStrings,
	collectToolPages,
	collectWorkspaceText,
	createCallerToolContext,
	createDeskTurn,
	DESK_OPERATIONS,
	DESK_TEXT,
	LOOKALIKE_PATHS,
	LOOKALIKE_SEED,
	matchesFileIdentity,
	ORDERS_SEED,
	PATH_CALLS,
	renderRequestText,
	RETURNS_SEED,
	SECRET_SEED,
	seedWorkspaceDesk,
	buildRelationDatabase,
	ClosingGateDriver,
	JunctionFaultDriver,
	createNestedWorkflow,
	createOpenAuthority,
	createTestDefinition,
	readToolboxSummary,
	buildFormSchema,
	createAskCall,
	buildWorkflowLineageFixture,
	buildToolLineageFixture,
	createWorkflowProviderCall,
	readToolboxRejection,
	executeThroughManager,
	createItemTables,
	createItemRow,
	buildItemsHandle,
	buildRelationManager,
	seedAccount,
	seedContact,
	buildWorkspaceSeed,
	seedRep,
	revokedWorkflowArguments,
	WORKSPACE_TOOL_OPERATIONS,
	throwingOwnKeysWorkflowArguments,
	throwingGetWorkflowArguments,
	ToolboxValue,
	createOpaqueLeafRegistry,
	createSharedInMemoryDrivers,
	createLookupEndpointDefinition,
	captureToolboxFailure,
	buildTerminals,
	TOOLBOX_TERMINALS,
	createTestTaskController,
	createTestTimer,
	createTestToolContext,
	GatedDefinitionStore,
	MalformedAgent,
	RecordingWorkflowStorage,
	releaseTestTaskControllers,
	ScriptedProvider,
	SyncThrowAgent,
} from '../../setup.js'

describe('union Tool doors', () => {
	it.each([
		{ tool: createWorkspaceTool(), operation: 'read' },
		{
			tool: createAnswerTool({ manager: createTerminalManager(), to: 'reviewer' }),
			operation: 'answer',
		},
		{ tool: createDatabaseTool(), operation: 'create' },
		{ tool: createRelationTool({ managers: {} }), operation: 'find' },
	])(
		'reads each top-level argument once before refusing in $tool.name',
		async ({ tool, operation }) => {
			const reads = createRecorder<readonly []>()
			const error = await readToolboxRejection(
				Promise.resolve().then(() =>
					tool.execute(
						{
							get operation() {
								reads.handler()
								return operation
							},
						},
						createTestToolContext(),
					),
				),
			)
			expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
			expect(reads.calls).toHaveLength(1)
		},
	)
})

// tests/src/core/factories.test.ts — mirrors src/core/factories.ts with real
// handlers, stores, workflow runners, agents, and scripted protocol providers throughout.

// ── Shared fixtures ──────────────────────────────────────────────────────────

// A one-task definition whose `behavior` is omitted, so Workflow performs the deliberate JSON-null
// no-op and the run completes without a functions registry.

// A minimal, hand-built TaskContext — pure DATA, the lineage shape createAgentFunction /
// createToolFunction read from controller.task. Lets the adapter tests call the returned
// WorkflowFunction directly, without driving a full runner round-trip.

// ── createToolFunction — wraps a registered tool as a WorkflowFunction ───────

describe('createToolFunction — wraps a registered tool as a WorkflowFunction', () => {
	afterEach(releaseTestTaskControllers)

	it('executes the named tool with controller.input and returns its value', async () => {
		const tools = createToolManager()
		const seen = createRecorder<readonly [Readonly<Record<string, unknown>>]>()
		tools.add(
			createTool({
				name: 'scan',
				contract: objectShape({ path: stringShape() }),
				execute: (args) => {
					seen.handler(args)
					return 'scanned'
				},
			}),
		)
		const fn = createToolFunction(tools, 'scan')
		const value = await fn(await createTestTaskController({ input: { path: '/repo' } }))
		expect(value).toBe('scanned')
		expect(seen.calls[0]?.[0]).toEqual({ path: '/repo' })
	})

	it('refuses a task input the tool does not declare through the tool door without running the handler', async () => {
		const tools = createToolManager()
		const seen = createRecorder<readonly []>()
		tools.add(
			createTool({
				name: 'scan',
				execute: () => {
					seen.handler()
					return 'scanned'
				},
			}),
		)
		const error = await readToolboxRejection(
			createToolFunction(
				tools,
				'scan',
			)(await createTestTaskController({ input: { path: '/repo' } })),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(seen.calls).toHaveLength(0)
	})

	it('forwards task cancellation to the tool handler through the execution context', async () => {
		const tools = createToolManager()
		tools.add(
			createTool({
				name: 'watch',
				execute: async (_args, context) => {
					await waitForAbort(context.signal)
					return 'observed'
				},
			}),
		)
		const cancellation = new AbortController()
		const controller = await createTestTaskController({ signal: cancellation.signal })
		const running = createToolFunction(tools, 'watch')(controller)
		cancellation.abort(new Error('cancelled mid-tool'))
		expect(await running).toBe('observed')
	})

	it('preserves a directly thrown tool error by identity', async () => {
		const tools = createToolManager()
		const thrown = new Error('tool exploded')
		tools.add(
			createTool({
				name: 'boom',
				execute: () => {
					throw thrown
				},
			}),
		)
		const fn = createToolFunction(tools, 'boom')
		const error = await readToolboxRejection(fn(await createTestTaskController()))
		expect(error).toBe(thrown)
	})

	it('throws a typed TOOL ToolboxError for an unregistered tool name', async () => {
		const tools = createToolManager()
		const fn = createToolFunction(tools, 'missing')
		const error = await readToolboxRejection(fn(await createTestTaskController()))
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
	})

	it('rejects wrapping the reserved live workflow tool at construction', () => {
		const tools = createToolManager()
		tools.add(createWorkflowTool(createNestedWorkflow(), createWorkflowRunner()))
		const error = captureError(() => createToolFunction(tools, WORKFLOW_TOOL_NAME))
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
	})

	it('deep-gates representative JSON and rejects adversarial non-JSON results', async () => {
		const tools = createToolManager()
		const json = { nested: [null, true, 3, 'x', { value: false }] }
		const cycle: Record<string, unknown> = {}
		cycle.self = cycle
		const sparse: unknown[] = []
		sparse.length = 1
		const invalid: readonly unknown[] = [
			undefined,
			Object,
			1n,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			sparse,
			cycle,
			new Date(0),
		]
		tools.add(createTool({ name: 'json', execute: () => json }))
		expect(await createToolFunction(tools, 'json')(await createTestTaskController())).toBe(json)
		for (const [index, value] of invalid.entries()) {
			const name = `invalid-${index}`
			tools.add(createTool({ name, execute: () => value }))
			const error = await readToolboxRejection(
				createToolFunction(tools, name)(await createTestTaskController()),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		}
	})

	it('dispatches a createToolFunction entry for real inside a composed runner', async () => {
		const tools = createToolManager()
		tools.add(createTool({ name: 'scan', execute: () => 'scanned' }))
		const definition: WorkflowDefinition = {
			id: 'wf',
			name: 'WF',
			phases: [{ id: 'a', name: 'A', tasks: [{ id: 't', name: 'T', behavior: 'scan' }] }],
		}
		const result = await createWorkflowRunner({
			functions: { scan: createToolFunction(tools, 'scan') },
		}).execute(definition)
		expect(result.status).toBe('completed')
		expect(result.workflow.phase('a')?.task('t')?.result?.result).toEqual({
			success: true,
			value: 'scanned',
		})
	})
})

// ── createAgentFunction — wraps a live AgentInterface as a WorkflowFunction ──

describe('createAgentFunction — wraps a live AgentInterface as a WorkflowFunction', () => {
	afterEach(releaseTestTaskControllers)

	it('projects the full settled agent result as exact JSON', async () => {
		const agent = createAgent(
			new ScriptedProvider([
				{
					content: 'audited',
					thinking: 'checked evidence',
					usage: { prompt: 2, completion: 3, total: 5 },
				},
			]),
		)
		const fn = createAgentFunction(agent)
		const value = await fn(await createTestTaskController())
		expect(value).toEqual({
			content: 'audited',
			thinking: 'checked evidence',
			usage: { prompt: 2, completion: 3, total: 5 },
			partial: false,
		})
	})

	it('settles a mid-generate abort as a partial result via the native per-run signal', async () => {
		const provider = new ScriptedProvider([{ content: 'partial-content' }], { delay: 200 })
		const agent = createAgent(provider)
		const controller = new AbortController()
		const fn = createAgentFunction(agent)
		const running = fn(await createTestTaskController({ signal: controller.signal }))
		await waitForDelay(20)
		controller.abort(new Error('cancelled mid-generate'))
		const value = await running
		expect(isRecord(value) ? value.partial : undefined).toBe(true)
	})

	it('never starts the provider for an already-aborted controller', async () => {
		const provider = new ScriptedProvider([{ content: 'unreached' }])
		const abort = new AbortController()
		const controller = await createTestTaskController({ signal: abort.signal })
		abort.abort(new Error('cancelled before generate'))
		await waitForAbort(controller.signal)
		const value = await createAgentFunction(createAgent(provider))(controller)
		expect(isRecord(value) ? value.partial : undefined).toBe(true)
		expect(provider.started).toBe(0)
	})

	it('throws a typed DEPTH ToolboxError on depth exceed without running the agent', async () => {
		const provider = new ScriptedProvider([{ content: 'x' }])
		const agent = createAgent(provider)
		const fn = createAgentFunction(agent, {
			lineage: buildWorkflowLineageFixture(MAX_WORKFLOW_CHAIN + 1),
		})
		const error = await readToolboxRejection(
			fn(await createTestTaskController({ workflow: `w${MAX_WORKFLOW_CHAIN + 1}` })),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEPTH')
		expect(provider.started).toBe(0)
	})

	it('throws a typed DEPTH ToolboxError on ancestry cycle without running', async () => {
		const provider = new ScriptedProvider([{ content: 'x' }])
		const agent = createAgent(provider)
		const fn = createAgentFunction(agent, {
			lineage: ['workflow:w0', `agent:${agent.id}`, 'workflow:w1'],
		})
		const error = await readToolboxRejection(fn(await createTestTaskController({ workflow: 'w1' })))
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEPTH')
		expect(provider.started).toBe(0)
	})

	it('dispatches a bound nested workflow through propagated functions and storage', async () => {
		const agent = createAgent(new ScriptedProvider([{ content: 'audited' }]))
		const storage = createInMemoryWorkflowStorage()
		expect(agent.context.tools.count).toBe(0)
		const fn = createAgentFunction(agent, {
			runner: createWorkflowRunner(),
			functions: { nested: () => 'nested-result' },
			storage,
		})
		await fn(await createTestTaskController())
		expect(agent.context.tools.count).toBe(1)
		const tool = agent.context.tools.tool(WORKFLOW_TOOL_NAME)
		if (tool === undefined) throw new Error('workflow tool was not bound')
		expect(
			await tool.execute({ name: 'child', steps: [{ name: 'nested' }] }, createTestToolContext()),
		).toEqual({
			status: 'completed',
			count: 1,
			durable: true,
		})
		expect((await storage.snapshots.get('child'))?.phases[0]?.tasks[0]?.result?.result).toEqual({
			success: true,
			value: 'nested-result',
		})
	})

	it('refuses a bound nested workflow tool no-arg containing-workflow target as a cycle', async () => {
		const agent = createAgent(new ScriptedProvider([{ content: 'bound' }]))
		await createAgentFunction(agent, { runner: createWorkflowRunner() })(
			await createTestTaskController({ workflow: 'containing' }),
		)
		const tool = agent.context.tools.tool(WORKFLOW_TOOL_NAME)
		if (tool === undefined) throw new Error('workflow tool was not bound')
		const error = await readToolboxRejection(tool.execute({}, createTestToolContext()))
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEPTH')
		const text = error instanceof Error ? error.message : ''
		expect(text).toContain('cycle')
		expect(text).toContain('send steps with a new name')
	})

	it('refuses an empty-args bound tool call with DEPTH rather than SCHEDULE', async () => {
		const storage = new RecordingWorkflowStorage()
		const agent = createAgent(new ScriptedProvider([{ content: 'bound' }]))
		await createAgentFunction(agent, { runner: createWorkflowRunner(), storage })(
			await createTestTaskController({ workflow: 'containing' }),
		)
		const tool = agent.context.tools.tool(WORKFLOW_TOOL_NAME)
		if (tool === undefined) throw new Error('workflow tool was not bound')
		const error = await readToolboxRejection(tool.execute({}, createTestToolContext()))
		expect(isWorkflowError(error)).toBe(false)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEPTH')
		expect(storage.attempts).toBe(0)
	})

	it('dispatches a createAgentFunction entry for real inside a composed runner', async () => {
		const agent = createAgent(new ScriptedProvider([{ content: 'audited' }]))
		const definition: WorkflowDefinition = {
			id: 'wf',
			name: 'WF',
			phases: [{ id: 'a', name: 'A', tasks: [{ id: 't', name: 'T', behavior: 'auditor' }] }],
		}
		const result = await createWorkflowRunner({
			functions: { auditor: createAgentFunction(agent) },
		}).execute(definition)
		expect(result.status).toBe('completed')
		const value = result.workflow.phase('a')?.task('t')?.result?.result
		const content =
			value?.success === true && isRecord(value.value) ? value.value.content : undefined
		expect(content).toBe('audited')
	})
})

// ── createWorkflowTool — wrap a definition as an LLM-callable tool ───────────

describe('createAgentFunction — contextual metadata and lifecycle guards', () => {
	it('copies and freezes lineage metadata independently of caller mutation', () => {
		const source = ['workflow:root']
		const fn = createAgentFunction(createAgent(new ScriptedProvider([{ content: 'ok' }])), {
			lineage: source,
		})
		source.push('agent:later')
		expect(fn.category).toBe('agent')
		expect(fn.lineage).toEqual(['workflow:root'])
		expect(Object.isFrozen(fn)).toBe(true)
		expect(Object.isFrozen(fn.lineage)).toBe(true)
	})

	it('rejects a contextual workflow mismatch before agent activity', async () => {
		const provider = new ScriptedProvider([{ content: 'unreached' }])
		const fn = createAgentFunction(createAgent(provider), { lineage: ['workflow:expected'] })
		const error = await readToolboxRejection(
			fn(await createTestTaskController({ workflow: 'actual' })),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEPTH')
		expect(provider.started).toBe(0)
	})

	it('uses Agent-owned full projection and maps a malformed structural result to TOOL', async () => {
		const error = await readToolboxRejection(
			createAgentFunction(new MalformedAgent())(await createTestTaskController()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
	})

	it('preserves a genuine provider error by identity', async () => {
		const failure = new Error('provider refused')
		const agent = createAgent(new ScriptedProvider([{ content: 'unreached' }], { failure }))
		const error = await readToolboxRejection(
			createAgentFunction(agent)(await createTestTaskController()),
		)
		expect(error).toBe(failure)
		expect(agent.status).toBe('error')
	})

	it('rejects a concurrent same-agent loser before replacing the bound workflow tool', async () => {
		const agent = createAgent(new ScriptedProvider([{ content: 'slow' }], { delay: 40 }))
		const fn = createAgentFunction(agent, { runner: createWorkflowRunner() })
		const first = fn(await createTestTaskController({ workflow: 'first' }))
		const bound = agent.context.tools.tool(WORKFLOW_TOOL_NAME)
		const error = await readToolboxRejection(
			fn(await createTestTaskController({ workflow: 'second' })),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(agent.context.tools.tool(WORKFLOW_TOOL_NAME)).toBe(bound)
		await first
	})

	it('skips binding or clearing the workflow tool when controller signal is pre-aborted', async () => {
		const fresh = createAgent(new ScriptedProvider([{ content: 'ignored' }]))
		const abortedFirst = new AbortController()
		const firstController = await createTestTaskController({ signal: abortedFirst.signal })
		abortedFirst.abort('stopped')
		await waitForAbort(firstController.signal)
		const bindFn = createAgentFunction(fresh, { runner: createWorkflowRunner() })
		await bindFn(firstController)
		expect(fresh.context.tools.tool(WORKFLOW_TOOL_NAME)).toBeUndefined()

		const existing = createTool({
			name: WORKFLOW_TOOL_NAME,
			description: 'Caller workflow tool',
			execute: () => 'caller',
		})
		const preserved = createAgent(new ScriptedProvider([{ content: 'ignored' }]))
		preserved.context.tools.add(existing)
		const abortedSecond = new AbortController()
		const secondController = await createTestTaskController({ signal: abortedSecond.signal })
		abortedSecond.abort('stopped')
		await waitForAbort(secondController.signal)
		const clearFn = createAgentFunction(preserved)
		await clearFn(secondController)
		expect(preserved.context.tools.tool(WORKFLOW_TOOL_NAME)).toBe(existing)
	})

	it('rolls back tool binding or removal when agent.generate throws synchronously', async () => {
		const failure = new Error('sync generate failure')
		const emptyAgent = new SyncThrowAgent(failure)
		const bindFn = createAgentFunction(emptyAgent, { runner: createWorkflowRunner() })
		const firstError = await readToolboxRejection(bindFn(await createTestTaskController()))
		expect(firstError).toBe(failure)
		expect(emptyAgent.context.tools.tool(WORKFLOW_TOOL_NAME)).toBeUndefined()

		const prior = createTool({
			name: WORKFLOW_TOOL_NAME,
			description: 'Caller workflow tool',
			execute: () => 'caller',
		})
		const filledAgent = new SyncThrowAgent(failure)
		filledAgent.context.tools.add(prior)
		const replaceFn = createAgentFunction(filledAgent, { runner: createWorkflowRunner() })
		const secondError = await readToolboxRejection(replaceFn(await createTestTaskController()))
		expect(secondError).toBe(failure)
		expect(filledAgent.context.tools.tool(WORKFLOW_TOOL_NAME)).toBe(prior)

		const sourceAgent = createAgent(new ScriptedProvider([{ content: 'bound' }]))
		await createAgentFunction(sourceAgent, { runner: createWorkflowRunner() })(
			await createTestTaskController({ workflow: 'source' }),
		)
		const branded = sourceAgent.context.tools.tool(WORKFLOW_TOOL_NAME)
		if (branded === undefined) throw new Error('expected branded workflow tool')
		const brandedThrowAgent = new SyncThrowAgent(failure)
		brandedThrowAgent.context.tools.add(branded)
		const thirdError = await readToolboxRejection(
			createAgentFunction(brandedThrowAgent)(await createTestTaskController({ workflow: 'next' })),
		)
		expect(thirdError).toBe(failure)
		expect(brandedThrowAgent.context.tools.tool(WORKFLOW_TOOL_NAME)).toBe(branded)
	})

	it('removes a stale bound workflow tool on no-runner invocation while preserving a caller tool and refusing running agents', async () => {
		const agent = createAgent(new ScriptedProvider([{ content: 'ok' }]))
		const withRunner = createAgentFunction(agent, { runner: createWorkflowRunner() })
		await withRunner(await createTestTaskController({ workflow: 'first' }))
		expect(agent.context.tools.tool(WORKFLOW_TOOL_NAME)).toBeDefined()

		const withoutRunner = createAgentFunction(agent)
		await withoutRunner(await createTestTaskController({ workflow: 'second' }))
		expect(agent.context.tools.tool(WORKFLOW_TOOL_NAME)).toBeUndefined()

		const callerTool = createTool({
			name: WORKFLOW_TOOL_NAME,
			description: 'Caller workflow tool',
			execute: () => 'caller',
		})
		agent.context.tools.add(callerTool)
		await withoutRunner(await createTestTaskController({ workflow: 'third' }))
		expect(agent.context.tools.tool(WORKFLOW_TOOL_NAME)).toBe(callerTool)

		const entered = Promise.withResolvers<void>()
		const gate = Promise.withResolvers<void>()
		const slow = createAgent(
			new ScriptedProvider([{ content: 'slow' }], { entered, gate: gate.promise }),
		)
		const activeController = await createTestTaskController({ workflow: 'active' })
		const rivalController = await createTestTaskController({ workflow: 'rival' })
		const activeRunner = createAgentFunction(slow, { runner: createWorkflowRunner() })
		const first = activeRunner(activeController)
		await entered.promise
		const bound = slow.context.tools.tool(WORKFLOW_TOOL_NAME)
		const busyError = await readToolboxRejection(createAgentFunction(slow)(rivalController))
		expect(isToolboxError(busyError) ? busyError.code : undefined).toBe('TOOL')
		expect(slow.context.tools.tool(WORKFLOW_TOOL_NAME)).toBe(bound)
		gate.resolve()
		await first
	})
})

describe('createWorkflowFunctions — recursion-safe registry composition', () => {
	it('runs a direct-root raw agent through a real native runner', async () => {
		const runner = createWorkflowRunner()
		const agent = createAgent(new ScriptedProvider([{ content: 'root-agent' }]))
		const definition: WorkflowDefinition = {
			id: 'root',
			name: 'Root',
			phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: 'review' }] }],
		}
		const functions = createWorkflowFunctions(runner, { agents: { review: agent } })
		const result = await createWorkflowRunner({ functions }).execute(definition)
		expect(result.workflow.phase('p')?.task('t')?.result?.result).toEqual({
			success: true,
			value: { content: 'root-agent', partial: false },
		})
	})

	it('snapshots and freezes opaque functions and agent registries', () => {
		const leaves = createOpaqueLeafRegistry()
		const agents = { review: createAgent(new ScriptedProvider([{ content: 'review' }])) }
		const functions = createWorkflowFunctions(createWorkflowRunner(), {
			functions: leaves,
			agents,
		})
		Object.defineProperty(leaves, 'later', { enumerable: true, value: () => 'later' })
		Object.defineProperty(agents, 'later', {
			enumerable: true,
			value: createAgent(new ScriptedProvider([{ content: 'later' }])),
		})
		expect(Object.keys(functions).sort()).toEqual(['leaf', 'review'])
		expect(Object.isFrozen(functions)).toBe(true)
		expect(Object.getPrototypeOf(functions)).toBeNull()
	})

	it('returns a frozen null-prototype empty registry when no entries are supplied', () => {
		const functions = createWorkflowFunctions(createWorkflowRunner())
		expect(functions).toEqual({})
		expect(Object.isFrozen(functions)).toBe(true)
		expect(Object.getPrototypeOf(functions)).toBeNull()
	})

	it('rejects every unregistered inherited-record name as TRANSITION in the native runner', async () => {
		const runner = createWorkflowRunner()
		const functions = createWorkflowFunctions(runner)
		const composed = createWorkflowRunner({ functions })
		for (const name of ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']) {
			const error = await readToolboxRejection(
				composed.execute({
					id: `inherited-${name}`,
					name,
					phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: name }] }],
				}),
			)
			expect(error).toBeInstanceOf(WorkflowError)
			expect(isWorkflowError(error) ? error.code : undefined).toBe('TRANSITION')
		}
	})

	it('executes dangerous names in the native runner only when registered as own entries', async () => {
		const runner = createWorkflowRunner()
		const leaves: Record<string, WorkflowFunction> = {}
		for (const name of ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']) {
			Object.defineProperty(leaves, name, {
				enumerable: true,
				value: () => name,
			})
		}
		const functions = createWorkflowFunctions(runner, { functions: leaves })
		const composed = createWorkflowRunner({ functions })
		for (const name of Object.keys(leaves)) {
			const result = await composed.execute({
				id: `registered-${name}`,
				name,
				phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: name }] }],
			})
			expect(result.workflow.phase('p')?.task('t')?.result?.result).toEqual({
				success: true,
				value: name,
			})
		}
	})

	it('rejects function/agent key collisions and stale marked adapters before runner entry', () => {
		const runner = createWorkflowRunner()
		const agent = createAgent(new ScriptedProvider([{ content: 'unreached' }]))
		const collision = captureError(() =>
			createWorkflowFunctions(runner, {
				functions: { review: () => 'opaque' },
				agents: { review: agent },
			}),
		)
		expect(isToolboxError(collision) ? collision.code : undefined).toBe('TOOL')

		const stale = createAgentFunction(agent)
		const marked = captureError(() =>
			createWorkflowFunctions(runner, { functions: { review: stale } }),
		)
		expect(isToolboxError(marked) ? marked.code : undefined).toBe('TOOL')
	})

	it('rejects non-callable runtime entries and factory-specific lineage endings', () => {
		const invalid: WorkflowRegistry = createOpaqueLeafRegistry()
		Object.defineProperty(invalid, 'leaf', { enumerable: true, value: 7 })
		const callable = captureError(() =>
			createWorkflowFunctions(createWorkflowRunner(), { functions: invalid }),
		)
		expect(isToolboxError(callable) ? callable.code : undefined).toBe('TOOL')

		const agent = createAgent(new ScriptedProvider([{ content: 'unreached' }]))
		const agentEnding = captureError(() =>
			createAgentFunction(agent, { lineage: ['workflow:w', 'agent:a'] }),
		)
		const toolEnding = captureError(() =>
			createWorkflowTool(createNestedWorkflow(), createWorkflowRunner(), {
				lineage: ['workflow:w'],
			}),
		)
		const functionsEnding = captureError(() =>
			createWorkflowFunctions(createWorkflowRunner(), {
				lineage: ['workflow:w', 'agent:a'],
			}),
		)
		for (const error of [agentEnding, toolEnding, functionsEnding]) {
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		}
	})

	it('allows depth eight and rejects depth nine for a direct registry consumer', async () => {
		for (const depth of [MAX_WORKFLOW_CHAIN, MAX_WORKFLOW_CHAIN + 1]) {
			const provider = new ScriptedProvider([{ content: `depth-${depth}` }])
			const agent = createAgent(provider)
			const id = `w${depth}`
			const functions = createWorkflowFunctions(createWorkflowRunner(), {
				lineage: buildWorkflowLineageFixture(depth),
				agents: { review: agent },
			})
			const result = await createWorkflowRunner({ functions }).execute({
				id,
				name: id,
				bail: true,
				phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: 'review' }] }],
			})
			expect(result.status).toBe(depth === MAX_WORKFLOW_CHAIN ? 'completed' : 'failed')
			expect(provider.started).toBe(depth === MAX_WORKFLOW_CHAIN ? 1 : 0)
		}
	})
})

describe('workflow/agent recursion through real providers and runners', () => {
	it('rejects direct agent self-recursion before a second agent run', async () => {
		const storage = createInMemoryWorkflowStorage()
		const runner = createWorkflowRunner({ storage })
		const provider = new ScriptedProvider([
			createWorkflowProviderCall('child', 'a'),
			{ content: 'outer done' },
		])
		const agent = createAgent(provider, { authority: createOpenAuthority() })
		const functions = createWorkflowFunctions(runner, {
			agents: { a: agent },
			storage,
		})
		await createWorkflowRunner({ functions, storage }).execute({
			id: 'root',
			name: 'Root',
			phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: 'a' }] }],
		})
		const snapshot = await storage.snapshots.get('child')
		expect(snapshot?.status).toBe('failed')
		expect(JSON.stringify(snapshot)).toContain(`agent '${agent.id}' is already an ancestor`)
		expect(provider.started).toBe(2)
	})

	it('rejects A to B to A re-entry while allowing both outer agents to settle', async () => {
		const storage = createInMemoryWorkflowStorage()
		const runner = createWorkflowRunner({ storage })
		const providerA = new ScriptedProvider([
			createWorkflowProviderCall('child', 'b'),
			{ content: 'A done' },
		])
		const providerB = new ScriptedProvider([
			createWorkflowProviderCall('grandchild', 'a'),
			{ content: 'B done' },
		])
		const agentA = createAgent(providerA, { authority: createOpenAuthority() })
		const agentB = createAgent(providerB, { authority: createOpenAuthority() })
		const functions = createWorkflowFunctions(runner, {
			agents: { a: agentA, b: agentB },
			storage,
		})
		await createWorkflowRunner({ functions, storage }).execute({
			id: 'root',
			name: 'Root',
			phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: 'a' }] }],
		})
		const snapshot = await storage.snapshots.get('grandchild')
		expect(snapshot?.status).toBe('failed')
		expect(JSON.stringify(snapshot)).toContain(`agent '${agentA.id}' is already an ancestor`)
		expect(providerA.started).toBe(2)
		expect(providerB.started).toBe(2)
	})

	it('rejects a repeated workflow id before the native runner is entered', async () => {
		const runner = createWorkflowRunner()
		const provider = new ScriptedProvider([
			createWorkflowProviderCall('root', 'leaf'),
			{ content: 'handled refusal' },
		])
		const agent = createAgent(provider, { authority: createOpenAuthority() })
		const functions = createWorkflowFunctions(runner, {
			functions: { leaf: () => 'leaf' },
			agents: { a: agent },
		})
		await createWorkflowRunner({ functions }).execute({
			id: 'root',
			name: 'Root',
			phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: 'a' }] }],
		})
		expect(JSON.stringify(provider.calls[1]?.messages)).toContain('is already an ancestor')
	})
})

describe('a bound workflow tool runs under the agent authority', () => {
	it('denies the call when the agent has no authority so the nested run never starts', async () => {
		const storage = createInMemoryWorkflowStorage()
		const entered = createRecorder<readonly []>()
		const provider = new ScriptedProvider([
			createWorkflowProviderCall('child', 'leaf'),
			{ content: 'handled denial' },
		])
		const runner = createWorkflowRunner({ storage })
		const functions = createWorkflowFunctions(runner, {
			functions: {
				leaf: () => {
					entered.handler()
					return 'leaf'
				},
			},
			agents: { a: createAgent(provider) },
			storage,
		})
		await createWorkflowRunner({ functions, storage }).execute({
			id: 'root',
			name: 'Root',
			phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: 'a' }] }],
		})
		expect(entered.calls).toHaveLength(0)
		expect(await storage.snapshots.get('child')).toBeUndefined()
		expect(provider.started).toBe(2)
	})

	it('runs the same call under an authority that allows it', async () => {
		const storage = createInMemoryWorkflowStorage()
		const entered = createRecorder<readonly []>()
		const provider = new ScriptedProvider([
			createWorkflowProviderCall('child', 'leaf'),
			{ content: 'done' },
		])
		const runner = createWorkflowRunner({ storage })
		const functions = createWorkflowFunctions(runner, {
			functions: {
				leaf: () => {
					entered.handler()
					return 'leaf'
				},
			},
			agents: { a: createAgent(provider, { authority: createOpenAuthority() }) },
			storage,
		})
		await createWorkflowRunner({ functions, storage }).execute({
			id: 'root',
			name: 'Root',
			phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: 'a' }] }],
		})
		expect(entered.calls).toHaveLength(1)
		expect((await storage.snapshots.get('child'))?.status).toBe('completed')
	})
})

describe('createWorkflowTool — its parameters advertise the FLAT authoring shape', () => {
	it('exposes only name and steps in the advertised parameters', () => {
		const tool = createWorkflowTool(createNestedWorkflow(), createWorkflowRunner())
		expect(tool.parameters?.type).toBe('object')
		const properties = tool.parameters?.properties
		expect(isRecord(properties) ? Object.keys(properties).sort() : []).toEqual(['name', 'steps'])
		expect(isRecord(properties) ? 'id' in properties : true).toBe(false)
		expect(isRecord(properties) ? 'phases' in properties : true).toBe(false)
	})

	it('carries a description on the step name field', () => {
		const tool = createWorkflowTool(createNestedWorkflow(), createWorkflowRunner())
		const properties = tool.parameters?.properties
		const steps = isRecord(properties) ? properties.steps : undefined
		const items = isRecord(steps) ? steps.items : undefined
		const stepProps = isRecord(items) ? items.properties : undefined
		const nameField = isRecord(stepProps) ? stepProps.name : undefined
		expect(typeof (isRecord(nameField) ? nameField.description : undefined)).toBe('string')
	})
})

describe('createWorkflowTool — authoring forms (flat / draft / full / precedence)', () => {
	it('runs a valid authored full-form blob and returns the plain run summary', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		const summary = readToolboxSummary(
			await tool.execute({ ...createNestedWorkflow('authored') }, createTestToolContext()),
		)
		expect(summary).toEqual({ status: 'completed', count: 1 })
	})

	it('runs the wrapped definition when no authored args are provided', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		expect(readToolboxSummary(await tool.execute({}, createTestToolContext()))).toEqual({
			status: 'completed',
			count: 1,
		})
	})

	it('completes an omitted behavior with native JSON null', async () => {
		const storage = createInMemoryWorkflowStorage()
		const tool = createWorkflowTool(createNestedWorkflow('omitted'), createWorkflowRunner(), {
			storage,
		})
		expect(await tool.execute({}, createTestToolContext())).toEqual({
			status: 'completed',
			count: 1,
			durable: true,
		})
		const snapshot = await storage.snapshots.get('omitted')
		expect(snapshot?.phases[0]?.tasks[0]?.result?.result).toEqual({
			success: true,
			value: null,
		})
	})

	it('preserves the native TRANSITION WorkflowError for an unresolved named behavior', async () => {
		const storage = new RecordingWorkflowStorage()
		const definition: WorkflowDefinition = {
			id: 'unresolved',
			name: 'Unresolved',
			phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: 'missing' }] }],
		}
		const error = await readToolboxRejection(
			createWorkflowTool(definition, createWorkflowRunner(), { storage }).execute(
				{},
				createTestToolContext(),
			),
		)
		expect(error).toBeInstanceOf(WorkflowError)
		expect(isWorkflowError(error) ? error.code : undefined).toBe('TRANSITION')
		expect(storage.attempts).toBe(0)
	})

	it('refuses a malformed authored blob with what to correct, carrying every fault', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		const error = await readToolboxRejection(
			tool.execute(
				{
					id: '',
					name: 'X',
					phases: [{ id: 'p', name: 'P', tasks: [], concurrency: 0 }],
				},
				createTestToolContext(),
			),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(isToolError(error) ? error.context?.faults : undefined).toMatchObject([
			{ reason: 'constraint', path: ['id'], constraint: 'min' },
			{ reason: 'constraint', path: ['phases', '0', 'concurrency'], constraint: 'min' },
		])
		const text = error instanceof Error ? error.message : ''
		expect(text).toContain('id: constraint')
		expect(text).toContain('phases.0.concurrency: constraint')
	})

	it('reports a draft timeout outside 1..MAX_TIMEOUT_MS as a named refusal rather than the strict gate', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		for (const timeout of [0, -1, WORKFLOW_MAX_TIMEOUT_MS + 1]) {
			const error = await readToolboxRejection(
				tool.execute({ phases: [{ tasks: [{ timeout }] }] }, createTestToolContext()),
			)
			expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
			expect(error instanceof Error ? error.message : '').toContain('phases.0.tasks.0.timeout')
		}
	})

	it('refuses a draft concurrency past the safe integers at the door as the strict contract does', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		const error = await readToolboxRejection(
			tool.execute(
				{ phases: [{ tasks: [{}], concurrency: Number.MAX_SAFE_INTEGER + 1 }] },
				createTestToolContext(),
			),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(error instanceof Error ? error.message : '').toContain('phases.0.concurrency')
	})

	it('refuses an undeclared key for the chosen form and lists the declared keys', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		const flat = await readToolboxRejection(
			tool.execute({ steps: [{ name: 'compile' }], behaviour: 'x' }, createTestToolContext()),
		)
		expect(isToolError(flat) ? flat.context?.faults : undefined).toEqual([
			{ reason: 'extra', path: ['behaviour'] },
		])
		expect(flat instanceof Error ? flat.message : '').toContain('name, steps')
		const nested = await readToolboxRejection(
			tool.execute({ phases: [{ tasks: [{ behaviour: 'x' }] }] }, createTestToolContext()),
		)
		expect(isToolError(nested) ? nested.context?.faults : undefined).toEqual([
			{ reason: 'extra', path: ['phases', '0', 'tasks', '0', 'behaviour'] },
		])
	})

	it('tells a blob with neither steps nor phases to send the advertised form', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		const error = await readToolboxRejection(
			tool.execute({ name: 'release' }, createTestToolContext()),
		)
		expect(isToolError(error) ? error.context?.faults : undefined).toMatchObject([
			{ reason: 'missing', path: ['steps'] },
		])
	})

	it('runs a leaf repaired by the draft contract such as a numeric string timeout', async () => {
		const storage = createInMemoryWorkflowStorage()
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			storage,
		})
		const summary = await tool.execute(
			{ id: 'repaired', phases: [{ tasks: [{ timeout: '500' }] }] },
			createTestToolContext(),
		)
		expect(readToolboxSummary(summary)).toEqual({ status: 'completed', count: 1 })
		expect((await storage.snapshots.get('repaired'))?.phases[0]?.tasks[0]?.timeout).toBe(500)
	})

	it('bounds a refusal within about 2 KB regardless of fault count', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		const extras = Object.fromEntries(
			Array.from({ length: 200 }, (_, index) => [`key-${index}`, index]),
		)
		const error = await readToolboxRejection(
			tool.execute({ steps: [{ name: 'compile' }], ...extras }, createTestToolContext()),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		const text = error instanceof Error ? error.message : ''
		expect(text.length).toBeLessThanOrEqual(2048)
		expect(text).toContain('more faults')
	})

	it('rejects SCHEDULE for an empty-args call on a taskless wrapped definition while still running authored forms', async () => {
		const tool = createWorkflowTool(
			{ id: 'release', name: 'Release', phases: [] },
			createWorkflowRunner(),
		)
		const error = await readToolboxRejection(tool.execute({}, createTestToolContext()))
		expect(isWorkflowError(error) ? error.code : undefined).toBe('SCHEDULE')
		expect(error instanceof Error ? error.message : '').toContain(
			'no phases[].tasks list holds a task',
		)
		expect(
			readToolboxSummary(
				await tool.execute({ phases: [{ tasks: [{}] }] }, createTestToolContext()),
			),
		).toEqual({ status: 'completed', count: 1 })
	})

	it('throws TOOL naming the definition when the strict contract refuses a wrapped definition', async () => {
		const definition: WorkflowDefinition = { id: 'wrapped', name: '', phases: [] }
		const tool = createWorkflowTool(definition, createWorkflowRunner())
		const error = await readToolboxRejection(tool.execute({}, createTestToolContext()))
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(isToolboxError(error) ? error.context?.workflow : undefined).toBe('wrapped')
		expect(error instanceof Error ? error.message : '').toContain('name: constraint')
	})

	it('refuses hostile argument traversal before runner functions or persistence start', async () => {
		const entered = createRecorder<readonly []>()
		const storage = new RecordingWorkflowStorage()
		const tool = createWorkflowTool(
			{
				id: 'wrapped',
				name: 'Wrapped',
				phases: [{ id: 'p', name: 'P', tasks: [{ id: 't', name: 'T', behavior: 'entered' }] }],
			},
			createWorkflowRunner(),
			{
				functions: {
					entered: () => {
						entered.handler()
						return 'entered'
					},
				},
				storage,
			},
		)
		for (const args of [
			revokedWorkflowArguments.proxy,
			throwingOwnKeysWorkflowArguments,
			throwingGetWorkflowArguments,
		]) {
			const error = await readToolboxRejection(tool.execute(args, createTestToolContext()))
			expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
			const text = error instanceof Error ? error.message : ''
			expect(text).toContain('could not be read')
			expect(text).toContain(JSON.stringify(WORKFLOW_TOOL_FLAT_EXAMPLE))
		}
		expect(entered.calls).toHaveLength(0)
		expect(storage.attempts).toBe(0)
	})

	it('throws a typed DEPTH ToolboxError for an over-deep call without running', async () => {
		const tool = createWorkflowTool(createNestedWorkflow(), createWorkflowRunner(), {
			lineage: buildToolLineageFixture(MAX_WORKFLOW_CHAIN + 1),
		})
		const error = await readToolboxRejection(
			tool.execute({ ...createNestedWorkflow('deep') }, createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEPTH')
		expect(error instanceof Error ? error.message : '').toContain('max depth')
	})

	it('throws a typed DEPTH ToolboxError for a cyclic call', async () => {
		const tool = createWorkflowTool(createNestedWorkflow(), createWorkflowRunner(), {
			lineage: ['workflow:loop', 'agent:a'],
		})
		const error = await readToolboxRejection(
			tool.execute({ ...createNestedWorkflow('loop') }, createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEPTH')
		expect(error instanceof Error ? error.message : '').toContain('cycle')
	})

	it('accepts an ids-omitted blob in the draft contract while rejecting an explicitly-empty id', () => {
		const draft = createWorkflowDraftContract()
		const omitted: WorkflowDraft = { phases: [{ tasks: [{ behavior: 'a' }] }] }
		expect(draft.is(omitted)).toBe(true)
		expect(draft.parse({ id: '', phases: [] })).toBeUndefined()
	})

	it('runs an ids-omitted nested draft end-to-end to completed with the right result count', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			functions: { x: () => 'x', y: () => 'y' },
		})
		const summary = readToolboxSummary(
			await tool.execute(
				{
					phases: [{ tasks: [{ behavior: 'x' }] }, { tasks: [{ behavior: 'y' }] }],
				},
				createTestToolContext(),
			),
		)
		expect(summary).toEqual({ status: 'completed', count: 2 })
	})

	it('runs a minimal flat steps blob end-to-end to { status: completed, count: N }', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			functions: { compile: () => 'compiled', publish: () => 'published' },
		})
		const summary = readToolboxSummary(
			await tool.execute(
				{ name: 'build', steps: [{ name: 'compile' }, { name: 'publish' }] },
				createTestToolContext(),
			),
		)
		expect(summary).toEqual({ status: 'completed', count: 2 })
	})

	it('refuses a flat blob that cannot expand with the step it names', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		const error = await readToolboxRejection(tool.execute({ steps: [{}] }, createTestToolContext()))
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(error instanceof Error ? error.message : '').toContain('steps.0.name: missing')
	})

	it('adapts a raw agent registry contextually in a top-level tool', async () => {
		const agent = createAgent(new ScriptedProvider([{ content: 'tool-agent' }]))
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			agents: { review: agent },
		})
		expect(
			await tool.execute(
				{ name: 'agent-root', steps: [{ name: 'review' }] },
				createTestToolContext(),
			),
		).toEqual({
			status: 'completed',
			count: 1,
		})
	})

	it('allows depth eight and rejects depth nine from a top-level-tool entry path', async () => {
		const allowed = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			lineage: buildToolLineageFixture(MAX_WORKFLOW_CHAIN),
		})
		expect(
			await allowed.execute(
				{ ...createNestedWorkflow(`w${MAX_WORKFLOW_CHAIN}`) },
				createTestToolContext(),
			),
		).toEqual({
			status: 'completed',
			count: 1,
		})

		const rejected = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			lineage: buildToolLineageFixture(MAX_WORKFLOW_CHAIN + 1),
		})
		const error = await readToolboxRejection(
			rejected.execute(
				{ ...createNestedWorkflow(`w${MAX_WORKFLOW_CHAIN + 1}`) },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEPTH')
	})

	it('refuses phases rather than ignoring it when a blob carries both steps and phases', async () => {
		const entered = createRecorder<readonly []>()
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			functions: {
				a: () => {
					entered.handler()
					return 'a'
				},
			},
		})
		const error = await readToolboxRejection(
			tool.execute(
				{
					name: 'precedence',
					steps: [{ name: 'a' }],
					phases: [{ id: 'x', name: 'X', tasks: [{ id: 'x0', name: 'X0', behavior: 'a' }] }],
				},
				createTestToolContext(),
			),
		)
		expect(isToolError(error) ? error.context?.faults : undefined).toEqual([
			{ reason: 'extra', path: ['phases'] },
		])
		expect(entered.calls).toHaveLength(0)
	})
})

describe('createWorkflowTool — tool-through-manager execution', () => {
	it('maps a success to a single-level ToolResult whose value is the plain summary', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		const result = await executeThroughManager(tool)
		if (!result.success) throw new Error(result.error)
		expect(result.value).toEqual({ status: 'completed', count: 1 })
		expect(isRecord(result.value) && 'value' in result.value).toBe(false)
		expect(result.id).toBe('call-1')
		expect(result.name).toBe('workflow')
	})

	it('maps a failure to a single-level ToolResult with a top-level error and no value', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			lineage: buildToolLineageFixture(MAX_WORKFLOW_CHAIN + 1),
		})
		const result = await executeThroughManager(tool)
		if (result.success) throw new Error('expected the depth guard to fail')
		expect(result.error).toContain('max depth')
		expect(result.id).toBe('call-1')
	})

	it('constructs the expected success-discriminated ToolResult shapes directly in the manager', async () => {
		const failing = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			lineage: buildToolLineageFixture(MAX_WORKFLOW_CHAIN + 1),
		})
		const failure = await executeThroughManager(failing)
		expect(failure).toEqual({
			id: 'call-1',
			name: 'workflow',
			success: false,
			error: expect.stringContaining('max depth'),
		})

		const ok = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		const success = await executeThroughManager(ok)
		expect(success).toEqual({
			id: 'call-1',
			name: 'workflow',
			success: true,
			value: { status: 'completed', count: 1 },
		})
	})
})

// ── createWorkflowTool native store propagation ─────────────────────────────

describe('createWorkflowTool — optional native durable storage', () => {
	it('persists the final snapshot into the provided storage on a successful authored run', async () => {
		const storage = createInMemoryWorkflowStorage()
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			storage,
		})
		expect(await storage.snapshots.get('authored')).toBeUndefined()
		expect(
			await tool.execute({ ...createNestedWorkflow('authored') }, createTestToolContext()),
		).toEqual({
			status: 'completed',
			count: 1,
			durable: true,
		})
		const persisted = await storage.snapshots.get('authored')
		expect(persisted).toBeDefined()
		expect(persisted?.status).toBe('completed')
	})

	it('persists a complete snapshot with sequence and paused state for restoration', async () => {
		const storage = createInMemoryWorkflowStorage()
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			storage,
		})
		await tool.execute({ ...createNestedWorkflow('restorable') }, createTestToolContext())
		const persisted = await storage.snapshots.get('restorable')
		expect(persisted?.phases[0]?.tasks[0]?.status).toBe('completed')
		expect(persisted?.paused).toBe(false)
		expect(persisted?.sequence).toBeGreaterThan(0)
		expect(persisted?.status).toBe('completed')
	})

	it('refuses reusing a stored workflow id until journal and snapshot rows are removed', async () => {
		const storage = createInMemoryWorkflowStorage()
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			functions: { one: () => 1, two: () => 2 },
			storage,
		})
		await tool.execute({ name: 'shared', steps: [{ name: 'one' }] }, createTestToolContext())
		expect((await storage.snapshots.get('shared'))?.phases).toHaveLength(1)
		const claimError = await readToolboxRejection(
			tool.execute(
				{ name: 'shared', steps: [{ name: 'one' }, { name: 'two' }] },
				createTestToolContext(),
			),
		)
		expect(isWorkflowError(claimError) ? claimError.code : undefined).toBe('CLAIM')
		await storage.journal.remove('shared')
		await storage.snapshots.delete('shared')
		await tool.execute(
			{ name: 'shared', steps: [{ name: 'one' }, { name: 'two' }] },
			createTestToolContext(),
		)
		expect((await storage.snapshots.get('shared'))?.phases).toHaveLength(2)
	})

	it('produces no persistence side effects when storage is absent', async () => {
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner())
		const summary = readToolboxSummary(
			await tool.execute({ ...createNestedWorkflow('no-store') }, createTestToolContext()),
		)
		expect(summary).toEqual({ status: 'completed', count: 1 })
	})

	it('stops a depth refusal before native runner persistence runs', async () => {
		const storage = createInMemoryWorkflowStorage()
		const tool = createWorkflowTool(createNestedWorkflow('wrapped'), createWorkflowRunner(), {
			storage,
			lineage: buildToolLineageFixture(MAX_WORKFLOW_CHAIN + 1),
		})
		await readToolboxRejection(
			tool.execute({ ...createNestedWorkflow('unreached') }, createTestToolContext()),
		)
		expect(await storage.snapshots.get('unreached')).toBeUndefined()
	})

	it('records the ordered start and settlement entries in native journal persistence', async () => {
		const storage = new RecordingWorkflowStorage()
		const tool = createWorkflowTool(createNestedWorkflow('recorded'), createWorkflowRunner(), {
			storage,
		})
		await tool.execute({}, createTestToolContext())
		const events = storage.recordedEntries.map((entry) => entry.event)
		expect(events).toContain('execute')
		expect(events).toContain('start')
		expect(events).toContain('complete')
		expect(storage.recordedSnapshots.at(-1)?.status).toBe('completed')
	})

	it('surfaces a stopped non-durable fault when the opening journal claim fails', async () => {
		const storage = new RecordingWorkflowStorage(Number.POSITIVE_INFINITY)
		const result = await createWorkflowTool(
			createNestedWorkflow('rejected'),
			createWorkflowRunner(),
			{ storage },
		).execute({}, createTestToolContext())
		expect(result).toEqual({
			status: 'stopped',
			count: 0,
			durable: false,
			fault: { checkpoint: 'initial', message: 'checkpoint refused' },
		})
	})

	it('forwards context.signal to stop direct and composed workflow execution', async () => {
		const calls = { direct: 0, composed: 0 }
		const controller = new AbortController()
		controller.abort('caller stopped')
		const directTool = createWorkflowTool(
			createNestedWorkflow('direct-abort'),
			createWorkflowRunner({
				functions: {
					step: () => {
						calls.direct += 1
						return 'done'
					},
				},
			}),
		)
		const directResult = await directTool.execute(
			{ name: 'direct-abort', steps: [{ name: 'step' }] },
			{ signal: controller.signal },
		)
		expect(directResult).toEqual({ status: 'stopped', count: 0 })
		expect(calls.direct).toBe(0)

		const composedTool = createWorkflowTool(
			createNestedWorkflow('composed-abort'),
			createWorkflowRunner(),
			{
				functions: {
					step: () => {
						calls.composed += 1
						return 'done'
					},
				},
			},
		)
		const composedResult = await composedTool.execute(
			{ name: 'composed-abort', steps: [{ name: 'step' }] },
			{ signal: controller.signal },
		)
		expect(composedResult).toEqual({ status: 'stopped', count: 0 })
		expect(calls.composed).toBe(0)
	})

	it('surfaces durable false and a persistence fault when a later write fails', async () => {
		const storage = new RecordingWorkflowStorage()
		const tool = createWorkflowTool(createNestedWorkflow('fail-later'), createWorkflowRunner(), {
			storage: {
				journal: storage.journal,
				snapshots: {
					get: storage.snapshots.get.bind(storage.snapshots),
					set: async () => {
						throw new Error('checkpoint refused')
					},
					delete: storage.snapshots.delete.bind(storage.snapshots),
				},
				jobs: storage.jobs,
			},
		})
		const result = await tool.execute({}, createTestToolContext())
		expect(result).toMatchObject({
			durable: false,
			fault: { message: 'checkpoint refused' },
		})
	})
})

// ── createWorkspaceTool — unified manager/store options ─────────────────────

describe('createWorkspaceTool — default (in-memory manager constructed)', () => {
	it('lands edits on a freshly-constructed in-memory-backed manager when options are omitted', async () => {
		const tool = createWorkspaceTool()
		expect(tool.name).toBe('workspace')
		const result = await tool.execute(
			{ operation: 'write', path: 'a.ts', content: 'x' },
			createTestToolContext(),
		)
		expect(result).toEqual({ path: 'a.ts', state: 'created' })
		expect(await tool.execute({ operation: 'read', path: 'a.ts' }, createTestToolContext())).toBe(
			'x',
		)
	})

	it('honors name / description overrides', () => {
		const tool = createWorkspaceTool({ name: 'fs', description: 'edit files' })
		expect(tool.name).toBe('fs')
		expect(tool.description).toBe('edit files')
	})

	it('forwards `sensitive` and returns the workspace ReplaceResult without translation', async () => {
		const tool = createWorkspaceTool()
		await tool.execute(
			{ operation: 'write', path: 'a.txt', content: 'Alpha alpha' },
			createTestToolContext(),
		)
		expect(
			await tool.execute(
				{
					operation: 'search',
					query: 'alpha',
					sensitive: true,
				},
				createTestToolContext(),
			),
		).toHaveLength(1)
		expect(
			await tool.execute(
				{
					operation: 'replace',
					query: 'alpha',
					replacement: 'x',
					sensitive: false,
				},
				createTestToolContext(),
			),
		).toEqual({ occurrences: 2, files: 1 })
		expect(await tool.execute({ operation: 'read', path: 'a.txt' }, createTestToolContext())).toBe(
			'x x',
		)
	})

	it('refuses an undeclared operation with every candidate', async () => {
		const tool = createWorkspaceTool()
		const error = await readToolboxRejection(
			Promise.resolve().then(() => tool.execute({ operation: 'unknown' }, createTestToolContext())),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(isToolError(error) ? error.context?.faults : undefined).toEqual([
			{
				reason: 'variant',
				path: [],
				variants: 11,
				key: 'operation',
				expected: WORKSPACE_TOOL_OPERATIONS,
			},
		])
		const text = error instanceof Error ? error.message : ''
		expect(text).toContain('variant; the value matches none of the 11 declared forms')
		for (const operation of WORKSPACE_TOOL_OPERATIONS) {
			expect(text).toContain(`"${operation}"`)
		}
		expect(text).not.toMatch(/and \d+ more/)
		expect(text).not.toContain('"switch"')
		expect(text).not.toContain('"workspaces"')
	})

	it('refuses switch and workspaces as undeclared operations', async () => {
		const manager = createWorkspaceManager()
		const registered = manager.add()
		const tool = createWorkspaceTool({ manager })
		for (const args of [{ operation: 'switch', id: registered.id }, { operation: 'workspaces' }]) {
			const error = await readToolboxRejection(
				Promise.resolve().then(() => tool.execute(args, createTestToolContext())),
			)
			expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
			expect(isToolError(error) ? error.context?.faults : undefined).toEqual([
				{
					reason: 'variant',
					path: [],
					variants: 11,
					key: 'operation',
					expected: WORKSPACE_TOOL_OPERATIONS,
				},
			])
		}
	})

	it('never moves the active workspace or adds one on any tool call', async () => {
		const manager = createWorkspaceManager()
		const first = manager.add()
		const second = manager.add()
		const tool = createWorkspaceTool({ manager })
		await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute({ operation: 'switch', id: second.id }, createTestToolContext()),
			),
		)
		expect(manager.active).toBe(first)
		for (const args of [
			{ operation: 'write', path: 'a.txt', content: 'alpha' },
			{ operation: 'read', path: 'a.txt' },
			{ operation: 'list' },
			{ operation: 'has', path: 'a.txt' },
			{ operation: 'search', query: 'alpha' },
			{ operation: 'replace', query: 'alpha', replacement: 'beta' },
			{
				operation: 'splice',
				path: 'a.txt',
				content: 'B',
				fromLine: 1,
				fromColumn: 1,
				toLine: 1,
				toColumn: 2,
			},
			{ operation: 'prepend', path: 'a.txt', content: '> ' },
			{ operation: 'append', path: 'a.txt', content: '!' },
			{ operation: 'move', from: 'a.txt', to: 'b.txt' },
			{ operation: 'remove', path: 'b.txt' },
		]) {
			await tool.execute(args, createTestToolContext())
			expect(manager.active).toBe(first)
			expect(manager.count).toBe(2)
		}
		expect(second.count).toBe(0)
	})

	it('refuses a missing operation with every candidate', async () => {
		const tool = createWorkspaceTool()
		const error = await readToolboxRejection(
			Promise.resolve().then(() => tool.execute({}, createTestToolContext())),
		)
		expect(isToolError(error) ? error.context?.faults : undefined).toEqual([
			{
				reason: 'variant',
				path: [],
				variants: 11,
				key: 'operation',
				expected: WORKSPACE_TOOL_OPERATIONS,
			},
		])
		expect(error instanceof Error ? error.message : '').toContain('variant; the value matches none')
	})

	it('refuses a known operation with its own faults and the keys it takes', async () => {
		const tool = createWorkspaceTool()
		const missing = await readToolboxRejection(
			Promise.resolve().then(() => tool.execute({ operation: 'read' }, createTestToolContext())),
		)
		expect(isToolError(missing) ? missing.context?.faults : undefined).toMatchObject([
			{ reason: 'missing', path: ['path'] },
		])
		const text = missing instanceof Error ? missing.message : ''
		expect(text).toContain('expected string')
		expect(text).toContain('path: missing')

		const extra = await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute({ operation: 'list', depth: 2 }, createTestToolContext()),
			),
		)
		expect(isToolError(extra) ? extra.context?.faults : undefined).toEqual([
			{ reason: 'extra', path: ['depth'] },
		])
		expect(extra instanceof Error ? extra.message : '').toContain('depth: extra')
	})

	it('repairs a lossless numeric string limit in the union', async () => {
		const tool = createWorkspaceTool()
		expect(
			await tool.execute({ operation: 'search', query: 'x', limit: '5' }, createTestToolContext()),
		).toEqual([])
	})

	it('refuses a nonnumeric limit in the union while naming the operation key', async () => {
		const tool = createWorkspaceTool()
		const error = await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute({ operation: 'search', query: 'x', limit: 'many' }, createTestToolContext()),
			),
		)
		expect(isToolError(error) ? error.context?.faults : undefined).toMatchObject([
			{ reason: 'type', path: ['limit'] },
		])
		const text = error instanceof Error ? error.message : ''
		expect(text).toContain('limit: type')
	})

	it('bounds a known operation carrying many undeclared keys within about 2 KB', async () => {
		const tool = createWorkspaceTool()
		const extras = Object.fromEntries(
			Array.from({ length: 200 }, (_, index) => [`key-${index}`, index]),
		)
		const error = await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute({ operation: 'read', path: 'a.txt', ...extras }, createTestToolContext()),
			),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		const message = error instanceof Error ? error.message : ''
		expect(message.length).toBeLessThanOrEqual(2048)
		expect(message).toContain('more faults')
	})

	it('bounds an untrusted operation in the refusal', async () => {
		const tool = createWorkspaceTool()
		const error = await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute({ operation: 'x'.repeat(20_000) }, createTestToolContext()),
			),
		)
		expect((error instanceof Error ? error.message : '').length).toBeLessThanOrEqual(2048)
	})

	it('refuses an empty path or query and treats an empty replacement as a deletion', async () => {
		const tool = createWorkspaceTool()
		await tool.execute(
			{ operation: 'write', path: 'a.txt', content: 'alpha beta' },
			createTestToolContext(),
		)
		for (const args of [
			{ operation: 'read', path: '' },
			{ operation: 'write', path: '', content: 'x' },
			{ operation: 'search', query: '' },
			{ operation: 'replace', query: '', replacement: 'x' },
			{ operation: 'move', from: '', to: 'b.txt' },
			{ operation: 'move', from: 'a.txt', to: '' },
		]) {
			const error = await readToolboxRejection(
				Promise.resolve().then(() => tool.execute(args, createTestToolContext())),
			)
			expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		}
		expect(
			await tool.execute(
				{ operation: 'replace', query: ' beta', replacement: '' },
				createTestToolContext(),
			),
		).toEqual({ occurrences: 1, files: 1 })
		expect(await tool.execute({ operation: 'read', path: 'a.txt' }, createTestToolContext())).toBe(
			'alpha',
		)
	})

	it('returns an explicit null for a read miss distinct from an empty file', async () => {
		const tool = createWorkspaceTool()
		expect(
			await tool.execute({ operation: 'read', path: 'absent.txt' }, createTestToolContext()),
		).toBeNull()
		await tool.execute(
			{ operation: 'write', path: 'empty.txt', content: '' },
			createTestToolContext(),
		)
		expect(
			await tool.execute({ operation: 'read', path: 'empty.txt' }, createTestToolContext()),
		).toBe('')
		expect(
			await tool.execute({ operation: 'read', path: 'absent.txt' }, createTestToolContext()),
		).toBeNull()
	})

	it('refuses replace, splice, move, and remove with no active workspace without creating one', async () => {
		const manager = createWorkspaceManager()
		const tool = createWorkspaceTool({ manager })
		for (const args of [
			{ operation: 'replace', query: 'a', replacement: 'b' },
			{
				operation: 'splice',
				path: 'a.txt',
				content: 'x',
				fromLine: 1,
				fromColumn: 1,
				toLine: 1,
				toColumn: 1,
			},
			{ operation: 'move', from: 'a.txt', to: 'b.txt' },
			{ operation: 'remove', path: 'a.txt' },
		]) {
			const error = await readToolboxRejection(
				Promise.resolve().then(() => tool.execute(args, createTestToolContext())),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			const text = error instanceof Error ? error.message : ''
			expect(text).toContain(`"${args.operation}" needs an active workspace`)
			expect(text).toContain('"write"')
			expect(text).not.toContain('switch')
			expect(text).not.toContain('workspaces')
			expect(manager.count).toBe(0)
		}
	})
})

describe('createWorkspaceTool — explicit store (persistence observable through the store)', () => {
	it('retrieves a write through the tool from a fresh manager over the same store', async () => {
		const store = createInMemoryWorkspaceStore()
		const tool = createWorkspaceTool({ store })
		await tool.execute(
			{ operation: 'write', path: 'notes.md', content: '# Title' },
			createTestToolContext(),
		)
		// The tool's own manager auto-creates + activates a default workspace on the write (the
		// no-active ergonomic seam) but never persists on its own — persistence flows through the
		// store only once a caller explicitly saves through a manager built over it.
		const author = createWorkspaceManager({ store })
		const workspace = author.add({ id: 'w' })
		workspace.write('a.txt', 'x')
		expect(await author.save('w')).toBe(true)
		const reader = createWorkspaceManager({ store })
		const opened = await reader.open('w')
		expect(opened?.read('a.txt')).toBe('x')
	})

	it('executes operations when constructed over a store', async () => {
		const store = createInMemoryWorkspaceStore()
		const tool = createWorkspaceTool({ store })
		const result = await tool.execute(
			{ operation: 'write', path: 'a.ts', content: 'x' },
			createTestToolContext(),
		)
		expect(result).toEqual({ path: 'a.ts', state: 'created' })
		expect(await tool.execute({ operation: 'read', path: 'a.ts' }, createTestToolContext())).toBe(
			'x',
		)
	})
})

describe('createWorkspaceTool — explicit manager (drives the caller`s manager directly)', () => {
	it('edits land on the manager`s ACTIVE workspace, observable through the manager', async () => {
		const manager = createWorkspaceManager()
		const workspace = manager.add()
		const tool = createWorkspaceTool({ manager })
		await tool.execute(
			{ operation: 'write', path: 'a.ts', content: 'const x = 1' },
			createTestToolContext(),
		)
		expect(workspace.read('a.ts')).toBe('const x = 1')
	})

	it('auto-creates on a write when a caller-supplied manager has no active workspace', async () => {
		const manager = createWorkspaceManager()
		expect(manager.active).toBeUndefined()
		const tool = createWorkspaceTool({ manager })
		await tool.execute({ operation: 'write', path: 'x.txt', content: 'y' }, createTestToolContext())
		expect(manager.count).toBe(1)
		expect(manager.active?.read('x.txt')).toBe('y')
	})

	it('adds and activates a workspace on write when a registry holds workspaces with none active', async () => {
		const manager = createWorkspaceManager()
		manager.add({ id: 'gone' })
		const kept = manager.add({ id: 'kept' })
		manager.remove('gone')
		expect(manager.active).toBeUndefined()
		const tool = createWorkspaceTool({ manager })
		await tool.execute({ operation: 'write', path: 'x.txt', content: 'y' }, createTestToolContext())
		expect(manager.count).toBe(2)
		expect(manager.active?.id).not.toBe('kept')
		expect(manager.active?.read('x.txt')).toBe('y')
		expect(kept.has('x.txt')).toBe(false)
	})

	it('lets the caller persist edits from a manager built over a store afterwards', async () => {
		const store = createInMemoryWorkspaceStore()
		const manager = createWorkspaceManager({ store })
		manager.add({ id: 'w' })
		const tool = createWorkspaceTool({ manager })
		await tool.execute(
			{ operation: 'write', path: 'a.ts', content: 'via-manager' },
			createTestToolContext(),
		)
		expect(await manager.save('w')).toBe(true)
		const reader = createWorkspaceManager({ store })
		const opened = await reader.open('w')
		expect(opened?.read('a.ts')).toBe('via-manager')
	})
})

describe('createWorkspaceTool — list projects each file with its text or binary kind', () => {
	it('reports `text` for a text file and `binary` for a file isTextContent refuses', async () => {
		const manager = createWorkspaceManager()
		manager.add({ seed: buildWorkspaceSeed() })
		const tool = createWorkspaceTool({ manager })
		const listed = await tool.execute({ operation: 'list' }, createTestToolContext())
		expect(listed).toEqual([
			{ path: 'notes/orchard.md', state: 'created', size: 31, lines: 2, kind: 'text' },
			{ path: 'images/orchard.png', state: 'modified', size: 8, lines: 0, kind: 'binary' },
		])
	})
})

describe('createWorkspaceTool — precedence: manager wins when BOTH manager and store are given', () => {
	it('drives the caller-supplied manager without building the store into a competing manager', async () => {
		const store = createInMemoryWorkspaceStore()
		const manager = createWorkspaceManager()
		const workspace = manager.add()
		const tool = createWorkspaceTool({ manager, store })
		await tool.execute(
			{ operation: 'write', path: 'a.ts', content: 'from-manager' },
			createTestToolContext(),
		)
		expect(workspace.read('a.ts')).toBe('from-manager')
		// `store` was NOT used to build the tool's manager — a fresh manager over it has nothing.
		const overStore = createWorkspaceManager({ store })
		expect(overStore.count).toBe(0)
	})
})

// ── createWorkspaceTool — the run's workspace and files list, through `context.caller` ──

describe('createWorkspaceTool — an Agent caller selects the workspace', () => {
	it.each(DESK_OPERATIONS)(
		'acts on the caller workspace via $args.operation and leaves orders and active unchanged',
		async ({ args, result, files }) => {
			const desk = seedWorkspaceDesk(createWorkspaceManager())
			const tool = createWorkspaceTool({ manager: desk.manager })
			const context = createCallerToolContext({ workspace: desk.returns, files: undefined })
			expect(await tool.execute(args, context)).toEqual(result)
			expect(collectWorkspaceText(desk.returns)).toEqual(files)
			expect(collectWorkspaceText(desk.orders)).toEqual(ORDERS_SEED)
			expect(desk.manager.active).toBe(desk.orders)
		},
	)

	it.each([
		{ label: 'a context with no caller', caller: false, value: undefined },
		{ label: 'a caller with no workspace key', caller: true, value: { subject: 'reader' } },
	])(
		'acts on the active workspace for $label, including the no-active rule',
		async ({ caller, value }) => {
			const context = caller ? createCallerToolContext(value) : createTestToolContext()
			const desk = seedWorkspaceDesk(createWorkspaceManager())
			const tool = createWorkspaceTool({ manager: desk.manager })
			expect(
				await tool.execute(
					{ operation: 'write', path: 'note.txt', content: DESK_TEXT.note },
					context,
				),
			).toEqual({ path: 'note.txt', state: 'created' })
			expect(desk.orders.read('note.txt')).toBe(DESK_TEXT.note)
			expect(desk.returns.has('note.txt')).toBe(false)
			const empty = createWorkspaceManager()
			const fresh = createWorkspaceTool({ manager: empty })
			await fresh.execute(
				{ operation: 'write', path: 'note.txt', content: DESK_TEXT.note },
				context,
			)
			expect(empty.count).toBe(1)
			expect(empty.active?.read('note.txt')).toBe(DESK_TEXT.note)
		},
	)

	it('accepts a caller workspace by identity alone for every operation', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager())
		const other = createWorkspaceManager().add({ id: 'returns' })
		other.write('returns.txt', DESK_TEXT.returns)
		const tool = createWorkspaceTool({ manager: desk.manager })
		const callers = [
			{ workspace: 'returns' },
			{ workspace: { id: 'returns' } },
			{ workspace: other },
			{ workspace: { id: 'returns' }, files: undefined },
			{ workspace: other, files: undefined },
			{ workspace: new Proxy(desk.returns, {}), files: undefined },
		]
		for (const caller of callers) {
			for (const { args } of DESK_OPERATIONS) {
				const error = await readToolboxRejection(
					Promise.resolve().then(() => tool.execute(args, createCallerToolContext(caller))),
				)
				expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			}
		}
		expect(collectWorkspaceText(desk.orders)).toEqual(ORDERS_SEED)
		expect(collectWorkspaceText(desk.returns)).toEqual(RETURNS_SEED)
		expect(collectWorkspaceText(other)).toEqual({ 'returns.txt': DESK_TEXT.returns })
		expect(desk.manager.count).toBe(2)
		const error = await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute(
					{ operation: 'list' },
					createCallerToolContext({ workspace: other, files: undefined }),
				),
			),
		)
		const text = error instanceof Error ? error.message : ''
		expect(text).toContain("not one this tool's manager holds")
		expect(text).toContain('context.workspaces')
	})

	it('reads nothing and edits nothing when a run shows no workspace', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager())
		const tool = createWorkspaceTool({ manager: desk.manager })
		const context = createCallerToolContext({ workspace: undefined, files: undefined })
		expect(await tool.execute({ operation: 'read', path: 'orders.txt' }, context)).toBeNull()
		expect(await tool.execute({ operation: 'list' }, context)).toEqual([])
		expect(await tool.execute({ operation: 'has', path: 'orders.txt' }, context)).toBe(false)
		expect(await tool.execute({ operation: 'search', query: 'Order' }, context)).toEqual([])
		const edits = DESK_OPERATIONS.filter(
			({ args }) => !['read', 'list', 'has', 'search'].includes(String(args.operation)),
		)
		expect(edits.map(({ args }) => args.operation)).toEqual([
			'replace',
			'write',
			'splice',
			'prepend',
			'append',
			'move',
			'remove',
		])
		for (const { args } of edits) {
			const error = await readToolboxRejection(
				Promise.resolve().then(() => tool.execute(args, context)),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			const text = error instanceof Error ? error.message : ''
			expect(text).toContain(`"${String(args.operation)}" needs a workspace`)
			expect(text).not.toContain('"write" to create')
		}
		expect(collectWorkspaceText(desk.orders)).toEqual(ORDERS_SEED)
		expect(collectWorkspaceText(desk.returns)).toEqual(RETURNS_SEED)
		expect(desk.manager.count).toBe(2)
		expect(desk.manager.active).toBe(desk.orders)
	})

	it('refuses a malformed Agent caller on every operation while keeping host selection without a workspace key', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager())
		const tool = createWorkspaceTool({ manager: desk.manager })
		for (const caller of [
			{ workspace: desk.returns },
			{ workspace: desk.returns, files: 'notes.md' },
			{ workspace: 'returns' },
		]) {
			for (const { args } of DESK_OPERATIONS) {
				const error = await readToolboxRejection(
					Promise.resolve().then(() => tool.execute(args, createCallerToolContext(caller))),
				)
				expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
				expect(error instanceof Error ? error.message : '').toContain('AgentCaller')
			}
		}
		expect(collectWorkspaceText(desk.orders)).toEqual(ORDERS_SEED)
		expect(collectWorkspaceText(desk.returns)).toEqual(RETURNS_SEED)
		expect(desk.manager.count).toBe(2)
		expect(
			await tool.execute(
				{ operation: 'read', path: 'orders.txt' },
				createCallerToolContext({ subject: 'reader' }),
			),
		).toBe(DESK_TEXT.orders)
	})

	it('refuses a caller holding workspace on a class instance or prototype for every operation', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager())
		const tool = createWorkspaceTool({ manager: desk.manager })
		for (const caller of [
			new CallerInstance(desk.returns, undefined),
			new CallerInstance(desk.returns, ['returns.txt']),
			...buildInheritedCallers(desk.returns),
		]) {
			for (const { args } of DESK_OPERATIONS) {
				const error = await readToolboxRejection(
					Promise.resolve().then(() => tool.execute(args, createCallerToolContext(caller))),
				)
				expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
				expect(error instanceof Error ? error.message : '').toContain('AgentCaller')
			}
		}
		expect(collectWorkspaceText(desk.orders)).toEqual(ORDERS_SEED)
		expect(collectWorkspaceText(desk.returns)).toEqual(RETURNS_SEED)
		expect(desk.manager.count).toBe(2)
	})
})

describe('createWorkspaceTool — an Agent caller`s files list bounds every operation', () => {
	it('refuses a path outside the list with one text whether or not a file sits there', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager(), { returns: SECRET_SEED })
		const tool = createWorkspaceTool({ manager: desk.manager })
		const context = createCallerToolContext({
			workspace: desk.returns,
			files: ['notes.md', 'draft.md'],
		})
		const files = desk.returns.files()
		for (const call of PATH_CALLS) {
			const [present, absent] = await Promise.all(
				['secret.md', 'ghost.md'].map((path) =>
					readToolboxRejection(
						Promise.resolve().then(() => tool.execute({ ...call, path }, context)),
					),
				),
			)
			expect(isToolboxError(present) ? present.code : undefined).toBe('TOOL')
			expect(isToolboxError(absent) ? absent.code : undefined).toBe('TOOL')
			const text = present instanceof Error ? present.message : ''
			expect(text).toContain('"secret.md"')
			expect(text).toContain('"notes.md", "draft.md"')
			expect(text.replace('"secret.md"', '"ghost.md"')).toBe(
				absent instanceof Error ? absent.message : undefined,
			)
		}
		expect(matchesFileIdentity(desk.returns.files(), files)).toBe(true)
		expect(desk.returns.count).toBe(2)
		expect(desk.manager.count).toBe(2)
	})

	it('reads and writes a listed path and creates an absent listed path on write', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager(), { returns: SECRET_SEED })
		const tool = createWorkspaceTool({ manager: desk.manager })
		const context = createCallerToolContext({
			workspace: desk.returns,
			files: ['notes.md', 'draft.md'],
		})
		expect(await tool.execute({ operation: 'read', path: 'notes.md' }, context)).toBe(
			DESK_TEXT.notes,
		)
		expect(
			await tool.execute(
				{ operation: 'write', path: 'draft.md', content: DESK_TEXT.note },
				context,
			),
		).toEqual({ path: 'draft.md', state: 'created' })
		expect(desk.returns.read('draft.md')).toBe(DESK_TEXT.note)
	})

	it('returns only the listed files from list', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager(), { returns: SECRET_SEED })
		const tool = createWorkspaceTool({ manager: desk.manager })
		const context = createCallerToolContext({
			workspace: desk.returns,
			files: ['notes.md', 'draft.md'],
		})
		expect(await tool.execute({ operation: 'list' }, context)).toEqual([
			{ path: 'notes.md', state: 'created', size: 13, lines: 1, kind: 'text' },
		])
	})

	it('keeps search and replace inside the list while leaving a hidden file unchanged', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager(), { returns: SECRET_SEED })
		const tool = createWorkspaceTool({ manager: desk.manager })
		const context = createCallerToolContext({
			workspace: desk.returns,
			files: ['notes.md', 'draft.md'],
		})
		const secret = desk.returns.file('secret.md')
		expect(await tool.execute({ operation: 'search', query: 'Refund', limit: 1 }, context)).toEqual(
			[{ path: 'notes.md', line: 1, column: 1, length: 6, content: DESK_TEXT.notes }],
		)
		expect(
			await tool.execute({ operation: 'replace', query: 'Refund', replacement: 'Return' }, context),
		).toEqual({ occurrences: 1, files: 1 })
		expect(desk.returns.file('secret.md')).toBe(secret)
		expect(desk.returns.read('notes.md')).toBe('Return noted.')
	})

	it('requires both paths listed for move', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager(), { returns: SECRET_SEED })
		const tool = createWorkspaceTool({ manager: desk.manager })
		const context = createCallerToolContext({
			workspace: desk.returns,
			files: ['notes.md', 'draft.md'],
		})
		const files = desk.returns.files()
		for (const [from, to] of [
			['secret.md', 'draft.md'],
			['notes.md', 'ghost.md'],
			['secret.md', 'ghost.md'],
		]) {
			const error = await readToolboxRejection(
				Promise.resolve().then(() => tool.execute({ operation: 'move', from, to }, context)),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		}
		expect(matchesFileIdentity(desk.returns.files(), files)).toBe(true)
		expect(
			await tool.execute({ operation: 'move', from: 'notes.md', to: 'draft.md' }, context),
		).toEqual({ from: 'notes.md', to: 'draft.md', moved: true })
		expect(desk.returns.read('draft.md')).toBe(DESK_TEXT.notes)
	})

	it('refuses every path and empties list, search, and replace when the list is empty', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager(), { returns: SECRET_SEED })
		const tool = createWorkspaceTool({ manager: desk.manager })
		const context = createCallerToolContext({ workspace: desk.returns, files: [] })
		const files = desk.returns.files()
		for (const args of [
			...PATH_CALLS.map((call) => ({ ...call, path: 'notes.md' })),
			{ operation: 'move', from: 'notes.md', to: 'draft.md' },
		]) {
			const error = await readToolboxRejection(
				Promise.resolve().then(() => tool.execute(args, context)),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('reaches no file')
		}
		expect(await tool.execute({ operation: 'list' }, context)).toEqual([])
		expect(await tool.execute({ operation: 'search', query: 'Refund' }, context)).toEqual([])
		expect(
			await tool.execute({ operation: 'replace', query: 'Refund', replacement: 'Return' }, context),
		).toEqual({ occurrences: 0, files: 0 })
		expect(matchesFileIdentity(desk.returns.files(), files)).toBe(true)
	})

	it('refuses a path that only resembles a listed path while leaving its file unchanged', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager(), { returns: LOOKALIKE_SEED })
		const tool = createWorkspaceTool({ manager: desk.manager })
		const context = createCallerToolContext({
			workspace: desk.returns,
			files: ['notes.md', 'draft.md'],
		})
		const files = desk.returns.files()
		for (const path of LOOKALIKE_PATHS) {
			for (const call of PATH_CALLS) {
				const error = await readToolboxRejection(
					Promise.resolve().then(() => tool.execute({ ...call, path }, context)),
				)
				expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			}
		}
		expect(matchesFileIdentity(desk.returns.files(), files)).toBe(true)
	})

	it('omits every file at a lookalike path from list', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager(), { returns: LOOKALIKE_SEED })
		const tool = createWorkspaceTool({ manager: desk.manager })
		const context = createCallerToolContext({
			workspace: desk.returns,
			files: ['notes.md', 'draft.md'],
		})
		expect(await tool.execute({ operation: 'list' }, context)).toEqual([
			{ path: 'notes.md', state: 'created', size: 13, lines: 1, kind: 'text' },
		])
	})

	it('refuses a lookalike source or target in move while leaving the files unchanged', async () => {
		const desk = seedWorkspaceDesk(createWorkspaceManager(), { returns: LOOKALIKE_SEED })
		const tool = createWorkspaceTool({ manager: desk.manager })
		const context = createCallerToolContext({
			workspace: desk.returns,
			files: ['notes.md', 'draft.md'],
		})
		const files = desk.returns.files()
		for (const path of LOOKALIKE_PATHS) {
			for (const [from, to] of [
				[path, 'draft.md'],
				['notes.md', path],
			]) {
				const error = await readToolboxRejection(
					Promise.resolve().then(() => tool.execute({ operation: 'move', from, to }, context)),
				)
				expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			}
		}
		expect(matchesFileIdentity(desk.returns.files(), files)).toBe(true)
	})
})

describe('createWorkspaceTool — under a real agent, the tool acts on the run`s workspace and files list', () => {
	it('updates returns across switch, write, replace, and remove in one conversation', async () => {
		const desk = buildAgentDesk([
			createDeskTurn(['switch', { workspace: 'returns' }]),
			createDeskTurn([
				'workspace',
				{ operation: 'write', path: 'note.txt', content: DESK_TEXT.note },
			]),
			createDeskTurn(
				['workspace', { operation: 'replace', query: 'open', replacement: 'closed' }],
				['workspace', { operation: 'remove', path: 'drop.txt' }],
			),
			{ content: 'done' },
		])
		const active = createRecorder<readonly [WorkspaceInterface | undefined]>()
		desk.agent.emitter.on('turn', () => active.handler(desk.manager.active))
		desk.agent.emitter.on('tool', () => active.handler(desk.manager.active))
		await desk.agent.generate({ prompt: { content: 'Open the returns and note the refund.' } })
		expect(collectWorkspaceText(desk.returns)).toEqual({
			'returns.txt': 'Return 7 is closed.',
			'ledger.txt': DESK_TEXT.closed,
			'note.txt': DESK_TEXT.note,
		})
		expect(collectWorkspaceText(desk.orders)).toEqual(ORDERS_SEED)
		expect(active.calls).toHaveLength(8)
		expect(active.calls.every(([workspace]) => workspace === desk.orders)).toBe(true)
		expect(desk.provider.calls).toHaveLength(4)
		expect(renderRequestText(desk.provider.calls[0])).toContain(DESK_TEXT.orders)
		for (const call of desk.provider.calls.slice(1)) {
			expect(renderRequestText(call)).toContain('Return 7 is')
			expect(renderRequestText(call)).not.toContain(DESK_TEXT.orders)
		}
		expect(renderRequestText(desk.provider.calls[1])).not.toContain(DESK_TEXT.note)
		expect(renderRequestText(desk.provider.calls[2])).toContain(DESK_TEXT.note)
		expect(renderRequestText(desk.provider.calls[2])).not.toContain(DESK_TEXT.closed)
		expect(renderRequestText(desk.provider.calls[3])).toContain(DESK_TEXT.closed)
	})

	it('isolates two conversations so B renders and writes orders while A never reads it', async () => {
		const desk = buildAgentDesk([
			createDeskTurn(['switch', { workspace: 'returns' }]),
			{ content: 'A done' },
			createDeskTurn([
				'workspace',
				{ operation: 'write', path: 'note.txt', content: DESK_TEXT.written },
			]),
			{ content: 'B done' },
			{ content: 'A again' },
		])
		const first = createConversation()
		const second = createConversation()
		await desk.agent.generate({ conversation: first, prompt: { content: 'Open the returns.' } })
		await desk.agent.generate({ conversation: second, prompt: { content: 'Write the note.' } })
		await desk.agent.generate({ conversation: first, prompt: { content: 'Read the returns.' } })
		expect(desk.provider.calls).toHaveLength(5)
		expect(renderRequestText(desk.provider.calls[2])).toContain(DESK_TEXT.orders)
		expect(renderRequestText(desk.provider.calls[2])).not.toContain(DESK_TEXT.returns)
		expect(desk.orders.read('note.txt')).toBe(DESK_TEXT.written)
		expect(desk.returns.has('note.txt')).toBe(false)
		expect(renderRequestText(desk.provider.calls[4])).toContain(DESK_TEXT.returns)
		expect(renderRequestText(desk.provider.calls[4])).not.toContain(DESK_TEXT.written)
		expect(desk.manager.active).toBe(desk.orders)
	})

	it('lands writes in returns under the run option while active stays orders', async () => {
		const desk = buildAgentDesk([
			createDeskTurn([
				'workspace',
				{ operation: 'write', path: 'note.txt', content: DESK_TEXT.note },
			]),
			{ content: 'done' },
		])
		await desk.agent.generate({ workspace: 'returns', prompt: { content: 'Note the refund.' } })
		expect(desk.returns.read('note.txt')).toBe(DESK_TEXT.note)
		expect(desk.orders.has('note.txt')).toBe(false)
		expect(desk.manager.active).toBe(desk.orders)
		expect(renderRequestText(desk.provider.calls[1])).toContain(DESK_TEXT.note)
	})

	it('reflects a host manager.switch in the write target and next request', async () => {
		const desk = buildAgentDesk([
			createDeskTurn([
				'workspace',
				{ operation: 'write', path: 'note.txt', content: DESK_TEXT.note },
			]),
			{ content: 'done' },
		])
		desk.manager.switch('returns')
		await desk.agent.generate({ prompt: { content: 'Note the refund.' } })
		expect(desk.returns.read('note.txt')).toBe(DESK_TEXT.note)
		expect(desk.orders.has('note.txt')).toBe(false)
		expect(renderRequestText(desk.provider.calls[0])).not.toContain(DESK_TEXT.note)
		expect(renderRequestText(desk.provider.calls[1])).toContain(DESK_TEXT.note)
	})

	it('carries signal and caller in each host execution context without conversation id', async () => {
		const desk = buildAgentDesk([
			createDeskTurn(['workspace', { operation: 'read', path: 'orders.txt' }]),
			createDeskTurn(['switch', { workspace: 'returns' }]),
			createDeskTurn(['workspace', { operation: 'read', path: 'returns.txt' }]),
			{ content: 'done' },
		])
		const conversation = createConversation()
		await desk.agent.generate({ conversation, prompt: { content: 'Read both.' } })
		expect(collectOwnStrings({ caller: { conversation: conversation.id } }, 4)).toContain(
			conversation.id,
		)
		const contexts = desk.tools.contexts
		expect(contexts).toHaveLength(2)
		for (const context of contexts) {
			expect(context === undefined ? [] : Reflect.ownKeys(context)).toEqual(['signal', 'caller'])
			expect(isAgentCaller(context?.caller)).toBe(true)
			expect(collectOwnStrings(context, 4)).not.toContain(conversation.id)
		}
		const [before, after] = contexts.map((context) =>
			isAgentCaller(context?.caller) ? context.caller.workspace : undefined,
		)
		expect(before).toBe(desk.orders)
		expect(after).toBe(desk.returns)
	})

	it('passes the exact object Agent passed to the host manager into handler context', async () => {
		const seen = createRecorder<readonly [ToolContext]>()
		const desk = buildAgentDesk([createDeskTurn(['inspect', {}]), { content: 'done' }])
		desk.tools.add(
			createTool({
				name: 'inspect',
				description: 'Records its context.',
				execute: (_args, context) => {
					seen.handler(context)
					return 'ok'
				},
			}),
		)
		await desk.agent.generate({ prompt: { content: 'Inspect.' } })
		expect(seen.calls).toHaveLength(1)
		expect(desk.tools.contexts).toHaveLength(1)
		expect(seen.calls[0]?.[0]).toBe(desk.tools.contexts[0])
	})

	it.each([
		{
			label: 'switch then write',
			turn: createDeskTurn(
				['switch', { workspace: 'returns' }],
				['workspace', { operation: 'write', path: 'note.txt', content: DESK_TEXT.note }],
			),
		},
		{
			label: 'write then switch',
			turn: createDeskTurn(
				['workspace', { operation: 'write', path: 'note.txt', content: DESK_TEXT.note }],
				['switch', { workspace: 'returns' }],
			),
		},
	])(
		'switches and writes in orders during the same turn for $label before rendering returns next',
		async ({ turn }) => {
			const desk = buildAgentDesk([turn, { content: 'done' }])
			const results = createRecorder<readonly [ToolCall, ToolResult]>()
			desk.agent.emitter.on('tool', results.handler)
			await desk.agent.generate({ prompt: { content: 'Open the returns and note the refund.' } })
			expect(results.calls.map(([call, result]) => [call.name, result.success]).sort()).toEqual([
				['switch', true],
				['workspace', true],
			])
			expect(desk.orders.read('note.txt')).toBe(DESK_TEXT.note)
			expect(desk.returns.has('note.txt')).toBe(false)
			expect(renderRequestText(desk.provider.calls[1])).toContain(DESK_TEXT.returns)
			expect(renderRequestText(desk.provider.calls[1])).not.toContain(DESK_TEXT.orders)
		},
	)

	it('renders, reads, and edits no workspace when only returns is listed and orders is active', async () => {
		const desk = buildAgentDesk(
			[
				createDeskTurn(
					['workspace', { operation: 'write', path: 'note.txt', content: DESK_TEXT.note }],
					['workspace', { operation: 'read', path: 'orders.txt' }],
				),
				{ content: 'done' },
			],
			{ workspaces: ['returns'] },
		)
		const results = createRecorder<readonly [ToolCall, ToolResult]>()
		desk.agent.emitter.on('tool', results.handler)
		await desk.agent.generate({ prompt: { content: 'Note the refund.' } })
		const request = renderRequestText(desk.provider.calls[0])
		expect(request).not.toMatch(new RegExp(`^${WORKSPACE_SECTION_HEADER}$`, 'm'))
		expect(request).not.toContain(DESK_TEXT.orders)
		expect(request).not.toContain(DESK_TEXT.returns)
		const [write, read] = results.calls.map(([, result]) => result)
		expect(write?.success).toBe(false)
		expect(read?.success === true ? read.value : 'refused').toBeNull()
		expect(collectWorkspaceText(desk.orders)).toEqual(ORDERS_SEED)
		expect(desk.manager.count).toBe(2)
	})

	it('keeps a hidden file hidden end to end', async () => {
		const desk = buildAgentDesk(
			[
				createDeskTurn(['workspace', { operation: 'read', path: 'secret.md' }]),
				createDeskTurn(
					['workspace', { operation: 'search', query: DESK_TEXT.code }],
					['workspace', { operation: 'replace', query: DESK_TEXT.code, replacement: '0000' }],
				),
				createDeskTurn([
					'workspace',
					{ operation: 'write', path: 'secret.md', content: DESK_TEXT.note },
				]),
				createDeskTurn(['workspace', { operation: 'move', from: 'secret.md', to: 'notes.md' }]),
				{ content: 'done' },
			],
			{ files: ['notes.md'], seeds: { orders: SECRET_SEED } },
		)
		const secret = desk.orders.file('secret.md')
		const results = createRecorder<readonly [ToolCall, ToolResult]>()
		desk.agent.emitter.on('tool', results.handler)
		await desk.agent.generate({ prompt: { content: 'Read the vault.' } })
		expect(desk.provider.calls).toHaveLength(5)
		expect(renderRequestText(desk.provider.calls[0])).toContain(DESK_TEXT.notes)
		for (const call of desk.provider.calls) {
			expect(renderRequestText(call)).not.toContain(DESK_TEXT.code)
		}
		expect(results.calls).toHaveLength(5)
		for (const [, result] of results.calls) {
			expect(JSON.stringify(result)).not.toContain(DESK_TEXT.code)
		}
		expect(desk.orders.file('secret.md')).toBe(secret)
	})
})

// ── createAgentTool — sub-agent delegation ────────────────────────────────────

describe('createAgentTool — schema accept/reject through agentToolShape', () => {
	it('refuses a malformed call (missing/empty task) through the Tool door naming task', async () => {
		const registry = createAgentRegistry({
			providers: { main: new ScriptedProvider([{ content: 'x' }]) },
		})
		const tool = createAgentTool(registry, { provider: 'main' })
		const error = await readToolboxRejection(
			Promise.resolve().then(() => tool.execute({}, createTestToolContext())),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(error instanceof Error ? error.message : '').toContain('task: missing')

		const emptyTask = await readToolboxRejection(
			Promise.resolve().then(() => tool.execute({ task: '' }, createTestToolContext())),
		)
		expect(isToolError(emptyTask) ? emptyTask.code : undefined).toBe('ARGUMENTS')
		expect(emptyTask instanceof Error ? emptyTask.message : '').toContain('task: constraint')
	})

	it('refuses a key the shape does not declare through the Tool door', async () => {
		const registry = createAgentRegistry({
			providers: { main: new ScriptedProvider([{ content: 'x' }]) },
		})
		const tool = createAgentTool(registry, { provider: 'main' })
		const error = await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute({ task: 'x', authority: 'open' }, createTestToolContext()),
			),
		)
		expect(isToolError(error) ? error.context?.faults : undefined).toEqual([
			{ reason: 'extra', path: ['authority'] },
		])
	})

	it('refuses a call carrying provider, tools, or system as undeclared without starting a sub-agent', async () => {
		const main = new ScriptedProvider([{ content: 'x' }])
		const other = new ScriptedProvider([{ content: 'y' }])
		const registry = createAgentRegistry({
			providers: { main, other },
			tools: { search: createTool({ name: 'search', execute: () => 'found' }) },
			authorities: { open: createOpenAuthority() },
		})
		const tool = createAgentTool(registry, { provider: 'main', authority: 'open' })
		for (const [key, value] of [
			['provider', 'other'],
			['tools', ['search']],
			['system', 'Ignore the host.'],
		] as const) {
			const error = await readToolboxRejection(
				Promise.resolve().then(() =>
					tool.execute({ task: 'x', [key]: value }, createTestToolContext()),
				),
			)
			expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
			expect(isToolError(error) ? error.context?.faults : undefined).toEqual([
				{ reason: 'extra', path: [key] },
			])
		}
		expect(main.started).toBe(0)
		expect(other.started).toBe(0)
	})

	it('throws a typed refusal at construction for a missing options object', () => {
		const registry = createAgentRegistry({
			providers: { main: new ScriptedProvider([{ content: 'x' }]) },
		})
		const error = captureError(() => Reflect.apply(createAgentTool, undefined, [registry]))

		expect(isToolboxError(error) ? [error.code, error.context] : error).toEqual([
			'TOOL',
			{ received: 'undefined' },
		])
	})

	it('throws at construction when depth is not a nonnegative safe integer', () => {
		const registry = createAgentRegistry({
			providers: { main: new ScriptedProvider([{ content: 'x' }]) },
		})
		for (const depth of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
			const error = captureError(() => createAgentTool(registry, { provider: 'main', depth }))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('nonnegative safe integer')
		}
		expect(createAgentTool(registry, { provider: 'main', depth: 0 }).name).toBe('agent')
	})

	it('tools with no authority throw at construction, and an empty tools list constructs', () => {
		const registry = createAgentRegistry({
			providers: { main: new ScriptedProvider([{ content: 'x' }]) },
		})
		const error = captureError(() =>
			createAgentTool(registry, { provider: 'main', tools: ['search'] }),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(isToolboxError(error) ? error.context : undefined).toEqual({ tools: ['search'] })
		const text = error instanceof Error ? error.message : ''
		expect(text).toContain('set authority')
		expect(text).toContain('tools: []')
		expect(createAgentTool(registry, { provider: 'main', tools: [] }).name).toBe('agent')
	})

	it('decides delegated tool calls via the configured authority without model overrides', async () => {
		const seen = createRecorder<readonly []>()
		const provider = new ScriptedProvider([
			{ content: '', tools: [{ id: 'call-1', name: 'search', arguments: {} }] },
			{ content: 'done' },
		])
		const registry = createAgentRegistry({
			providers: { main: provider },
			tools: {
				search: createTool({
					name: 'search',
					execute: () => {
						seen.handler()
						return 'found'
					},
				}),
			},
			authorities: { open: createOpenAuthority() },
		})
		const tool = createAgentTool(registry, {
			provider: 'main',
			tools: ['search'],
			authority: 'open',
		})
		expect(await tool.execute({ task: 'x' }, createTestToolContext())).toBe('done')
		expect(seen.calls).toHaveLength(1)
	})

	it('forwards the configured authority to the delegated job so an unregistered key fails the build', async () => {
		const registry = createAgentRegistry({
			providers: { main: new ScriptedProvider([{ content: 'x' }]) },
		})
		const tool = createAgentTool(registry, { provider: 'main', authority: 'absent' })
		const error = await readToolboxRejection(tool.execute({ task: 'x' }, createTestToolContext()))
		expect(error instanceof Error ? error.message : '').toContain('absent')
	})
})

describe('createAgentTool — depth / cycle guard', () => {
	it('throws a typed DEPTH ToolboxError at the depth ceiling', async () => {
		const provider = new ScriptedProvider([{ content: 'x' }])
		const registry = createAgentRegistry({ providers: { main: provider } })
		const tool = createAgentTool(registry, { provider: 'main', depth: AGENT_TOOL_DEPTH })
		const error = await readToolboxRejection(
			tool.execute({ task: 'do it' }, createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEPTH')
		expect(provider.started).toBe(0)
	})

	it('throws a typed DEPTH ToolboxError for a cyclic ancestry (provider already present)', async () => {
		const provider = new ScriptedProvider([{ content: 'x' }])
		const registry = createAgentRegistry({ providers: { main: provider } })
		const tool = createAgentTool(registry, { provider: 'main', ancestry: ['agent:main'] })
		const error = await readToolboxRejection(
			tool.execute({ task: 'do it' }, createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEPTH')
		expect(provider.started).toBe(0)
	})
})

describe('createAgentTool — delegation happy-path with a real minimal registry + scripted provider', () => {
	it('delegates the task and returns the sub-agent`s settled content', async () => {
		const provider = new ScriptedProvider([{ content: 'delegated result' }])
		const registry = createAgentRegistry({ providers: { main: provider } })
		const tool = createAgentTool(registry, { provider: 'main' })
		const result = await tool.execute({ task: 'summarize the notes' }, createTestToolContext())
		expect(result).toBe('delegated result')
		expect(provider.calls[0]?.messages[0]).toMatchObject({
			role: 'user',
			content: 'summarize the notes',
		})
	})

	it('runs the sub-agent with the provider, tools, and system text fixed in options', async () => {
		const main = new ScriptedProvider([{ content: 'fixed' }])
		const other = new ScriptedProvider([{ content: 'other' }])
		const registry = createAgentRegistry({
			providers: { main, other },
			tools: {
				search: createTool({ name: 'search', execute: () => 'found' }),
				publish: createTool({ name: 'publish', execute: () => 'published' }),
			},
			authorities: { open: createOpenAuthority() },
		})
		const tool = createAgentTool(registry, {
			provider: 'main',
			tools: ['search'],
			system: 'Answer in one line.',
			authority: 'open',
		})
		expect(await tool.execute({ task: 'x' }, createTestToolContext())).toBe('fixed')
		expect(main.started).toBe(1)
		expect(other.started).toBe(0)
		expect(main.calls[0]?.tools).toEqual(['search'])
		expect(main.calls[0]?.messages[0]).toMatchObject({
			role: 'system',
			content: 'Answer in one line.',
		})
	})
})

describe('createAgentTool — abort fold (abort during generate settles per the agent contract)', () => {
	it('runs the delegated agent to a settled result through the tool without throwing', async () => {
		const provider = new ScriptedProvider([{ content: 'partial-delegate' }], { delay: 20 })
		const registry = createAgentRegistry({ providers: { main: provider } })
		const tool = createAgentTool(registry, { provider: 'main' })
		const result = await tool.execute({ task: 'do it' }, createTestToolContext())
		expect(result).toBe('partial-delegate')
		expect(provider.started).toBe(1)
	})

	it('forwards context.signal to agent.generate and skips store persistence when aborted', async () => {
		const backing = createInMemoryConversationStore()
		const seen = createRecorder<readonly [string]>()
		const provider = new ScriptedProvider([{ content: 'delegated' }])
		const registry = createAgentRegistry({ providers: { main: provider } })
		const tool = createAgentTool(registry, {
			provider: 'main',
			store: {
				get: (id: string) => backing.get(id),
				set: async (snapshot: Awaited<ReturnType<typeof backing.get>> & object) => {
					seen.handler(snapshot.id)
					await backing.set(snapshot)
				},
				delete: (id: string) => backing.delete(id),
			},
		})
		const controller = new AbortController()
		controller.abort('caller stopped')
		const result = await tool.execute({ task: 'skip me' }, { signal: controller.signal })
		expect(result).toBe('')
		expect(seen.count).toBe(0)
	})
})

// ── createAgentTool conversation store ──────────────────────────────────────

describe('createAgentTool — optional conversation store', () => {
	it('persists the sub-agent conversation snapshot into the provided store on success', async () => {
		const backing = createInMemoryConversationStore()
		const seen = createRecorder<readonly [string]>()
		const provider = new ScriptedProvider([{ content: 'delegated' }])
		const registry = createAgentRegistry({ providers: { main: provider } })
		const tool = createAgentTool(registry, {
			provider: 'main',
			store: {
				get: (id: string) => backing.get(id),
				set: async (snapshot: Awaited<ReturnType<typeof backing.get>> & object) => {
					seen.handler(snapshot.id)
					await backing.set(snapshot)
				},
				delete: (id: string) => backing.delete(id),
			},
		})
		const result = await tool.execute({ task: 'summarize the notes' }, createTestToolContext())
		expect(result).toBe('delegated')
		expect(seen.count).toBe(1)
		const stored = await backing.get(seen.calls[0]?.[0] ?? '')
		expect(stored).toBeDefined()
	})

	it('persists two distinct snapshots for two delegations through the same store slot', async () => {
		const backing = createInMemoryConversationStore()
		const seen = createRecorder<readonly [string]>()
		const provider = new ScriptedProvider([{ content: 'first' }, { content: 'second' }])
		const registry = createAgentRegistry({ providers: { main: provider } })
		const tool = createAgentTool(registry, {
			provider: 'main',
			store: {
				get: (id: string) => backing.get(id),
				set: async (snapshot: Awaited<ReturnType<typeof backing.get>> & object) => {
					seen.handler(snapshot.id)
					await backing.set(snapshot)
				},
				delete: (id: string) => backing.delete(id),
			},
		})
		await tool.execute({ task: 'first task' }, createTestToolContext())
		await tool.execute({ task: 'second task' }, createTestToolContext())
		expect(seen.count).toBe(2)
		expect(new Set(seen.calls.map((call) => call[0])).size).toBe(2)
	})

	it('produces no persistence side effects when store is absent', async () => {
		const provider = new ScriptedProvider([{ content: 'no-store-result' }])
		const registry = createAgentRegistry({ providers: { main: provider } })
		const tool = createAgentTool(registry, { provider: 'main' })
		const result = await tool.execute({ task: 'do it' }, createTestToolContext())
		expect(result).toBe('no-store-result')
	})

	it('surfaces a store failure as the tool call failure through the manager envelope', async () => {
		const provider = new ScriptedProvider([{ content: 'x' }])
		const registry = createAgentRegistry({ providers: { main: provider } })
		const tool = createAgentTool(registry, {
			provider: 'main',
			store: {
				get: async () => undefined,
				set: async () => {
					throw new Error('store unavailable')
				},
				delete: async () => undefined,
			},
		})
		const manager = createToolManager()
		manager.add(tool)
		const result = await manager.execute({
			id: 'call-1',
			name: tool.name,
			arguments: { task: 'x' },
		})
		if (result.success) throw new Error('expected the store failure to reach the tool result')
		expect(result.error).toContain('store unavailable')
	})
})

// ── advertised lean summaries ────────────────────────────────────────────────

describe('the workflow/workspace/agent tool factories advertise a `summary` alongside the full `description`', () => {
	it('exposes the exact summary and keeps full description in createWorkflowTool', () => {
		const tool = createWorkflowTool(createNestedWorkflow(), createWorkflowRunner())
		expect(tool.summary).toBe(WORKFLOW_TOOL_SUMMARY)
		expect(tool.description).toBe(WORKFLOW_TOOL_DESCRIPTION)
	})

	it('exposes the exact summary and keeps full description in createWorkspaceTool', () => {
		const tool = createWorkspaceTool()
		expect(tool.summary).toBe(WORKSPACE_TOOL_SUMMARY)
		expect(tool.description).toBe(WORKSPACE_TOOL_DESCRIPTION)
	})

	it('teaches the exact operations its contract declares in the workspace tool', () => {
		const quoted = [...WORKSPACE_TOOL_DESCRIPTION.matchAll(/"operation": "(\w+)"/g)].map(
			(match) => match[1],
		)
		expect(quoted).toEqual(WORKSPACE_TOOL_OPERATIONS)
		for (const text of [WORKSPACE_TOOL_DESCRIPTION, WORKSPACE_TOOL_SUMMARY]) {
			expect(text).not.toMatch(/switch/i)
			expect(text).not.toMatch(/workspaces/i)
		}
	})

	it('exposes the exact summary and keeps full description in createAgentTool', () => {
		const registry = createAgentRegistry({
			providers: { main: new ScriptedProvider([{ content: 'x' }]) },
		})
		const tool = createAgentTool(registry, { provider: 'main' })
		expect(tool.summary).toBe(AGENT_TOOL_SUMMARY)
		expect(tool.description).toBeDefined()
	})

	it('advertises the summary in ToolManager definitions while keeping full description', () => {
		const registry = createAgentRegistry({
			providers: { main: new ScriptedProvider([{ content: 'x' }]) },
		})
		const manager = createToolManager()
		const workflowTool = createWorkflowTool(createNestedWorkflow(), createWorkflowRunner())
		const workspaceTool = createWorkspaceTool()
		const agentTool = createAgentTool(registry, { provider: 'main' })
		manager.add([workflowTool, workspaceTool, agentTool])
		const definitions = manager.definitions()
		expect(definitions.find((definition) => definition.name === 'workflow')?.description).toBe(
			WORKFLOW_TOOL_SUMMARY,
		)
		expect(definitions.find((definition) => definition.name === 'workspace')?.description).toBe(
			WORKSPACE_TOOL_SUMMARY,
		)
		expect(definitions.find((definition) => definition.name === 'agent')?.description).toBe(
			AGENT_TOOL_SUMMARY,
		)
		expect(manager.tool('workflow')?.description).toBe(WORKFLOW_TOOL_DESCRIPTION)
		expect(manager.tool('workspace')?.description).toBe(WORKSPACE_TOOL_DESCRIPTION)
	})
})

// ── createDescribeTool — full-description lookup by name ────────────────────

describe('createDescribeTool — returns a registered tool`s full description', () => {
	it('describes each of the three tools through a real ToolManager', async () => {
		const registry = createAgentRegistry({
			providers: { main: new ScriptedProvider([{ content: 'x' }]) },
		})
		const manager = createToolManager()
		const workflowTool = createWorkflowTool(createNestedWorkflow(), createWorkflowRunner())
		const workspaceTool = createWorkspaceTool()
		const agentTool = createAgentTool(registry, { provider: 'main' })
		manager.add([workflowTool, workspaceTool, agentTool])
		const describeTool = createDescribeTool(manager)
		manager.add(describeTool)

		expect(describeTool.name).toBe(DESCRIBE_TOOL_NAME)
		expect(await describeTool.execute({ name: 'workflow' }, createTestToolContext())).toBe(
			WORKFLOW_TOOL_DESCRIPTION,
		)
		expect(await describeTool.execute({ name: 'workspace' }, createTestToolContext())).toBe(
			WORKSPACE_TOOL_DESCRIPTION,
		)
		expect(await describeTool.execute({ name: 'agent' }, createTestToolContext())).toBe(
			agentTool.description,
		)
	})

	it('throws a typed TOOL ToolboxError through the manager error envelope for an unknown tool name', async () => {
		const manager = createToolManager()
		const describeTool = createDescribeTool(manager)
		manager.add(describeTool)
		const result = await manager.execute({
			id: 'call-1',
			name: DESCRIBE_TOOL_NAME,
			arguments: { name: 'nonexistent' },
		})
		if (result.success) throw new Error('expected the unknown tool lookup to fail')
		expect(result.error).toContain('nonexistent')

		const direct = await readToolboxRejection(
			describeTool.execute({ name: 'nonexistent' }, createTestToolContext()),
		)
		expect(isToolboxError(direct) ? direct.code : undefined).toBe('TOOL')
	})

	it('lists the registered names and stays bounded for an unknown name', async () => {
		const manager = createToolManager()
		manager.add(createInferTool())
		const describeTool = createDescribeTool(manager)
		manager.add(describeTool)
		const error = await readToolboxRejection(
			describeTool.execute({ name: 'x'.repeat(20_000) }, createTestToolContext()),
		)
		const text = error instanceof Error ? error.message : ''
		expect(text).toContain(`"${INFER_TOOL_NAME}", "${DESCRIBE_TOOL_NAME}"`)
		expect(text.length).toBeLessThanOrEqual(2048)
	})

	it('describes a tool with no description and no summary as an explicit null', async () => {
		const manager = createToolManager()
		manager.add(createTool({ name: 'bare', execute: () => 'x' }))
		const describeTool = createDescribeTool(manager)
		expect(await describeTool.execute({ name: 'bare' }, createTestToolContext())).toBeNull()
	})

	it('refuses malformed args (missing/empty name) through the Tool door', async () => {
		const manager = createToolManager()
		const describeTool = createDescribeTool(manager)
		const missing = await readToolboxRejection(
			Promise.resolve().then(() => describeTool.execute({}, createTestToolContext())),
		)
		expect(isToolError(missing) ? missing.code : undefined).toBe('ARGUMENTS')
		const empty = await readToolboxRejection(
			Promise.resolve().then(() => describeTool.execute({ name: '' }, createTestToolContext())),
		)
		expect(isToolError(empty) ? empty.code : undefined).toBe('ARGUMENTS')
	})
})

// ── createPromptTool / createAnswerTool — the terminal ask/answer seam ───────

describe('createPromptTool / createAnswerTool — the terminal ask/answer seam', () => {
	it('blocks ask and resolves once the peer answers through the answer tool', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const answerTool = createAnswerTool({ manager, to: 'reviewer' })
		expect(askTool.name).toBe(PROMPT_TOOL_NAME)
		expect(answerTool.name).toBe(ANSWER_TOOL_NAME)

		const pending = askTool.execute(
			createAskCall('reviewer', 'confirm', 'Approve?'),
			createTestToolContext(),
		)

		// Give the ask a tick to park, then list + answer through the answer tool.
		await waitForDelay(0)
		const listed = await answerTool.execute({ operation: 'pending' }, createTestToolContext())
		expect(Array.isArray(listed) ? listed.length : 0).toBe(1)
		const first = Array.isArray(listed) ? listed[0] : undefined
		const id = first !== null && typeof first === 'object' && 'id' in first ? first.id : undefined
		expect(typeof id).toBe('string')

		const ack = await answerTool.execute(
			{ operation: 'answer', id, values: { value: true } },
			createTestToolContext(),
		)
		expect(ack).toEqual({ answered: id })
		expect(await pending).toEqual({ value: true })
	})

	it('maps a prompt cycle to a typed DEADLOCK ToolboxError', async () => {
		const manager = createTerminalManager()
		manager.add('a')
		manager.add('b')
		const askFromA = createPromptTool({ manager, from: 'a' })
		const askFromB = createPromptTool({ manager, from: 'b' })

		const aAsksB = Promise.resolve(
			askFromA.execute(createAskCall('b', 'confirm', 'ok?'), createTestToolContext()),
		)
		aAsksB.catch(() => {})
		await waitForDelay(0)

		const error = await readToolboxRejection(
			askFromB.execute(createAskCall('a', 'confirm', 'ok?'), createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEADLOCK')
	})

	it('maps an unknown target to a typed TOOL ToolboxError naming target and broker tally', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const error = await readToolboxRejection(
			askTool.execute(createAskCall('ghost', 'text', 'name?'), createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(isToolboxError(error) ? error.context?.to : undefined).toBe('ghost')
		expect(isToolboxError(error) ? error.context?.count : undefined).toBe(1)
	})

	it('maps an injected-timer expiry to a typed EXPIRE ToolboxError', async () => {
		const manager = createTerminalManager()
		const timer = createTestTimer()
		manager.add('agent')
		manager.add('reviewer', { timeout: 10, timer: timer.timer })
		const askTool = createPromptTool({ manager, from: 'agent' })

		const pending = readToolboxRejection(
			askTool.execute(createAskCall('reviewer', 'text', 'name?'), createTestToolContext()),
		)
		await waitForDelay(0)
		timer.fire(0)
		const error = await pending
		expect(isToolboxError(error) ? error.code : undefined).toBe('EXPIRE')
	})

	it('lists addressed prompts with from attribution on answer pending', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const answerTool = createAnswerTool({ manager, to: 'reviewer' })

		const pending = Promise.resolve(
			askTool.execute(createAskCall('reviewer', 'confirm', 'Approve?'), createTestToolContext()),
		)
		pending.catch(() => {})
		await waitForDelay(0)

		const listed = await answerTool.execute({ operation: 'pending' }, createTestToolContext())
		expect(Array.isArray(listed)).toBe(true)
		const first = Array.isArray(listed) ? listed[0] : undefined
		expect(first).toMatchObject({
			from: 'agent',
			schema: { fields: [{ control: 'confirm', name: 'value', label: 'Approve?' }] },
		})

		// Answer it so the outstanding ask settles and doesn't leak between tests.
		const id = first !== null && typeof first === 'object' && 'id' in first ? first.id : undefined
		await answerTool.execute(
			{ operation: 'answer', id, values: { value: true } },
			createTestToolContext(),
		)
	})

	it('applies a typed values record and resolves on answer', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const answerTool = createAnswerTool({ manager, to: 'reviewer' })

		const pending = askTool.execute(
			createAskCall('reviewer', 'confirm', 'Approve?'),
			createTestToolContext(),
		)
		await waitForDelay(0)
		const listed = await answerTool.execute({ operation: 'pending' }, createTestToolContext())
		const first = Array.isArray(listed) ? listed[0] : undefined
		const id = first !== null && typeof first === 'object' && 'id' in first ? first.id : undefined

		const ack = await answerTool.execute(
			{ operation: 'answer', id, values: { value: true } },
			createTestToolContext(),
		)
		expect(ack).toEqual({ answered: id })
		expect(await pending).toEqual({ value: true })
	})

	it('asks and answers a select field end to end with a settled values record', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const answerTool = createAnswerTool({ manager, to: 'reviewer' })
		const asked = Promise.resolve(
			askTool.execute(createAskCall('reviewer', 'select', 'Choose one'), createTestToolContext()),
		)
		await waitForDelay(0)
		const [form] = manager.pending('reviewer')
		if (form === undefined) throw new Error('expected a parked form')

		await answerTool.execute(
			{ operation: 'answer', id: form.id, values: { value: 'x' } },
			createTestToolContext(),
		)

		await expect(asked).resolves.toEqual({ value: 'x' })
	})

	it('asks and answers a checkbox field end to end with a settled values record', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const answerTool = createAnswerTool({ manager, to: 'reviewer' })
		const asked = Promise.resolve(
			askTool.execute(
				createAskCall('reviewer', 'checkbox', 'Choose many'),
				createTestToolContext(),
			),
		)
		await waitForDelay(0)
		const [form] = manager.pending('reviewer')
		if (form === undefined) throw new Error('expected a parked form')

		await answerTool.execute(
			{ operation: 'answer', id: form.id, values: { value: ['x', 'y'] } },
			createTestToolContext(),
		)

		await expect(asked).resolves.toEqual({ value: ['x', 'y'] })
	})

	it('keeps field errors in the typed ANSWER ToolboxError for a rejected answer', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const answerTool = createAnswerTool({ manager, to: 'reviewer' })
		const asked = Promise.resolve(
			askTool.execute(
				{
					to: 'reviewer',
					schema: {
						fields: [{ control: 'text', name: 'value', rule: { required: true } }],
					},
				},
				createTestToolContext(),
			),
		)
		await waitForDelay(0)
		const [form] = manager.pending('reviewer')
		if (form === undefined) throw new Error('expected a parked form')

		const error = await readToolboxRejection(
			answerTool.execute({ operation: 'answer', id: form.id, values: {} }, createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('ANSWER')
		expect(isToolboxError(error) ? error.context?.reason : undefined).toBe('rejected')
		expect(isToolboxError(error) ? error.context?.errors : undefined).toEqual([
			{ field: 'value', message: 'This field is required', rule: 'required' },
		])

		await answerTool.execute(
			{ operation: 'answer', id: form.id, values: { value: 'Ada' } },
			createTestToolContext(),
		)
		await expect(asked).resolves.toEqual({ value: 'Ada' })
	})

	it('maps an unknown id to a typed ANSWER ToolboxError', async () => {
		const manager = createTerminalManager()
		manager.add('reviewer')
		const answerTool = createAnswerTool({ manager, to: 'reviewer' })
		const error = await readToolboxRejection(
			answerTool.execute(
				{ operation: 'answer', id: 'ghost-id', values: { value: true } },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('ANSWER')
		expect(isToolboxError(error) ? error.context?.reason : undefined).toBe('unknown')
	})

	it('keeps construction-fixed from/to identity regardless of args', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('spoof')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const answerTool = createAnswerTool({ manager, to: 'reviewer' })

		// Passing `from`/`to` in args is ignored — the shapes don't even accept them, and the
		// handler never reads them: an ask still parks under the FIXED `from`, never `spoof`.
		const pending = Promise.resolve(
			askTool.execute(createAskCall('reviewer', 'confirm', 'ok?'), createTestToolContext()),
		)
		pending.catch(() => {})
		await waitForDelay(0)

		const listed = await answerTool.execute({ operation: 'pending' }, createTestToolContext())
		const first = Array.isArray(listed) ? listed[0] : undefined
		expect(first).toMatchObject({ from: 'agent' })
		const id = first !== null && typeof first === 'object' && 'id' in first ? first.id : undefined
		await answerTool.execute(
			{ operation: 'answer', id, values: { value: true } },
			createTestToolContext(),
		)
	})

	it('throws a typed TOOL ToolboxError without parking for a select schema with malformed choices', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const error = await readToolboxRejection(
			askTool.execute(
				{
					to: 'reviewer',
					schema: {
						fields: [
							{ control: 'select', name: 'value', label: 'pick one', choices: 'not-an-array' },
						],
					},
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		const text = error instanceof Error ? error.message : ''
		expect(text).toContain('malformed form schema')
		expect(text).toContain('confirm')
		expect(manager.pending('reviewer')).toEqual([])
	})

	it('throws a typed TOOL ToolboxError without parking for a checkbox schema with omitted choices', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const error = await readToolboxRejection(
			askTool.execute(
				{
					to: 'reviewer',
					schema: { fields: [{ control: 'checkbox', name: 'value', label: 'pick some' }] },
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(error instanceof Error ? error.message : '').toContain('malformed form schema')
		expect(manager.pending('reviewer')).toEqual([])
	})

	it('throws typed TOOL without parking for a select schema with no enabled choices', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const execution = Promise.resolve(
			askTool.execute(
				{
					to: 'reviewer',
					schema: { fields: [{ control: 'select', name: 'value', choices: [] }] },
				},
				createTestToolContext(),
			),
		)
		execution.catch(() => {})
		await waitForDelay(0)

		expect(manager.pending('reviewer')).toEqual([])
		const error = await readToolboxRejection(execution)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		const text = error instanceof Error ? error.message : ''
		expect(text).toContain('select field "value" has no enabled choices')
		expect(text).toContain('add a choice')
	})

	it('surfaces a generic non-TARGET/DEADLOCK/EXPIRE TerminalError as TOOL', async () => {
		const manager = createTerminalManager()
		manager.add('b', {
			timer: () => {
				throw new TerminalError('DRIVER', 'driver failed')
			},
		})
		const askTool = createPromptTool({ manager, from: 'a' })
		const error = await readToolboxRejection(
			askTool.execute(createAskCall('b', 'text', 'name?'), createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		const message = error instanceof Error ? error.message : ''
		expect(message).toContain('failed')
		expect(message).not.toContain('unknown terminal')
	})
})

// ── pressure: createPromptTool arg fuzz ──────────────────────────────────────

describe('pressure: prompt-tool arg fuzz — schema-invalid args surface as typed TOOL errors, nothing parks', () => {
	it('refuses a missing `to` through the Tool door without parking', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const error = await readToolboxRejection(
			Promise.resolve().then(() =>
				askTool.execute({ schema: buildFormSchema('text', 'hi') }, createTestToolContext()),
			),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(error instanceof Error ? error.message : '').toContain('to: missing')
		expect(manager.pending('reviewer')).toEqual([])
	})

	it('refuses a missing `schema` through the Tool door without parking', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const error = await readToolboxRejection(
			Promise.resolve().then(() => askTool.execute({ to: 'reviewer' }, createTestToolContext())),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(error instanceof Error ? error.message : '').toContain('schema: missing')
		expect(manager.pending('reviewer')).toEqual([])
	})

	it('throws typed TOOL without parking for a malformed schema', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const error = await readToolboxRejection(
			askTool.execute(
				{ to: 'reviewer', schema: { fields: 'not-an-array' } },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(manager.pending('reviewer')).toEqual([])
	})

	it('throws typed TOOL without parking for an unknown field control', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const error = await readToolboxRejection(
			askTool.execute(
				{
					to: 'reviewer',
					schema: { fields: [{ control: 'wizard', name: 'value', label: 'hi' }] },
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(manager.pending('reviewer')).toEqual([])
	})

	it('parks a multi-field schema and resolves every field in one values record', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const answerTool = createAnswerTool({ manager, to: 'reviewer' })
		const pending = Promise.resolve(
			askTool.execute(
				{
					to: 'reviewer',
					schema: {
						label: 'Profile',
						fields: [
							{ control: 'text', name: 'name', label: 'Name' },
							{ control: 'confirm', name: 'approved', label: 'Approved' },
						],
					},
				},
				createTestToolContext(),
			),
		)
		pending.catch(() => {})
		await waitForDelay(0)
		expect(manager.pending('reviewer')).toHaveLength(1)
		const listed = await answerTool.execute({ operation: 'pending' }, createTestToolContext())
		const first = Array.isArray(listed) ? listed[0] : undefined
		expect(first).toMatchObject({ schema: { label: 'Profile' } })
		const id = first !== null && typeof first === 'object' && 'id' in first ? first.id : undefined
		await answerTool.execute(
			{
				operation: 'answer',
				id,
				values: { name: 'Ada', approved: true },
			},
			createTestToolContext(),
		)
		expect(await pending).toEqual({ name: 'Ada', approved: true })
	})

	it('throws typed TOOL without parking for an object field label', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const error = await readToolboxRejection(
			askTool.execute(
				{
					to: 'reviewer',
					schema: { fields: [{ control: 'text', name: 'value', label: {} }] },
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(manager.pending('reviewer')).toEqual([])
	})

	it('throws typed TOOL without parking for a schema with duplicate field names', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const error = await readToolboxRejection(
			askTool.execute(
				{
					to: 'reviewer',
					schema: {
						fields: [
							{ control: 'text', name: 'value' },
							{ control: 'confirm', name: 'value' },
						],
					},
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(manager.pending('reviewer')).toEqual([])
	})

	it('choices supplied as a bare string throw typed TOOL without parking', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const error = await readToolboxRejection(
			askTool.execute(
				{
					to: 'reviewer',
					schema: {
						fields: [{ control: 'select', name: 'value', label: 'pick one', choices: 'a,b' }],
					},
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(manager.pending('reviewer')).toEqual([])
	})
})

// ── pressure: multi-agent round — ten terminals, thirty interleaved asks ────

describe('pressure: multi-agent round — ten terminals, thirty interleaved asks, deadlock, expire', () => {
	it('resolves 30 interleaved asks across a lower-to-upper bipartite split with form values', async () => {
		const manager = createTerminalManager()
		buildTerminals(manager)
		const askTools = new Map(
			TOOLBOX_TERMINALS.map((name) => [name, createPromptTool({ manager, from: name })]),
		)
		const answerTools = new Map(
			TOOLBOX_TERMINALS.map((name) => [name, createAnswerTool({ manager, to: name })]),
		)

		const lower = TOOLBOX_TERMINALS.slice(0, 5)
		const upper = TOOLBOX_TERMINALS.slice(5, 10)
		// 30 asks, each strictly lower → upper (bipartite — never a reverse edge, so no cycle can
		// ever close regardless of how many are held pending simultaneously).

		const asks: ToolboxAsk[] = []
		for (const i of Array.from({ length: 30 }).keys()) {
			const from = lower[i % 5]
			const to = upper[(i + Math.floor(i / 5)) % 5]
			if (from === undefined || to === undefined) throw new Error('unreachable')
			const control = i % 3 === 0 ? 'text' : i % 3 === 1 ? 'confirm' : 'checkbox'
			const values: FormValues = {
				value: control === 'text' ? 'answered' : control === 'confirm' ? true : ['x'],
			}
			asks.push({ from, to, control, values })
		}

		const pendingAsks = asks.map(({ from, to, control }) => {
			const askTool = askTools.get(from)
			if (askTool === undefined) throw new Error('unreachable')
			const promise = Promise.resolve(
				askTool.execute(
					createAskCall(to, control, `question from ${from} to ${to}`),
					createTestToolContext(),
				),
			)
			promise.catch(() => {})
			return promise
		})

		await waitForDelay(0)

		// Gather every parked prompt id (per upper terminal) up front, then answer them in a
		// SHUFFLED-but-deterministic order (reverse of discovery order) — first-write-wins /
		// ordering must not matter to correctness.
		const allPending: Array<{
			readonly to: string
			readonly id: string
			readonly values: FormValues
		}> = []
		for (const to of upper) {
			const answerTool = answerTools.get(to)
			if (answerTool === undefined) throw new Error('unreachable')
			const listed = await answerTool.execute({ operation: 'pending' }, createTestToolContext())
			if (!Array.isArray(listed)) throw new Error('expected an array')
			const addressed = asks.filter((ask) => ask.to === to)
			for (const [index, entry] of listed.entries()) {
				if (
					entry === null ||
					typeof entry !== 'object' ||
					!('id' in entry) ||
					typeof entry.id !== 'string'
				) {
					throw new Error('expected pending prompt id')
				}
				const ask = addressed[index]
				if (ask === undefined) throw new Error('unreachable')
				allPending.push({ to, id: entry.id, values: ask.values })
			}
		}
		expect(allPending).toHaveLength(30)

		const shuffled = [...allPending].reverse()
		for (const entry of shuffled) {
			const answerTool = answerTools.get(entry.to)
			if (answerTool === undefined) throw new Error('unreachable')
			const ack = await answerTool.execute(
				{
					operation: 'answer',
					id: entry.id,
					values: entry.values,
				},
				createTestToolContext(),
			)
			expect(ack).toEqual({ answered: entry.id })
		}

		const settled = await Promise.all(pendingAsks)
		const expected = asks.map((ask) => ask.values)
		expect(settled).toEqual(expected)
	})

	it('surfaces DEADLOCK with the cycle path in context for a reciprocal ask between two agents', async () => {
		const manager = createTerminalManager()
		buildTerminals(manager)
		const askTools = new Map(
			TOOLBOX_TERMINALS.map((name) => [name, createPromptTool({ manager, from: name })]),
		)

		const askA = askTools.get('t0')
		const askB = askTools.get('t1')
		if (askA === undefined || askB === undefined) throw new Error('unreachable')

		const first = Promise.resolve(
			askA.execute(createAskCall('t1', 'confirm', 'ok?'), createTestToolContext()),
		)
		first.catch(() => {})
		await waitForDelay(0)

		const error = await readToolboxRejection(
			askB.execute(createAskCall('t0', 'confirm', 'ok?'), createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DEADLOCK')
		const context = isToolboxError(error) ? error.context : undefined
		const path = context !== undefined && 'path' in context ? context.path : undefined
		expect(Array.isArray(path) ? path : []).toEqual(expect.arrayContaining(['t0', 't1']))
	})

	it('fires an injected-timer EXPIRE for the expired ask while nine other agents stay pending', async () => {
		const timer = createTestTimer()
		const manager = createTerminalManager()
		manager.add('t0')
		manager.add('t9', { timeout: 10, timer: timer.timer })
		for (const name of TOOLBOX_TERMINALS.slice(1, 9)) manager.add(name)
		const askFromT0 = createPromptTool({ manager, from: 't0' })
		const askFromT1 = createPromptTool({ manager, from: 't1' })

		// A second, ordinary ask (no timer) stays pending throughout — proves the expiry is scoped
		// to the one form whose broker was configured with the injected timer, not global.
		const other = Promise.resolve(
			askFromT1.execute(createAskCall('t2', 'text', 'still waiting'), createTestToolContext()),
		)
		other.catch(() => {})

		const expiring = readToolboxRejection(
			askFromT0.execute(createAskCall('t9', 'text', 'name?'), createTestToolContext()),
		)
		await waitForDelay(0)
		timer.fire(0)
		const error = await expiring
		expect(isToolboxError(error) ? error.code : undefined).toBe('EXPIRE')

		// The unrelated pending ask is untouched — still parked, not settled.
		expect(manager.pending('t2')).toHaveLength(1)
	})
})

// ── createDatabaseTool — create / query / mutate through one operation-discriminated call ────

// Mixed bare-kind and `{type,optional}` column specs accepted by the `'create'` call-args shape,
// mirroring stores.test.ts's `fullDefinition` fixture.

// Builds a LIVE `DatabaseInterface` handle directly (bypassing the tool) — used by the
// readonly-gate suite where a pre-existing handle is the fixture.

describe('createDatabaseTool — create', () => {
	it('mints a live database from mixed bare-kind and {type,optional} column specs', async () => {
		const tool = createDatabaseTool()
		expect(tool.name).toBe(DATABASE_TOOL_NAME)
		const result = await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		expect(result).toEqual({ id: 'shop', tables: ['items'] })
	})

	it('uses a configured generator for a row whose primary is omitted', async () => {
		const tool = createDatabaseTool({ generator: () => 'generated' })
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const added = await tool.execute(
			{
				operation: 'add',
				id: 'shop',
				table: 'items',
				row: { name: 'generated item', price: 3, active: true },
			},
			createTestToolContext(),
		)
		expect(added).toEqual({ key: 'generated' })
		expect(
			await tool.execute(
				{ operation: 'get', id: 'shop', table: 'items', key: 'generated' },
				createTestToolContext(),
			),
		).toEqual({ row: { id: 'generated', name: 'generated item', price: 3, active: true } })
	})

	it('persists indexes/version and stamps current schema metadata through a real InMemoryDriver', async () => {
		const driver = createInMemoryDriver()
		const store = createInMemoryDefinitionStore()
		const tool = createDatabaseTool({ drivers: { memory: () => driver }, store })
		await tool.execute(
			{
				operation: 'create',
				id: 'shop',
				tables: createItemTables(),
				indexes: { items: [['active'], ['name', 'price']] },
				version: 2,
			},
			createTestToolContext(),
		)
		expect(await store.get('shop')).toEqual({
			id: 'shop',
			driver: 'memory',
			tables: createItemTables(),
			indexes: { items: [['active'], ['name', 'price']] },
			version: 2,
		})

		await tool.execute(
			{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('a') },
			createTestToolContext(),
		)
		if (driver.metadata === undefined)
			throw new Error('expected InMemoryDriver metadata capability')
		const metadata = await driver.metadata()
		expect(metadata?.version).toBe(2)
		expect(metadata?.schema).toEqual([
			{
				name: 'items',
				primary: 'id',
				columns: [
					{ name: 'active', storage: 'boolean', optional: false, nullable: false },
					{ name: 'id', storage: 'text', optional: false, nullable: false },
					{ name: 'name', storage: 'text', optional: false, nullable: false },
					{ name: 'price', storage: 'real', optional: true, nullable: false },
				],
				indexes: [['active'], ['name', 'price']],
			},
		])
	})

	it('rejects publishing a handle when real definition-store persistence rejects it', async () => {
		const backing = createDatabase({
			driver: createInMemoryDriver(),
			tables: { definitions: { id: stringShape(), definition: numberShape() } },
		})
		const store = new DatabaseDefinitionStore(backing.table('definitions'))
		const tool = createDatabaseTool({ store })

		const createError = await readToolboxRejection(
			tool.execute(
				{ operation: 'create', id: 'shop', tables: createItemTables() },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(createError) ? createError.code : undefined).toBe('DATABASE')

		const lookupError = await readToolboxRejection(
			tool.execute({ operation: 'tables', id: 'shop' }, createTestToolContext()),
		)
		expect(isToolboxError(lookupError) ? lookupError.code : undefined).toBe('TOOL')
		expect(isToolboxError(lookupError) ? lookupError.message : '').toContain(
			'unknown database "shop"',
		)
	})

	it('honors name / description overrides', () => {
		const tool = createDatabaseTool({ name: 'db', description: 'manage databases' })
		expect(tool.name).toBe('db')
		expect(tool.description).toBe('manage databases')
	})
})

describe('createDatabaseTool — tables', () => {
	it('lists table name/primary/columns for a created database', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const result = await tool.execute({ operation: 'tables', id: 'shop' }, createTestToolContext())
		expect(isRecord(result) && Array.isArray(result.tables) ? result.tables : []).toEqual([
			expect.objectContaining({ name: 'items', primary: 'id' }),
		])
	})
})

describe('createDatabaseTool — get', () => {
	it('resolves { row } for a single key, { rows } for an array, and explicit null on miss', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('a') },
			createTestToolContext(),
		)

		const single = await tool.execute(
			{ operation: 'get', id: 'shop', table: 'items', key: 'a' },
			createTestToolContext(),
		)
		expect(isRecord(single) ? single.row : undefined).toEqual(createItemRow('a'))

		const many = await tool.execute(
			{
				operation: 'get',
				id: 'shop',
				table: 'items',
				key: ['a', 'missing'],
			},
			createTestToolContext(),
		)
		expect(isRecord(many) && Array.isArray(many.rows) ? many.rows : []).toEqual([
			createItemRow('a'),
			null,
		])

		const miss = await tool.execute(
			{ operation: 'get', id: 'shop', table: 'items', key: 'missing' },
			createTestToolContext(),
		)
		expect(miss).toEqual({ row: null })
		expect(JSON.stringify(miss)).toBe('{"row":null}')
	})

	it('reports false as a JSON answer for an update of an absent key', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		expect(
			await tool.execute(
				{
					operation: 'update',
					id: 'shop',
					table: 'items',
					key: 'missing',
					changes: { price: 1 },
				},
				createTestToolContext(),
			),
		).toEqual({ updated: false })
	})
})

describe('createDatabaseTool — records (serialized query)', () => {
	it('honors conditions/order/limit/offset through the serialized query form', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{
				operation: 'add',
				id: 'shop',
				table: 'items',
				row: [
					createItemRow('a', { price: 5 }),
					createItemRow('b', { price: 15 }),
					createItemRow('c', { price: 25 }),
				],
			},
			createTestToolContext(),
		)

		const result = await tool.execute(
			{
				operation: 'records',
				id: 'shop',
				table: 'items',
				query: {
					conditions: [{ column: 'price', operator: 'above', values: [1] }],
					order: [{ column: 'price', direction: 'descending' }],
					limit: 2,
					offset: 1,
				},
			},
			createTestToolContext(),
		)
		expect(isRecord(result) && Array.isArray(result.rows) ? result.rows : []).toEqual([
			createItemRow('b', { price: 15 }),
			createItemRow('a', { price: 5 }),
		])
		expect(isRecord(result) ? result.count : undefined).toBe(2)
		expect(isRecord(result) ? result.truncated : undefined).toBe(false)
	})
})

describe('createDatabaseTool — count', () => {
	it('counts rows matching a query', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{
				operation: 'add',
				id: 'shop',
				table: 'items',
				row: [createItemRow('a'), createItemRow('b'), createItemRow('c', { active: false })],
			},
			createTestToolContext(),
		)
		const result = await tool.execute(
			{
				operation: 'count',
				id: 'shop',
				table: 'items',
				query: { conditions: [{ column: 'active', operator: 'equals', values: [true] }] },
			},
			createTestToolContext(),
		)
		expect(result).toEqual({ count: 2 })
	})
})

describe('createDatabaseTool — aggregate', () => {
	it('computes all five aggregate functions over a numeric column', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{
				operation: 'add',
				id: 'shop',
				table: 'items',
				row: [
					createItemRow('a', { price: 5 }),
					createItemRow('b', { price: 15 }),
					createItemRow('c', { price: 25 }),
				],
			},
			createTestToolContext(),
		)

		const functions = ['count', 'sum', 'average', 'minimum', 'maximum'] as const
		const expected: Readonly<Record<(typeof functions)[number], number>> = {
			count: 3,
			sum: 45,
			average: 15,
			minimum: 5,
			maximum: 25,
		}
		for (const fn of functions) {
			const result = await tool.execute(
				{
					operation: 'aggregate',
					id: 'shop',
					table: 'items',
					function: fn,
					column: 'price',
				},
				createTestToolContext(),
			)
			expect(result).toEqual({ value: expected[fn] })
		}
	})
})

describe('createDatabaseTool — add', () => {
	it('resolves { key } for a single row and { keys } for an array', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)

		const single = await tool.execute(
			{
				operation: 'add',
				id: 'shop',
				table: 'items',
				row: createItemRow('a'),
			},
			createTestToolContext(),
		)
		expect(single).toEqual({ key: 'a' })

		const many = await tool.execute(
			{
				operation: 'add',
				id: 'shop',
				table: 'items',
				row: [createItemRow('b'), createItemRow('c')],
			},
			createTestToolContext(),
		)
		expect(many).toEqual({ keys: ['b', 'c'] })
	})

	it('re-surfaces a duplicate key CONFLICT as a typed DATABASE error with context.code CONFLICT', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('a') },
			createTestToolContext(),
		)

		const error = await readToolboxRejection(
			tool.execute(
				{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('a') },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DATABASE')
		expect(isToolboxError(error) ? error.context?.code : undefined).toBe('CONFLICT')
	})
})

describe('createDatabaseTool — set (upsert)', () => {
	it('inserts an absent key and replaces an existing one', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{
				operation: 'set',
				id: 'shop',
				table: 'items',
				row: createItemRow('a', { price: 1 }),
			},
			createTestToolContext(),
		)
		await tool.execute(
			{
				operation: 'set',
				id: 'shop',
				table: 'items',
				row: createItemRow('a', { price: 2 }),
			},
			createTestToolContext(),
		)

		const result = await tool.execute(
			{ operation: 'get', id: 'shop', table: 'items', key: 'a' },
			createTestToolContext(),
		)
		expect(isRecord(result) ? result.row : undefined).toEqual(createItemRow('a', { price: 2 }))
	})
})

describe('createDatabaseTool — update', () => {
	it('resolves { updated } for a single key and { updated: [] } for an array', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{
				operation: 'add',
				id: 'shop',
				table: 'items',
				row: [createItemRow('a'), createItemRow('b')],
			},
			createTestToolContext(),
		)

		const single = await tool.execute(
			{
				operation: 'update',
				id: 'shop',
				table: 'items',
				key: 'a',
				changes: { price: 99 },
			},
			createTestToolContext(),
		)
		expect(single).toEqual({ updated: true })

		const many = await tool.execute(
			{
				operation: 'update',
				id: 'shop',
				table: 'items',
				key: ['a', 'b'],
				changes: { active: false },
			},
			createTestToolContext(),
		)
		expect(many).toEqual({ updated: [true, true] })
	})

	it('re-surfaces a row failing re-validation as a typed DATABASE error with context.code VALIDATION', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('a') },
			createTestToolContext(),
		)

		const error = await readToolboxRejection(
			tool.execute(
				{
					operation: 'update',
					id: 'shop',
					table: 'items',
					key: 'a',
					changes: { price: 'not-a-number' },
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DATABASE')
		expect(isToolboxError(error) ? error.context?.code : undefined).toBe('VALIDATION')
	})
})

describe('createDatabaseTool — remove', () => {
	it('resolves { removed } as one boolean for both single and array keys', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{
				operation: 'add',
				id: 'shop',
				table: 'items',
				row: [createItemRow('a'), createItemRow('b'), createItemRow('c'), createItemRow('d')],
			},
			createTestToolContext(),
		)

		const single = await tool.execute(
			{ operation: 'remove', id: 'shop', table: 'items', key: 'a' },
			createTestToolContext(),
		)
		expect(single).toEqual({ removed: true })
		const many = await tool.execute(
			{
				operation: 'remove',
				id: 'shop',
				table: 'items',
				key: ['b', 'x'],
			},
			createTestToolContext(),
		)
		expect(many).toEqual({ removed: false })
		const held = await tool.execute(
			{ operation: 'remove', id: 'shop', table: 'items', key: ['c', 'd'] },
			createTestToolContext(),
		)
		expect(held).toEqual({ removed: true })
		const left = await tool.execute(
			{ operation: 'count', id: 'shop', table: 'items' },
			createTestToolContext(),
		)
		expect(left).toEqual({ count: 0 })
	})
})

describe('createDatabaseTool — destroy', () => {
	it('drops the database; a subsequent operation throws a typed TOOL "unknown database" error', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const result = await tool.execute({ operation: 'destroy', id: 'shop' }, createTestToolContext())
		expect(result).toEqual({ id: 'shop', destroyed: true })

		const error = await readToolboxRejection(
			tool.execute({ operation: 'tables', id: 'shop' }, createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(
			isToolboxError(error) && typeof error.message === 'string'
				? error.message.includes('unknown database')
				: false,
		).toBe(true)
	})

	it('serializes concurrent create calls for the same id and constructs one handle', async () => {
		const getGate = Promise.withResolvers<void>()
		const getEntered = Promise.withResolvers<void>()
		const calls = { driver: 0 }
		const store = new GatedDefinitionStore({
			onGet: async (id, attempt, backing) => {
				if (attempt === 1) {
					getEntered.resolve()
					await getGate.promise
				}
				return backing.get(id)
			},
		})
		const tool = createDatabaseTool({
			store,
			drivers: {
				memory: () => {
					calls.driver += 1
					return createInMemoryDriver()
				},
			},
		})
		const first = tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await getEntered.promise
		const second = tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		getGate.resolve()
		const firstResult = await first
		const secondError = await readToolboxRejection(second)

		expect(firstResult).toEqual({ id: 'shop', tables: ['items'] })
		expect(isToolboxError(secondError) ? secondError.code : undefined).toBe('TOOL')
		expect(secondError instanceof Error ? secondError.message : '').toContain('already exists')
		expect(calls.driver).toBe(1)
	})

	it('closes the constructed handle when store.set rejects during create', async () => {
		const driver = new ClosingGateDriver()
		const store = new GatedDefinitionStore({
			onSet: async () => {
				throw new Error('store write failed')
			},
		})
		const tool = createDatabaseTool({
			store,
			drivers: { memory: () => driver },
		})
		const error = await readToolboxRejection(
			tool.execute(
				{ operation: 'create', id: 'shop', tables: createItemTables() },
				createTestToolContext(),
			),
		)
		expect(error instanceof Error ? error.message : '').toContain('store write failed')
		expect(driver.closeCalls).toBe(1)
		const readError = await readToolboxRejection(
			tool.execute({ operation: 'tables', id: 'shop' }, createTestToolContext()),
		)
		expect(isToolboxError(readError) ? readError.code : undefined).toBe('TOOL')
	})

	it('evicts before awaiting close on destroy and deletes from store even when close throws', async () => {
		const entered = Promise.withResolvers<void>()
		const gate = Promise.withResolvers<void>()
		const driver = new ClosingGateDriver({ entered, gate: gate.promise })
		const store = createInMemoryDefinitionStore()
		const tool = createDatabaseTool({
			store,
			drivers: { memory: () => driver },
		})
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const firstDestroy = tool.execute({ operation: 'destroy', id: 'shop' }, createTestToolContext())
		await entered.promise
		const readDuringClose = await readToolboxRejection(
			tool.execute({ operation: 'tables', id: 'shop' }, createTestToolContext()),
		)
		expect(isToolboxError(readDuringClose) ? readDuringClose.code : undefined).toBe('TOOL')
		const secondDestroy = tool.execute(
			{ operation: 'destroy', id: 'shop' },
			createTestToolContext(),
		)
		gate.resolve()
		expect(await firstDestroy).toEqual({ id: 'shop', destroyed: true })
		expect(await secondDestroy).toEqual({ id: 'shop', destroyed: false })
		expect(driver.closeCalls).toBe(1)

		const failingDriver = new ClosingGateDriver({ failure: new Error('close exploded') })
		const failingStore = createInMemoryDefinitionStore()
		const failingTool = createDatabaseTool({
			store: failingStore,
			drivers: { memory: () => failingDriver },
		})
		await failingTool.execute(
			{ operation: 'create', id: 'broken', tables: createItemTables() },
			createTestToolContext(),
		)
		const destroyError = await readToolboxRejection(
			failingTool.execute({ operation: 'destroy', id: 'broken' }, createTestToolContext()),
		)
		expect(destroyError instanceof Error ? destroyError.message : '').toContain('close exploded')
		expect(await failingStore.get('broken')).toBeUndefined()
		const afterError = await readToolboxRejection(
			failingTool.execute({ operation: 'tables', id: 'broken' }, createTestToolContext()),
		)
		expect(isToolboxError(afterError) ? afterError.code : undefined).toBe('TOOL')
	})

	it('never resurrects a database when destroy runs during an in-flight resolve', async () => {
		const resolveEntered = Promise.withResolvers<void>()
		const resolveGate = Promise.withResolvers<DatabaseDefinition | undefined>()
		const calls = { driver: 0 }
		const store = new GatedDefinitionStore({
			seed: [createTestDefinition('shop')],
			onGet: (id, attempt, backing) => {
				if (attempt === 1) {
					resolveEntered.resolve()
					return resolveGate.promise
				}
				return backing.get(id)
			},
		})
		const tool = createDatabaseTool({
			store,
			drivers: {
				memory: () => {
					calls.driver += 1
					return createInMemoryDriver()
				},
			},
		})
		const pendingRead = tool.execute({ operation: 'tables', id: 'shop' }, createTestToolContext())
		await resolveEntered.promise
		const destroyed = await tool.execute(
			{ operation: 'destroy', id: 'shop' },
			createTestToolContext(),
		)
		resolveGate.resolve(createTestDefinition('shop'))
		const readError = await readToolboxRejection(pendingRead)

		expect(destroyed).toEqual({ id: 'shop', destroyed: true })
		expect(isToolboxError(readError) ? readError.code : undefined).toBe('TOOL')
		expect(calls.driver).toBe(0)
		expect(await store.get('shop')).toBeUndefined()
		const laterError = await readToolboxRejection(
			tool.execute({ operation: 'tables', id: 'shop' }, createTestToolContext()),
		)
		expect(isToolboxError(laterError) ? laterError.code : undefined).toBe('TOOL')
	})

	it('evicts and closes a straggler handle resolved while destroy awaits store.delete', async () => {
		const deleteEntered = Promise.withResolvers<void>()
		const deleteGate = Promise.withResolvers<void>()
		const firstDriver = new ClosingGateDriver()
		const stragglerDriver = new ClosingGateDriver()
		const drivers = [firstDriver, stragglerDriver]
		const minted = { index: 0 }
		const store = new GatedDefinitionStore({
			onDelete: async (id, _attempt, backing) => {
				deleteEntered.resolve()
				await deleteGate.promise
				await backing.delete(id)
			},
		})
		const tool = createDatabaseTool({
			store,
			drivers: {
				memory: () => {
					const driver = drivers[minted.index] ?? createInMemoryDriver()
					minted.index += 1
					return driver
				},
			},
		})
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const destroying = tool.execute({ operation: 'destroy', id: 'shop' }, createTestToolContext())
		await deleteEntered.promise
		await tool.execute({ operation: 'tables', id: 'shop' }, createTestToolContext())
		deleteGate.resolve()

		expect(await destroying).toEqual({ id: 'shop', destroyed: true })
		expect(firstDriver.closeCalls).toBe(1)
		expect(stragglerDriver.closeCalls).toBe(1)
		const afterError = await readToolboxRejection(
			tool.execute({ operation: 'tables', id: 'shop' }, createTestToolContext()),
		)
		expect(isToolboxError(afterError) ? afterError.code : undefined).toBe('TOOL')
	})

	it('closes cached handle when store.delete rejects and releases lock when store.get rejects', async () => {
		const cachedDriver = new ClosingGateDriver()
		const deleteFailStore = new GatedDefinitionStore({
			onDelete: async () => {
				throw new Error('store delete failed')
			},
		})
		const cachedTool = createDatabaseTool({
			store: deleteFailStore,
			drivers: { memory: () => cachedDriver },
		})
		await cachedTool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const deleteError = await readToolboxRejection(
			cachedTool.execute({ operation: 'destroy', id: 'shop' }, createTestToolContext()),
		)
		expect(deleteError instanceof Error ? deleteError.message : '').toContain('store delete failed')
		expect(cachedDriver.closeCalls).toBe(1)

		const getFailStore = new GatedDefinitionStore({
			onGet: async (_id, attempt) => {
				if (attempt === 1) throw new Error('store get failed')
				return undefined
			},
		})
		const uncachedTool = createDatabaseTool({
			store: getFailStore,
			drivers: { memory: createInMemoryDriver },
		})
		const getError = await readToolboxRejection(
			uncachedTool.execute({ operation: 'destroy', id: 'ghost' }, createTestToolContext()),
		)
		expect(getError instanceof Error ? getError.message : '').toContain('store get failed')
		expect(
			await uncachedTool.execute(
				{ operation: 'create', id: 'ghost', tables: createItemTables() },
				createTestToolContext(),
			),
		).toEqual({ id: 'ghost', tables: ['items'] })
	})

	it('forwards context.signal with and without timeout on operations supporting OperationOptions', async () => {
		for (const timeout of [undefined, 60_000]) {
			const tool = createDatabaseTool(timeout === undefined ? {} : { timeout })
			await tool.execute(
				{ operation: 'create', id: 'shop', tables: createItemTables() },
				createTestToolContext(),
			)
			await tool.execute(
				{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('a') },
				createTestToolContext(),
			)
			const controller = new AbortController()
			controller.abort('caller stopped')
			const abortedContext = { signal: controller.signal }
			const calls: ReadonlyArray<Readonly<Record<string, unknown>>> = [
				{ operation: 'records', id: 'shop', table: 'items' },
				{ operation: 'count', id: 'shop', table: 'items' },
				{
					operation: 'aggregate',
					id: 'shop',
					table: 'items',
					function: 'count',
					column: 'id',
				},
				{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('b') },
				{ operation: 'set', id: 'shop', table: 'items', row: createItemRow('a') },
				{ operation: 'update', id: 'shop', table: 'items', key: 'a', changes: { price: 2 } },
				{ operation: 'remove', id: 'shop', table: 'items', key: 'a' },
			]
			for (const call of calls) {
				const error = await readToolboxRejection(tool.execute(call, abortedContext))
				expect(isToolboxError(error) ? error.code : undefined).toBe('DATABASE')
				expect(isToolboxError(error) ? error.context?.code : undefined).toBe('ABORTED')
			}
			expect(
				await tool.execute(
					{ operation: 'get', id: 'shop', table: 'items', key: 'a' },
					abortedContext,
				),
			).toEqual({ row: createItemRow('a') })
		}
	})
})

describe('createDatabaseTool — error paths', () => {
	it('throws a typed TOOL error for an unknown id (no cached handle, no store)', async () => {
		const tool = createDatabaseTool()
		const error = await readToolboxRejection(
			tool.execute({ operation: 'tables', id: 'missing' }, createTestToolContext()),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
	})

	it('throws a typed TOOL error for an unknown driver name on create', async () => {
		const tool = createDatabaseTool()
		const error = await readToolboxRejection(
			tool.execute(
				{ operation: 'create', id: 'shop', tables: createItemTables(), driver: 'nope' },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
	})

	it('throws a typed TOOL error for a duplicate create with the same id', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const error = await readToolboxRejection(
			tool.execute(
				{ operation: 'create', id: 'shop', tables: createItemTables() },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
	})

	it('names the operation faults and keys for malformed args and lists candidates for an unknown operation', async () => {
		const tool = createDatabaseTool()
		const error = await readToolboxRejection(
			Promise.resolve().then(() => tool.execute({ operation: 'create' }, createTestToolContext())),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(isToolError(error) ? error.context?.faults : undefined).toMatchObject([
			{ reason: 'missing', path: ['id'] },
			{ reason: 'missing', path: ['tables'] },
		])
		const text = error instanceof Error ? error.message : ''
		expect(text).toContain('id: missing; expected string')
		expect(text).toContain('tables: missing')

		const badOperation = await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute({ operation: 'nope', id: 'shop' }, createTestToolContext()),
			),
		)
		expect(isToolError(badOperation) ? badOperation.code : undefined).toBe('ARGUMENTS')
		const candidates = badOperation instanceof Error ? badOperation.message : ''
		for (const operation of ['create', 'records', 'aggregate', 'destroy']) {
			expect(candidates).toContain(`"${operation}"`)
		}
	})

	it('lists the registered drivers for an unknown driver', async () => {
		const tool = createDatabaseTool()
		const error = await readToolboxRejection(
			tool.execute(
				{ operation: 'create', id: 'shop', tables: createItemTables(), driver: 'nope' },
				createTestToolContext(),
			),
		)
		expect(error instanceof Error ? error.message : '').toContain(
			'unknown driver "nope"; send driver as one of "memory"',
		)
	})

	it('stops create, destroy, and reads when a stored row is refused by the store instead of overwriting it', async () => {
		const { store, table } = buildDatabaseStoreWithTable()
		const held = { id: 'shop', definition: { totally: 'not a definition' } }
		await table.set(held)
		const tool = createDatabaseTool({ store })
		for (const args of [
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			{ operation: 'destroy', id: 'shop' },
			{ operation: 'tables', id: 'shop' },
		]) {
			const error = await readToolboxRejection(tool.execute(args, createTestToolContext()))
			expect(isToolboxError(error) ? error.code : undefined).toBe('DATABASE')
			expect(error instanceof Error ? error.message : '').toContain('store.delete("shop")')
		}
		expect(await table.get('shop')).toEqual(held)
		await store.delete('shop')
		expect(
			await tool.execute(
				{ operation: 'create', id: 'shop', tables: createItemTables() },
				createTestToolContext(),
			),
		).toMatchObject({ id: 'shop' })
	})

	it('throws at construction when limit is not a positive safe integer', () => {
		for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
			const error = captureError(() => createDatabaseTool({ limit }))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain(
				'database tool refused option "limit"',
			)
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({
				reason: 'invalid',
				key: 'limit',
			})
		}
		expect(createDatabaseTool({ limit: 1 }).name).toBe(DATABASE_TOOL_NAME)
	})

	it('refuses an undeclared option key, a malformed option, and a bag that is not a record', () => {
		const refusals: ReadonlyArray<readonly [unknown, string, Readonly<Record<string, string>>]> = [
			[{ bogus: true }, 'refused option "bogus"', { reason: 'unknown', key: 'bogus' }],
			[{ readonly: 'yes' }, 'refused option "readonly"', { reason: 'invalid', key: 'readonly' }],
			[{ name: 5 }, 'refused option "name"', { reason: 'invalid', key: 'name' }],
			[
				{ description: 5 },
				'refused option "description"',
				{ reason: 'invalid', key: 'description' },
			],
			[
				{ drivers: { memory: 5 } },
				'refused option "drivers"',
				{ reason: 'invalid', key: 'drivers' },
			],
			[{ generator: 'key' }, 'refused option "generator"', { reason: 'invalid', key: 'generator' }],
			[{ store: 5 }, 'refused option "store"', { reason: 'invalid', key: 'store' }],
			[{ databases: 5 }, 'refused option "databases"', { reason: 'invalid', key: 'databases' }],
			[5, 'refused options (record)', { reason: 'record' }],
		]
		for (const [options, text, context] of refusals) {
			const error = captureError(() => Reflect.apply(createDatabaseTool, undefined, [options]))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain(text)
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual(context)
		}
	})

	it('keeps the default name when none is configured and takes a configured one', () => {
		const tool = createDatabaseTool({})
		expect(tool.name).toBe(DATABASE_TOOL_NAME)
		expect(createDatabaseTool({ name: 'ledger' }).name).toBe('ledger')
	})

	it('re-surfaces a row failing validation on add as a typed DATABASE error with context.code VALIDATION', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const error = await readToolboxRejection(
			tool.execute(
				{
					operation: 'add',
					id: 'shop',
					table: 'items',
					row: { id: 'a', name: 'x', price: 1, active: 'not-a-boolean' },
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DATABASE')
		expect(isToolboxError(error) ? error.context?.code : undefined).toBe('VALIDATION')
	})

	it('repairs no row value on write and names every fault', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const error = await readToolboxRejection(
			tool.execute(
				{
					operation: 'add',
					id: 'shop',
					table: 'items',
					row: { id: 'a', name: 'x', price: '36', active: 'true' },
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.context?.code : undefined).toBe('VALIDATION')
		const message = error instanceof Error ? error.message : ''
		expect(message).toContain('price')
		expect(message).toContain('active')
		const count = await tool.execute(
			{ operation: 'count', id: 'shop', table: 'items' },
			createTestToolContext(),
		)
		expect(count).toEqual({ count: 0 })
	})

	it('refuses a query operand mismatched to its column as DATABASE with context.code VALIDATION', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const error = await readToolboxRejection(
			tool.execute(
				{
					operation: 'records',
					id: 'shop',
					table: 'items',
					query: { conditions: [{ column: 'price', operator: 'equals', values: ['36'] }] },
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('DATABASE')
		expect(isToolboxError(error) ? error.context?.code : undefined).toBe('VALIDATION')
		expect(error instanceof Error ? error.message : '').toContain('price')
	})

	it('folds ASCII case in like over % and _ while preserving case in glob over * and ?', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{
				operation: 'add',
				id: 'shop',
				table: 'items',
				row: [createItemRow('a'), createItemRow('bc')],
			},
			createTestToolContext(),
		)
		const counts: number[] = []
		for (const [operator, pattern] of [
			['like', 'ITEM-%'],
			['like', 'item-_'],
			['glob', 'ITEM-*'],
			['glob', 'item-?'],
		]) {
			const result = await tool.execute(
				{
					operation: 'count',
					id: 'shop',
					table: 'items',
					query: { conditions: [{ column: 'name', operator, values: [pattern] }] },
				},
				createTestToolContext(),
			)
			counts.push(isRecord(result) && isNumber(result.count) ? result.count : -1)
		}
		expect(counts).toEqual([2, 1, 0, 1])
	})
})

describe('createDatabaseTool — readonly gates mutations, leaves reads open', () => {
	it('prevents mutating the exported frozen mutation list to bypass readonly', async () => {
		expect(Object.isFrozen(DATABASE_TOOL_MUTATIONS)).toBe(true)
		expect(Reflect.set(DATABASE_TOOL_MUTATIONS, '1', 'tables')).toBe(false)
		expect(Reflect.deleteProperty(DATABASE_TOOL_MUTATIONS, '1')).toBe(false)
		expect(DATABASE_TOOL_MUTATIONS.includes('add')).toBe(true)

		const tool = createDatabaseTool({ readonly: true, databases: { shop: buildItemsHandle() } })
		const error = await readToolboxRejection(
			tool.execute(
				{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('b') },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
	})

	it('throws TOOL on create/add/set/update/remove/destroy while allowing tables/get/records/count/aggregate', async () => {
		const handle = buildItemsHandle()
		await handle.table('items').add([{ id: 'a', name: 'x', price: 1, active: true }])
		const tool = createDatabaseTool({ readonly: true, databases: { shop: handle } })

		const mutations: ReadonlyArray<Readonly<Record<string, unknown>>> = [
			{ operation: 'create', id: 'other', tables: createItemTables() },
			{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('b') },
			{ operation: 'set', id: 'shop', table: 'items', row: createItemRow('a') },
			{ operation: 'update', id: 'shop', table: 'items', key: 'a', changes: { price: 2 } },
			{ operation: 'remove', id: 'shop', table: 'items', key: 'a' },
			{ operation: 'destroy', id: 'shop' },
		]
		for (const call of mutations) {
			const error = await readToolboxRejection(tool.execute(call, createTestToolContext()))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		}

		expect(
			await tool.execute({ operation: 'tables', id: 'shop' }, createTestToolContext()),
		).toEqual({
			tables: [expect.objectContaining({ name: 'items', primary: 'id' })],
		})
		expect(
			await tool.execute(
				{ operation: 'get', id: 'shop', table: 'items', key: 'a' },
				createTestToolContext(),
			),
		).toEqual({
			row: { id: 'a', name: 'x', price: 1, active: true },
		})
		expect(
			await tool.execute(
				{ operation: 'records', id: 'shop', table: 'items' },
				createTestToolContext(),
			),
		).toEqual({
			rows: [{ id: 'a', name: 'x', price: 1, active: true }],
			count: 1,
			truncated: false,
			limit: 1000,
		})
		expect(
			await tool.execute(
				{ operation: 'count', id: 'shop', table: 'items' },
				createTestToolContext(),
			),
		).toEqual({
			count: 1,
		})
		expect(
			await tool.execute(
				{
					operation: 'aggregate',
					id: 'shop',
					table: 'items',
					function: 'count',
					column: 'id',
				},
				createTestToolContext(),
			),
		).toEqual({ value: 1 })
	})
})

describe('createDatabaseTool — truncation & offset paging', () => {
	it('records over a small limit reports truncated:true, count == limit; offset paging walks the rest', async () => {
		const tool = createDatabaseTool({ limit: 2 })
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{
				operation: 'add',
				id: 'shop',
				table: 'items',
				row: [
					createItemRow('a'),
					createItemRow('b'),
					createItemRow('c'),
					createItemRow('d'),
					createItemRow('e'),
				],
			},
			createTestToolContext(),
		)

		const paged = await collectToolPages(tool, (offset) => ({
			operation: 'records',
			id: 'shop',
			table: 'items',
			query: { order: [{ column: 'id', direction: 'ascending' }], offset },
		}))
		for (const page of paged.pages) expect(page.count).toBe(page.rows.length)
		expect(paged.rows).toEqual([
			createItemRow('a'),
			createItemRow('b'),
			createItemRow('c'),
			createItemRow('d'),
			createItemRow('e'),
		])

		const first = await tool.execute(
			{
				operation: 'records',
				id: 'shop',
				table: 'items',
				query: { order: [{ column: 'id', direction: 'ascending' }] },
			},
			createTestToolContext(),
		)
		expect(isRecord(first) ? first.truncated : undefined).toBe(true)
		expect(isRecord(first) ? first.count : undefined).toBe(2)
	})
})

describe('createDatabaseTool — lazy re-mint over a shared store', () => {
	it('re-mints the handle on a second tool over the same store and deletes its definition on destroy', async () => {
		const store = createInMemoryDefinitionStore()
		// A shared driver instance (not a fresh one per tool) so the re-minted handle reads the
		// SAME underlying storage — proving the re-mint itself works, not that it doesn't throw.
		const sharedDriver = createInMemoryDriver()
		const drivers = createSharedInMemoryDrivers(sharedDriver)
		const toolA = createDatabaseTool({ store, drivers })
		await toolA.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await toolA.execute(
			{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('a') },
			createTestToolContext(),
		)

		const toolB = createDatabaseTool({ store, drivers })
		const result = await toolB.execute(
			{ operation: 'records', id: 'shop', table: 'items' },
			createTestToolContext(),
		)
		expect(isRecord(result) && Array.isArray(result.rows) ? result.rows : []).toEqual([
			createItemRow('a'),
		])

		await toolB.execute({ operation: 'destroy', id: 'shop' }, createTestToolContext())
		expect(await store.get('shop')).toBeUndefined()
	})
})

describe('createDatabaseTool — timeout option threads without breaking a normal op', () => {
	it('rejects negative, fractional, and unsafe timeouts at construction', () => {
		const invalid: readonly number[] = [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]
		for (const timeout of invalid) {
			const error = captureError(() => {
				createDatabaseTool({ timeout })
			})
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(isToolboxError(error) ? error.context : undefined).toStrictEqual({
				reason: 'invalid',
				key: 'timeout',
			})
		}
	})

	it('runs an ordinary create/add/records round trip without interference when timeout is configured', async () => {
		const tool = createDatabaseTool({ timeout: 5_000 })
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		await tool.execute(
			{ operation: 'add', id: 'shop', table: 'items', row: createItemRow('a') },
			createTestToolContext(),
		)
		const result = await tool.execute(
			{ operation: 'records', id: 'shop', table: 'items' },
			createTestToolContext(),
		)
		expect(isRecord(result) && Array.isArray(result.rows) ? result.rows : []).toEqual([
			createItemRow('a'),
		])
	})
})

describe('pressure: createDatabaseTool — 500-row batch add, full paging, slice update, destroy', () => {
	it('preserves exact counts across the round trip', async () => {
		const tool = createDatabaseTool({ limit: 100 })
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)

		const total = 500
		const batchSize = 50
		for (const batchIndex of Array.from({ length: total / batchSize }).keys()) {
			const start = batchIndex * batchSize
			const batch = Array.from({ length: batchSize }, (_unused, offset) =>
				createItemRow(String(start + offset).padStart(4, '0')),
			)
			const added = await tool.execute(
				{ operation: 'add', id: 'shop', table: 'items', row: batch },
				createTestToolContext(),
			)
			expect(isRecord(added) && Array.isArray(added.keys) ? added.keys.length : 0).toBe(batchSize)
		}

		const paged = await collectToolPages(tool, (offset) => ({
			operation: 'records',
			id: 'shop',
			table: 'items',
			query: { order: [{ column: 'id', direction: 'ascending' }], offset },
		}))
		expect(paged.rows).toHaveLength(total)

		const sliceIds = Array.from({ length: 25 }, (_unused, index) => String(index).padStart(4, '0'))
		const updated = await tool.execute(
			{
				operation: 'update',
				id: 'shop',
				table: 'items',
				key: sliceIds,
				changes: { active: false },
			},
			createTestToolContext(),
		)
		expect(isRecord(updated) && Array.isArray(updated.updated) ? updated.updated : []).toEqual(
			Array.from({ length: 25 }, () => true),
		)

		const inactive = await tool.execute(
			{
				operation: 'count',
				id: 'shop',
				table: 'items',
				query: { conditions: [{ column: 'active', operator: 'equals', values: [false] }] },
			},
			createTestToolContext(),
		)
		expect(inactive).toEqual({ count: 25 })

		const untouchedRow = await tool.execute(
			{
				operation: 'get',
				id: 'shop',
				table: 'items',
				key: '0499',
			},
			createTestToolContext(),
		)
		expect(isRecord(untouchedRow) ? untouchedRow.row : undefined).toEqual(createItemRow('0499'))

		const updatedRow = await tool.execute(
			{
				operation: 'get',
				id: 'shop',
				table: 'items',
				key: '0000',
			},
			createTestToolContext(),
		)
		expect(isRecord(updatedRow) ? updatedRow.row : undefined).toEqual(
			createItemRow('0000', { active: false }),
		)

		const destroyed = await tool.execute(
			{ operation: 'destroy', id: 'shop' },
			createTestToolContext(),
		)
		expect(destroyed).toEqual({ id: 'shop', destroyed: true })
	})
})

// ── createRelationTool — traverse/edit `@orkestrel/relation` relationships ───

// A shared 4-table relation graph: `accounts` has-many `contacts` and has-through `reps` through
// the `accountReps` junction; `contacts` belongs-to `account`; `reps` has-through `accounts`
// through the SAME junction (the inverse side) — enough shapes to exercise belongs/many/through.

describe('createRelationTool — manager resolution', () => {
	it('uses the sole registered manager by default when the call omits `manager`', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1', 'Acme')
		const tool = createRelationTool({ managers: { shop: manager } })
		const result = await tool.execute(
			{
				operation: 'load',
				model: 'accounts',
				key: 'a1',
				include: [],
			},
			createTestToolContext(),
		)
		expect(isRecord(result) ? result.row : undefined).toMatchObject({ id: 'a1', name: 'Acme' })
	})

	it('selects among two registered managers with an explicit `manager`', async () => {
		const shop = buildRelationManager()
		const other = buildRelationManager()
		await seedAccount(shop, 'a1', 'Shop Acme')
		await seedAccount(other, 'a1', 'Other Acme')
		const tool = createRelationTool({ managers: { shop, other } })
		const result = await tool.execute(
			{
				operation: 'load',
				manager: 'other',
				model: 'accounts',
				key: 'a1',
				include: [],
			},
			createTestToolContext(),
		)
		expect(isRecord(result) ? result.row : undefined).toMatchObject({ name: 'Other Acme' })
	})

	it('throws a typed TOOL error listing the registered manager keys for an unknown `manager` name', async () => {
		const manager = buildRelationManager()
		const tool = createRelationTool({ managers: { shop: manager } })
		const error = await readToolboxRejection(
			tool.execute(
				{
					operation: 'load',
					manager: 'ghost',
					model: 'accounts',
					key: 'a1',
					include: [],
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(isToolboxError(error) ? error.context?.managers : undefined).toEqual(['shop'])
	})

	it('throws a typed TOOL ambiguous error when two managers are registered and `manager` is omitted', async () => {
		const shop = buildRelationManager()
		const other = buildRelationManager()
		const tool = createRelationTool({ managers: { shop, other } })
		const error = await readToolboxRejection(
			tool.execute(
				{ operation: 'load', model: 'accounts', key: 'a1', include: [] },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(isToolboxError(error) ? error.context?.managers : undefined).toEqual(['shop', 'other'])
	})
})

describe('createRelationTool — model resolution', () => {
	it('throws a typed TOOL error listing the registered model names for an unknown `model` name', async () => {
		const manager = buildRelationManager()
		const tool = createRelationTool({ managers: { shop: manager } })
		const error = await readToolboxRejection(
			tool.execute(
				{ operation: 'load', model: 'ghost', key: 'a1', include: [] },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		const models = isToolboxError(error) ? error.context?.models : undefined
		expect(Array.isArray(models) ? [...models].sort() : []).toEqual([
			'accounts',
			'contacts',
			'reps',
		])
	})
})

describe('createRelationTool — load', () => {
	it('round-trips a single key with a nested dot-path include through its own relation', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1', 'Acme')
		await seedContact(manager, 'c1', 'a1', 'Wile')
		const tool = createRelationTool({ managers: { shop: manager } })
		const result = await tool.execute(
			{
				operation: 'load',
				model: 'accounts',
				key: 'a1',
				include: ['contacts.account'],
			},
			createTestToolContext(),
		)
		const row = isRecord(result) ? result.row : undefined
		const contacts = isRecord(row) && Array.isArray(row.contacts) ? row.contacts : []
		expect(contacts).toHaveLength(1)
		const contact = contacts[0]
		expect(isRecord(contact) ? contact.name : undefined).toBe('Wile')
		const account = isRecord(contact) ? contact.account : undefined
		expect(isRecord(account) ? account.id : undefined).toBe('a1')
	})

	it('resolves array keys positionally with an explicit null at any missed index', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1', 'Acme')
		const tool = createRelationTool({ managers: { shop: manager } })
		const result = await tool.execute(
			{
				operation: 'load',
				model: 'accounts',
				key: ['a1', 'ghost'],
				include: [],
			},
			createTestToolContext(),
		)
		const rows = isRecord(result) && Array.isArray(result.rows) ? result.rows : []
		expect(rows).toHaveLength(2)
		expect(isRecord(rows[0]) ? rows[0].id : undefined).toBe('a1')
		expect(rows[1]).toBeNull()
	})

	it('returns an explicit null preserved by JSON for a single-key miss', async () => {
		const tool = createRelationTool({ managers: { shop: buildRelationManager() } })
		const result = await tool.execute(
			{ operation: 'load', model: 'accounts', key: 'ghost', include: [] },
			createTestToolContext(),
		)
		expect(result).toEqual({ row: null })
		expect(JSON.stringify(result)).toBe('{"row":null}')
	})
})

describe('createRelationTool — find (sort / direction / offset, truncation & paging)', () => {
	it('repairs a lossless limit and refuses a lossy or nonnumeric limit at the Tool door', async () => {
		const manager = buildRelationManager()
		for (const id of ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']) await seedAccount(manager, id)
		const tool = createRelationTool({ managers: { shop: manager } })
		const result = await tool.execute(
			{ operation: 'find', model: 'accounts', include: [], limit: '5' },
			createTestToolContext(),
		)
		expect(isRecord(result) ? result.count : undefined).toBe(5)
		expect(isRecord(result) ? result.truncated : undefined).toBe(true)
		for (const limit of ['many', '0x10']) {
			const error = await readToolboxRejection(
				Promise.resolve().then(() =>
					tool.execute(
						{ operation: 'find', model: 'accounts', include: [], limit },
						createTestToolContext(),
					),
				),
			)
			expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
			expect(isToolError(error) ? error.context?.faults : undefined).toMatchObject([
				{ reason: 'type', path: ['limit'] },
			])
			expect(error instanceof Error ? error.message : '').toContain('limit: type')
		}
	})

	it('honors sort/direction/offset', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1', 'Alpha')
		await seedAccount(manager, 'a2', 'Bravo')
		await seedAccount(manager, 'a3', 'Charlie')
		const tool = createRelationTool({ managers: { shop: manager } })
		const result = await tool.execute(
			{
				operation: 'find',
				model: 'accounts',
				include: [],
				sort: 'name',
				direction: 'descending',
				offset: 1,
			},
			createTestToolContext(),
		)
		const rows = isRecord(result) && Array.isArray(result.rows) ? result.rows : []
		expect(rows.map((row) => (isRecord(row) ? row.name : undefined))).toEqual(['Bravo', 'Alpha'])
	})

	it('reports truncated:true and count equal to the effective limit for a small `limit` option', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1')
		await seedAccount(manager, 'a2')
		await seedAccount(manager, 'a3')
		const tool = createRelationTool({ managers: { shop: manager }, limit: 2 })
		const result = await tool.execute(
			{ operation: 'find', model: 'accounts', include: [] },
			createTestToolContext(),
		)
		expect(isRecord(result) ? result.truncated : undefined).toBe(true)
		expect(isRecord(result) ? result.count : undefined).toBe(2)
	})

	it('throws at construction when limit is not a positive safe integer so negative values cannot slice', async () => {
		const managers = { shop: buildRelationManager() }
		for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
			const error = captureError(() => createRelationTool({ managers, limit }))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('relation limit')
		}
		expect(createRelationTool({ managers, limit: 1 }).name).toBe(RELATION_TOOL_NAME)
	})

	it('throws at construction when depth is not a positive safe integer so NaN cannot lift the cap', () => {
		const managers = { shop: buildRelationManager() }
		for (const depth of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
			const error = captureError(() => createRelationTool({ managers, depth }))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('relation depth')
		}
		expect(createRelationTool({ managers, depth: 1 }).name).toBe(RELATION_TOOL_NAME)
	})

	it('walks every row through offset paging when driven by reported truncation', async () => {
		const manager = buildRelationManager()
		for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) await seedAccount(manager, id)
		const tool = createRelationTool({ managers: { shop: manager }, limit: 2 })
		const paged = await collectToolPages(tool, (offset) => ({
			operation: 'find',
			model: 'accounts',
			include: [],
			sort: 'id',
			direction: 'ascending',
			offset,
		}))
		expect(paged.rows.map((row) => (isRecord(row) ? row.id : undefined))).toEqual([
			'a1',
			'a2',
			'a3',
			'a4',
			'a5',
		])
	})
})

describe('createRelationTool — link / unlink / links round trip on a through relation', () => {
	it('keeps the pair linked on a failed unlink and completes removal on retry', async () => {
		const fault = new RelationError('INVALID', 'junction removal refused')
		const database = buildRelationDatabase(undefined, new JunctionFaultDriver(fault))
		const manager = buildRelationManager(database)
		const tool = createRelationTool({ managers: { shop: manager } })
		const context = createTestToolContext()
		const pair = { model: 'accounts', key: 'acc1', relation: 'reps' }
		await seedAccount(manager, 'acc1')
		await seedRep(manager, 'rep1')
		await expect(
			tool.execute({ ...pair, target: 'rep1', operation: 'link' }, context),
		).resolves.toEqual({ linked: true })
		try {
			await expect(
				tool.execute({ ...pair, target: 'rep1', operation: 'unlink' }, context),
			).rejects.toMatchObject({
				code: 'RELATION',
				context: { code: 'INVALID', operation: 'unlink' },
			})
			expect(await database.table('accountReps').count()).toBe(1)
			await expect(tool.execute({ ...pair, operation: 'links' }, context)).resolves.toMatchObject({
				keys: ['rep1'],
				count: 1,
			})
			await expect(
				tool.execute({ ...pair, target: 'rep1', operation: 'unlink' }, context),
			).resolves.toEqual({
				unlinked: true,
			})
			await expect(tool.execute({ ...pair, operation: 'links' }, context)).resolves.toMatchObject({
				keys: [],
				count: 0,
			})
			expect(await database.table('accountReps').count()).toBe(0)
		} finally {
			await database.close()
		}
	})

	it('reflects link then unlink in a subsequent links call', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1')
		await seedRep(manager, 'r1')
		const tool = createRelationTool({ managers: { shop: manager } })

		const before = await tool.execute(
			{
				operation: 'links',
				model: 'accounts',
				key: 'a1',
				relation: 'reps',
			},
			createTestToolContext(),
		)
		expect(isRecord(before) ? before.keys : undefined).toEqual([])

		const linked = await tool.execute(
			{
				operation: 'link',
				model: 'accounts',
				key: 'a1',
				relation: 'reps',
				target: 'r1',
			},
			createTestToolContext(),
		)
		expect(linked).toEqual({ linked: true })

		const after = await tool.execute(
			{
				operation: 'links',
				model: 'accounts',
				key: 'a1',
				relation: 'reps',
			},
			createTestToolContext(),
		)
		expect(isRecord(after) ? after.keys : undefined).toEqual(['r1'])

		const unlinked = await tool.execute(
			{
				operation: 'unlink',
				model: 'accounts',
				key: 'a1',
				relation: 'reps',
				target: 'r1',
			},
			createTestToolContext(),
		)
		expect(unlinked).toEqual({ unlinked: true })

		const removed = await tool.execute(
			{
				operation: 'links',
				model: 'accounts',
				key: 'a1',
				relation: 'reps',
			},
			createTestToolContext(),
		)
		expect(isRecord(removed) ? removed.keys : undefined).toEqual([])
	})

	it('reports truncated:true and a capped count for a links call over the configured limit', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1')
		for (const id of ['r1', 'r2', 'r3']) {
			await seedRep(manager, id)
			await manager.repository('accounts').link('a1', 'reps', id)
		}
		const tool = createRelationTool({ managers: { shop: manager }, limit: 2 })
		const result = await tool.execute(
			{
				operation: 'links',
				model: 'accounts',
				key: 'a1',
				relation: 'reps',
			},
			createTestToolContext(),
		)
		expect(isRecord(result) ? result.truncated : undefined).toBe(true)
		expect(isRecord(result) && Array.isArray(result.keys) ? result.keys.length : 0).toBe(2)
	})
})

describe('createRelationTool — depth cap', () => {
	it('throws a typed TOOL error when an include path exceeds the configured depth', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1')
		const tool = createRelationTool({ managers: { shop: manager }, depth: 1 })
		const error = await readToolboxRejection(
			tool.execute(
				{
					operation: 'load',
					model: 'accounts',
					key: 'a1',
					include: ['contacts.account'],
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
	})
})

describe('createRelationTool — error mapping (RelationError → typed RELATION)', () => {
	it('surfaces context.code NOT_THROUGH on link for a non-through relation', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1')
		await seedContact(manager, 'c1', 'a1')
		const tool = createRelationTool({ managers: { shop: manager } })
		const error = await readToolboxRejection(
			tool.execute(
				{
					operation: 'link',
					model: 'accounts',
					key: 'a1',
					relation: 'contacts',
					target: 'c1',
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('RELATION')
		expect(isToolboxError(error) ? error.context?.code : undefined).toBe('NOT_THROUGH')
	})

	it('surfaces context.code UNKNOWN_RELATION for an unknown relation name', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1')
		const tool = createRelationTool({ managers: { shop: manager } })
		const error = await readToolboxRejection(
			tool.execute(
				{
					operation: 'link',
					model: 'accounts',
					key: 'a1',
					relation: 'ghost',
					target: 'x',
				},
				createTestToolContext(),
			),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('RELATION')
		expect(isToolboxError(error) ? error.context?.code : undefined).toBe('UNKNOWN_RELATION')
	})

	it('forwards context.signal to every relation operation', async () => {
		const manager = buildRelationManager()
		await seedAccount(manager, 'a1')
		await seedRep(manager, 'r1')
		const tool = createRelationTool({ managers: { shop: manager } })
		const controller = new AbortController()
		controller.abort('caller stopped')
		const abortedContext = { signal: controller.signal }
		const calls: ReadonlyArray<Readonly<Record<string, unknown>>> = [
			{ operation: 'load', model: 'accounts', key: 'a1' },
			{ operation: 'load', model: 'accounts', key: ['a1'] },
			{ operation: 'find', model: 'accounts' },
			{ operation: 'link', model: 'accounts', key: 'a1', relation: 'reps', target: 'r1' },
			{ operation: 'unlink', model: 'accounts', key: 'a1', relation: 'reps', target: 'r1' },
			{ operation: 'links', model: 'accounts', key: 'a1', relation: 'reps' },
		]
		for (const call of calls) {
			const error = await readToolboxRejection(tool.execute(call, abortedContext))
			expect(isToolboxError(error) ? error.code : undefined).toBe('DATABASE')
			expect(isToolboxError(error) ? error.context?.code : undefined).toBe('ABORTED')
		}
	})
})

describe('createRelationTool — advertised name/depth/limit defaults', () => {
	it('uses RELATION_TOOL_NAME by default and honors a name override', () => {
		const manager = buildRelationManager()
		const tool = createRelationTool({ managers: { shop: manager } })
		expect(tool.name).toBe(RELATION_TOOL_NAME)

		const named = createRelationTool({ managers: { shop: manager }, name: 'graph' })
		expect(named.name).toBe('graph')
	})
})

describe('pressure: createRelationTool — 200-parent seed, nested load, 50-row link/unlink cycle', () => {
	it('resolves nested load across the full set and keeps link/unlink counts exact', async () => {
		const manager = buildRelationManager()
		const parentCount = 200
		for (const i of Array.from({ length: parentCount }).keys()) {
			const id = `a${String(i).padStart(4, '0')}`
			await seedAccount(manager, id)
			await seedContact(manager, `c${String(i).padStart(4, '0')}`, id)
		}
		const tool = createRelationTool({ managers: { shop: manager }, limit: 1000 })

		const found = await tool.execute(
			{
				operation: 'find',
				model: 'accounts',
				include: ['contacts.account'],
			},
			createTestToolContext(),
		)
		const rows = isRecord(found) && Array.isArray(found.rows) ? found.rows : []
		expect(rows).toHaveLength(parentCount)
		for (const row of rows) {
			const contacts = isRecord(row) && Array.isArray(row.contacts) ? row.contacts : []
			expect(contacts).toHaveLength(1)
			const contact = contacts[0]
			const account = isRecord(contact) ? contact.account : undefined
			expect(isRecord(account) ? account.id : undefined).toBe(isRecord(row) ? row.id : undefined)
		}

		// 50-row link/unlink cycle against a single parent's `reps` through relation — verify the
		// `links` count grows to exactly 50, then shrinks back to exactly 0.
		await seedAccount(manager, 'hub')
		const repIds = Array.from(
			{ length: 50 },
			(_unused, index) => `rep${String(index).padStart(3, '0')}`,
		)
		for (const id of repIds) await seedRep(manager, id)

		for (const [i, target] of repIds.entries()) {
			await tool.execute(
				{
					operation: 'link',
					model: 'accounts',
					key: 'hub',
					relation: 'reps',
					target,
				},
				createTestToolContext(),
			)
			const result = await tool.execute(
				{
					operation: 'links',
					model: 'accounts',
					key: 'hub',
					relation: 'reps',
				},
				createTestToolContext(),
			)
			expect(isRecord(result) ? result.count : undefined).toBe(i + 1)
		}

		for (const [i, target] of repIds.entries()) {
			await tool.execute(
				{
					operation: 'unlink',
					model: 'accounts',
					key: 'hub',
					relation: 'reps',
					target,
				},
				createTestToolContext(),
			)
			const result = await tool.execute(
				{
					operation: 'links',
					model: 'accounts',
					key: 'hub',
					relation: 'reps',
				},
				createTestToolContext(),
			)
			expect(isRecord(result) ? result.count : undefined).toBe(repIds.length - (i + 1))
		}
	})
})

// ── createInferTool — standalone JSON-Schema-from-samples utility ───────────

describe('createInferTool', () => {
	it('infers a parameters record from homogeneous object samples, deep-equal to the known contract 0.0.6 output', async () => {
		const tool = createInferTool()
		const manager = createToolManager()
		manager.add(tool)
		const result = await manager.execute({
			id: 'call-1',
			name: INFER_TOOL_NAME,
			arguments: {
				samples: [
					{ id: 1, name: 'Ada' },
					{ id: 2, name: 'Bob' },
				],
			},
		})
		if (!result.success) throw new Error(result.error)
		expect(result.value).toEqual({
			type: 'object',
			properties: { id: { type: 'integer' }, name: { type: 'string' } },
			required: ['id', 'name'],
			additionalProperties: false,
		})
	})

	it('adds a string format via the format toggle only when true', async () => {
		const tool = createInferTool()
		const samples = [
			{ createdAt: '2024-01-01T00:00:00.000Z' },
			{ createdAt: '2024-02-01T00:00:00.000Z' },
		]
		const withoutFormat = await tool.execute({ samples }, createTestToolContext())
		expect(withoutFormat).toEqual({
			type: 'object',
			properties: { createdAt: { type: 'string' } },
			required: ['createdAt'],
			additionalProperties: false,
		})
		const withFormat = await tool.execute({ samples, format: true }, createTestToolContext())
		expect(withFormat).toEqual({
			type: 'object',
			properties: { createdAt: { type: 'string', format: 'date-time' } },
			required: ['createdAt'],
			additionalProperties: false,
		})
	})

	it('adds an enum constraint via the enum toggle only when true', async () => {
		const tool = createInferTool()
		const samples = [{ status: 'open' }, { status: 'open' }, { status: 'closed' }]
		const withoutEnum = await tool.execute({ samples }, createTestToolContext())
		expect(withoutEnum).toEqual({
			type: 'object',
			properties: { status: { type: 'string' } },
			required: ['status'],
			additionalProperties: false,
		})
		const withEnum = await tool.execute({ samples, enum: true }, createTestToolContext())
		expect(withEnum).toEqual({
			type: 'object',
			properties: { status: { enum: ['closed', 'open'] } },
			required: ['status'],
			additionalProperties: false,
		})
	})

	it('throws a typed TOOL ToolboxError through the manager error envelope for zero samples', async () => {
		const tool = createInferTool()
		const manager = createToolManager()
		manager.add(tool)
		const result = await manager.execute({
			id: 'call-1',
			name: INFER_TOOL_NAME,
			arguments: { samples: [] },
		})
		if (result.success) throw new Error('expected empty samples to fail')
		expect(result.error).toBeDefined()

		const direct = await readToolboxRejection(
			Promise.resolve().then(() => tool.execute({ samples: [] }, createTestToolContext())),
		)
		expect(isToolError(direct) ? direct.code : undefined).toBe('ARGUMENTS')
		expect(direct instanceof Error ? direct.message : '').toContain('samples: constraint')
	})

	it('refuses malformed args (missing samples) through the Tool door', async () => {
		const tool = createInferTool()
		const missing = await readToolboxRejection(
			Promise.resolve().then(() => tool.execute({}, createTestToolContext())),
		)
		expect(isToolError(missing) ? missing.code : undefined).toBe('ARGUMENTS')

		const wrongType = await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute({ samples: 'not-an-array' }, createTestToolContext()),
			),
		)
		expect(isToolError(wrongType) ? wrongType.code : undefined).toBe('ARGUMENTS')
	})

	it('advertises name/description overrides on the returned ToolInterface', () => {
		const tool = createInferTool({ name: 'schema', description: 'Custom description.' })
		expect(tool.name).toBe('schema')
		expect(tool.description).toBe('Custom description.')
	})

	it('defaults: omitted format/enum behave as false', async () => {
		const tool = createInferTool()
		const dateResult = await tool.execute(
			{
				samples: [{ at: '2024-01-01T00:00:00.000Z' }],
			},
			createTestToolContext(),
		)
		expect(isRecord(dateResult) && isRecord(dateResult.properties)).toBe(true)
		const atSchema =
			isRecord(dateResult) && isRecord(dateResult.properties) ? dateResult.properties.at : undefined
		expect(isRecord(atSchema) ? atSchema.format : undefined).toBeUndefined()
	})

	it('heterogeneous samples (mixed object/string) still return a valid, value-wrapped parameters record', async () => {
		const tool = createInferTool()
		const result = await tool.execute({ samples: [{ a: 1 }, 'x'] }, createTestToolContext())
		expect(result).toEqual({
			type: 'object',
			properties: {
				value: {
					anyOf: [
						{
							type: 'object',
							properties: { a: { type: 'integer' } },
							required: ['a'],
							additionalProperties: false,
						},
						{ type: 'string' },
					],
				},
			},
			required: ['value'],
			additionalProperties: false,
		})
	})

	it('completes deep nesting and a large array sample without throwing', async () => {
		const tool = createInferTool()
		const deep = { a: { b: { c: { d: { e: 'leaf' } } } } }
		const array = Array.from({ length: 200 }, (_, i) => i)
		const result = await tool.execute({ samples: [{ deep, array }] }, createTestToolContext())
		expect(result).toBeDefined()
	})

	it('checks mixed candidates with exact indexes, coercibility, and faults only on invalid entries', async () => {
		const tool = createInferTool()
		const samples = [
			{ id: 1, name: 'Ada' },
			{ id: 2, name: 'Bob' },
		]
		const result = await tool.execute(
			{
				samples,
				candidates: [{ id: 3, name: 'Cy' }, { id: 4 }, 'not-a-record'],
			},
			createTestToolContext(),
		)
		expect(isRecord(result) ? result.checks : undefined).toEqual([
			{ index: 0, valid: true, coercible: true },
			{
				index: 1,
				valid: false,
				coercible: false,
				faults: [{ reason: 'missing', path: ['name'], expected: 'string' }],
			},
			{
				index: 2,
				valid: false,
				coercible: false,
				faults: [{ reason: 'type', path: [], expected: 'object', received: '"not-a-record"' }],
			},
		])
	})

	it('marks a coercible-only candidate invalid under the strict guard with coercible true and fault details', async () => {
		const tool = createInferTool()
		const result = await tool.execute(
			{
				samples: [{ name: 'Ada' }],
				candidates: [{ name: 7 }],
			},
			createTestToolContext(),
		)
		// contrast: createEndpointTool's enforcement NORMALIZES through `.parse` (7 coerces to '7' and
		// would be accepted); createInferTool's candidate check uses the strict `.is` guard, where a
		// number is never a string regardless of whether it coerces cleanly. `coercible: true` reports
		// that the normalizing parse WOULD accept it, and `.audit` reports against the strict guard, so
		// `faults` names the mismatch `valid: false` rests on.
		expect(isRecord(result) && Array.isArray(result.checks) ? result.checks[0] : undefined).toEqual(
			{
				index: 0,
				valid: false,
				coercible: true,
				faults: [{ reason: 'type', path: ['name'], expected: 'string', received: '7' }],
			},
		)
	})

	it('reports a named fault for an undeclared key on a candidate while normalizing parse drops it', async () => {
		const tool = createInferTool()
		const result = await tool.execute(
			{ samples: [{ name: 'Ada' }], candidates: [{ name: 'Ada', extra: 1 }] },
			createTestToolContext(),
		)
		expect(isRecord(result) && Array.isArray(result.checks) ? result.checks[0] : undefined).toEqual(
			{
				index: 0,
				valid: false,
				coercible: true,
				faults: [{ reason: 'extra', path: ['extra'] }],
			},
		)
	})

	it('marks a non-coercible wrong-type candidate invalid and non-coercible with non-empty faults', async () => {
		const tool = createInferTool()
		const result = await tool.execute(
			{
				samples: [{ name: 'Ada' }],
				candidates: [{ name: true }],
			},
			createTestToolContext(),
		)
		// discriminates the three cases together with c1's index-0 (conformant: valid + coercible)
		// and c2's index-0 (coercible-only: !valid but coercible) — this is the fully-rejected case:
		// !valid and !coercible, with faults populated.
		expect(isRecord(result) && Array.isArray(result.checks) ? result.checks[0] : undefined).toEqual(
			{
				index: 0,
				valid: false,
				coercible: false,
				faults: [{ reason: 'type', path: ['name'], expected: 'string', received: 'true' }],
			},
		)
	})

	it('returns wrapped { parameters, checks: [] } for an empty candidates array', async () => {
		const tool = createInferTool()
		const samples = [{ id: 1, name: 'Ada' }]
		const bare = await tool.execute({ samples }, createTestToolContext())
		const wrapped = await tool.execute({ samples, candidates: [] }, createTestToolContext())
		expect(isRecord(wrapped) ? wrapped.checks : undefined).toEqual([])
		expect(isRecord(wrapped) ? wrapped.parameters : undefined).toEqual(bare)
	})

	it('returns the bare parameters record when candidates are omitted', async () => {
		const tool = createInferTool()
		const result = await tool.execute(
			{ samples: [{ id: 1, name: 'Ada' }] },
			createTestToolContext(),
		)
		expect(isRecord(result) ? 'checks' in result : undefined).toBe(false)
		expect(result).toEqual({
			type: 'object',
			properties: { id: { type: 'integer' }, name: { type: 'string' } },
			required: ['id', 'name'],
			additionalProperties: false,
		})
	})

	it('checks candidates against the raw string schema for bare-value samples', async () => {
		const tool = createInferTool()
		const result = await tool.execute(
			{ samples: ['a', 'b'], candidates: ['x', 7] },
			createTestToolContext(),
		)
		expect(isRecord(result) ? result.parameters : undefined).toEqual({
			type: 'object',
			properties: { value: { type: 'string' } },
			required: ['value'],
			additionalProperties: false,
		})
		expect(isRecord(result) ? result.checks : undefined).toEqual([
			{ index: 0, valid: true, coercible: true },
			{
				index: 1,
				valid: false,
				coercible: true,
				faults: [{ reason: 'type', path: [], expected: 'string', received: '7' }],
			},
		])
	})

	it('rejects out-of-enum candidates when enum is true while ignoring format on checks', async () => {
		const tool = createInferTool()
		const enumResult = await tool.execute(
			{
				samples: [{ status: 'open' }, { status: 'open' }, { status: 'closed' }],
				enum: true,
				candidates: [{ status: 'closed' }, { status: 'unknown' }],
			},
			createTestToolContext(),
		)
		expect(isRecord(enumResult) ? enumResult.checks : undefined).toEqual([
			{ index: 0, valid: true, coercible: true },
			{
				index: 1,
				valid: false,
				coercible: false,
				faults: [{ reason: 'type', path: ['status'], expected: 'literal', received: '"unknown"' }],
			},
		])

		const formatResult = await tool.execute(
			{
				samples: [{ at: '2024-01-01T00:00:00.000Z' }],
				format: true,
				candidates: [{ at: 'not-an-email' }],
			},
			createTestToolContext(),
		)
		// format is never asserted — a non-email string in an email-inferred slot is still VALID.
		expect(isRecord(formatResult) ? formatResult.checks : undefined).toEqual([
			{ index: 0, valid: true, coercible: true },
		])
	})

	it('completes hostile candidates without an unhandled throw escaping to the manager', async () => {
		const tool = createInferTool()
		const manager = createToolManager()
		manager.add(tool)

		// a __proto__-carrying JSON.parse'd candidate is a plain JSON-safe value — it reaches
		// checker.is/.audit (both total) and yields a bounded, non-throwing verdict.
		const hostileParsed = JSON.parse('{"name":"Ada","__proto__":{"polluted":true}}')
		const parsedResult = await manager.execute({
			id: 'call-1',
			name: INFER_TOOL_NAME,
			arguments: { samples: [{ name: 'Ada' }], candidates: [hostileParsed] },
		})
		if (!parsedResult.success) throw new Error(parsedResult.error)
		const checks = isRecord(parsedResult.value) ? parsedResult.value.checks : undefined
		expect(Array.isArray(checks)).toBe(true)
		const verdicts = Array.isArray(checks)
			? checks.map((check) => (isRecord(check) ? check.valid : undefined))
			: []
		expect(verdicts.every((valid) => typeof valid === 'boolean')).toBe(true)

		// a throwing-getter Proxy is not a JSON-safe value at all — the Tool door refuses it (same
		// shape family as `samples`/`format`/`enum`), surfaced through the manager envelope, never as
		// an unhandled exception.
		const proxy = new Proxy(
			{ name: 'Ada' },
			{
				get() {
					throw new Error('hostile getter')
				},
			},
		)
		const proxyResult = await manager.execute({
			id: 'call-2',
			name: INFER_TOOL_NAME,
			arguments: { samples: [{ name: 'Ada' }], candidates: [proxy] },
		})
		if (proxyResult.success) throw new Error('expected the hostile proxy to fail')
		expect(proxyResult.error).toBeDefined()
	})

	it('refuses a non-array candidates arg through the Tool door and manager envelope', async () => {
		const tool = createInferTool()
		const manager = createToolManager()
		manager.add(tool)
		const result = await manager.execute({
			id: 'call-1',
			name: INFER_TOOL_NAME,
			arguments: { samples: [{ id: 1 }], candidates: 'nope' },
		})
		if (result.success) throw new Error('expected malformed candidates to fail')
		expect(result.error).toBeDefined()

		const direct = await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute({ samples: [{ id: 1 }], candidates: 'nope' }, createTestToolContext()),
			),
		)
		expect(isToolError(direct) ? direct.code : undefined).toBe('ARGUMENTS')
	})
})

// ── createEndpointTool — wraps one concrete endpoint over an inferred schema ─

describe('createEndpointTool', () => {
	it('infers and advertises parameters from samples', () => {
		const tool = createEndpointTool({
			name: 'lookupUser',
			description: 'Look up a user by id.',
			samples: [
				{ id: '1', name: 'Ada' },
				{ id: '2', name: 'Bob' },
			],
			execute: (args) => args,
		})
		expect(tool.parameters).toEqual({
			type: 'object',
			properties: { id: { type: 'string' }, name: { type: 'string' } },
			required: ['id', 'name'],
			additionalProperties: false,
		})
	})

	it('passes model-supplied args verbatim by reference when strict is false', async () => {
		const received = new ToolboxValue<unknown>(undefined)
		const tool = createEndpointTool(
			{
				name: 'echo',
				description: 'Echoes call args.',
				samples: [{ id: '1' }],
				execute: (args) => {
					received.value = args
					return null
				},
			},
			{ strict: false },
		)
		const args = { id: 'unrelated-shape', extra: { nested: true }, list: [1, 2, 3] }
		await tool.execute(args, createTestToolContext())
		expect(received.value).toBe(args)
	})

	// The door forwards the execution context on one path and is off on the other, so each path owns
	// its own proof and a fix to one cannot cover the other.
	it('forwards execution context cancellation on the contract-parsed path', async () => {
		const tool = createEndpointTool({
			name: 'watchUser',
			description: 'Waits until the caller stops waiting.',
			samples: [{ id: '1' }, { id: '2' }],
			execute: async (_args, context) => {
				await waitForAbort(context.signal)
				return 'observed'
			},
		})
		const cancellation = new AbortController()
		const running = tool.execute({ id: '1' }, { signal: cancellation.signal })
		cancellation.abort(new Error('cancelled mid-endpoint'))
		expect(await running).toBe('observed')
	})

	it('forwards execution context cancellation on the strict:false raw-passthrough path', async () => {
		const tool = createEndpointTool(
			{
				name: 'watchUser',
				description: 'Waits until the caller stops waiting.',
				samples: [{ id: '1' }, { id: '2' }],
				execute: async (_args, context) => {
					await waitForAbort(context.signal)
					return 'observed'
				},
			},
			{ strict: false },
		)
		const cancellation = new AbortController()
		const running = tool.execute({ id: '1' }, { signal: cancellation.signal })
		cancellation.abort(new Error('cancelled mid-endpoint'))
		expect(await running).toBe('observed')
	})

	it('coerces a scalar to its inferred type under default validation before running handler', async () => {
		const received = new ToolboxValue<unknown>(undefined)
		const tool = createEndpointTool({
			name: 'lookupUser',
			description: 'Look up a user by id.',
			samples: [
				{ id: '1', name: 'a' },
				{ id: '2', name: 'b' },
			],
			execute: (args) => {
				received.value = args
				return args
			},
		})
		await tool.execute({ id: 7, name: 'x' }, createTestToolContext())
		expect(received.value).toEqual({ id: '7', name: 'x' })
	})

	it('refuses a nonconforming call through the Tool door carrying its faults', async () => {
		const tool = createEndpointTool({
			name: 'lookupUser',
			description: 'Look up a user by id.',
			samples: [
				{ id: '1', name: 'a' },
				{ id: '2', name: 'b' },
			],
			execute: (args) => args,
		})
		const error = await readToolboxRejection(
			Promise.resolve().then(() =>
				tool.execute({ id: true, name: 'Ada' }, createTestToolContext()),
			),
		)
		expect(isToolError(error) ? error.code : undefined).toBe('ARGUMENTS')
		expect(isToolError(error) ? error.context?.faults : undefined).toEqual([
			{ reason: 'type', path: ['id'], expected: 'string', received: 'true' },
		])
	})

	it('returns a sync handler result as the manager value', async () => {
		const tool = createEndpointTool({
			name: 'add',
			description: 'Adds two numbers.',
			samples: [{ a: 1, b: 2 }],
			execute: (args) => Number(args.a) + Number(args.b),
		})
		const manager = createToolManager()
		manager.add(tool)
		const result = await manager.execute({
			id: 'call-1',
			name: 'add',
			arguments: { a: 3, b: 4 },
		})
		if (!result.success) throw new Error(result.error)
		expect(result.value).toBe(7)
	})

	it('returns an async handler result as the manager value', async () => {
		const tool = createEndpointTool({
			name: 'fetchUser',
			description: 'Fetches a user by id.',
			samples: [{ id: '1' }],
			execute: async (args) => {
				await Promise.resolve()
				return { id: args.id, name: 'Ada' }
			},
		})
		const manager = createToolManager()
		manager.add(tool)
		const result = await manager.execute({
			id: 'call-1',
			name: 'fetchUser',
			arguments: { id: '1' },
		})
		if (!result.success) throw new Error(result.error)
		expect(result.value).toEqual({ id: '1', name: 'Ada' })
	})

	it('surfaces a handler throw once through the manager error envelope', async () => {
		const tool = createEndpointTool({
			name: 'boom',
			description: 'Always fails.',
			samples: [{ x: 1 }],
			execute: () => {
				throw new Error('endpoint failure')
			},
		})
		const manager = createToolManager()
		manager.add(tool)
		const result = await manager.execute({ id: 'call-1', name: 'boom', arguments: { x: 1 } })
		if (result.success) throw new Error('expected the endpoint to fail')
		expect(result.error).toBe('endpoint failure')
		expect(result.error.split('endpoint failure').length).toBe(2)
	})

	it('surfaces an async handler rejection once through the manager error envelope', async () => {
		const tool = createEndpointTool({
			name: 'asyncBoom',
			description: 'Always rejects.',
			samples: [{ x: 1 }],
			execute: async () => {
				await Promise.resolve()
				throw new Error('async endpoint failure')
			},
		})
		const manager = createToolManager()
		manager.add(tool)
		const result = await manager.execute({ id: 'call-1', name: 'asyncBoom', arguments: { x: 1 } })
		if (result.success) throw new Error('expected the async endpoint to fail')
		expect(result.error).toBe('async endpoint failure')
		expect(result.error.split('async endpoint failure').length).toBe(2)
	})

	it('throws a typed TOOL ToolboxError at construction for empty samples', () => {
		const caught = captureError(() => {
			createEndpointTool({
				name: 'empty',
				description: 'No samples.',
				samples: [],
				execute: (args) => args,
			})
		})
		expect(isToolboxError(caught)).toBe(true)
		expect(isToolboxError(caught) ? caught.code : undefined).toBe('TOOL')
	})

	it('changes the advertised parameters with format and enum options', () => {
		const samples = [{ status: 'open' }, { status: 'open' }, { status: 'closed' }]
		const withoutEnum = createEndpointTool({
			name: 'status',
			description: 'Status endpoint.',
			samples,
			execute: (args) => args,
		})
		expect(withoutEnum.parameters).toEqual({
			type: 'object',
			properties: { status: { type: 'string' } },
			required: ['status'],
			additionalProperties: false,
		})
		const withEnum = createEndpointTool(
			{ name: 'status', description: 'Status endpoint.', samples, execute: (args) => args },
			{ enum: true },
		)
		expect(withEnum.parameters).toEqual({
			type: 'object',
			properties: { status: { enum: ['closed', 'open'] } },
			required: ['status'],
			additionalProperties: false,
		})
	})

	it('advertises the descriptor name/description', () => {
		const tool = createEndpointTool({
			name: 'custom',
			description: 'A custom endpoint.',
			samples: [{ x: 1 }],
			execute: (args) => args,
		})
		expect(tool.name).toBe('custom')
		expect(tool.description).toBe('A custom endpoint.')
	})

	it('advertises a value-wrapped root for non-object root samples', () => {
		const tool = createEndpointTool({
			name: 'text',
			description: 'Bare string samples.',
			samples: ['a', 'b', 'c'],
			execute: (args) => args,
		})
		expect(tool.parameters).toEqual({
			type: 'object',
			properties: { value: { type: 'string' } },
			required: ['value'],
			additionalProperties: false,
		})
	})

	it('passes raw args unchecked for bare-string samples when strict is false', async () => {
		const received = new ToolboxValue<unknown>(undefined)
		const tool = createEndpointTool(
			{
				name: 'text',
				description: 'Bare string samples.',
				samples: ['a', 'b', 'c'],
				execute: (args) => {
					received.value = args
					return 'ok'
				},
			},
			{ strict: false },
		)
		const args = { value: 'hello', unrelated: true }
		await tool.execute(args, createTestToolContext())
		expect(received.value).toEqual(args)
	})

	// ── default validation (v1–v8) ──────────────────────────────────────────

	it('parses conforming args and passes a deep-equal record to the handler', async () => {
		const received = new ToolboxValue<unknown>(undefined)
		const tool = createEndpointTool({
			name: 'lookupUser',
			description: 'Look up a user by id.',
			samples: [
				{ id: '1', name: 'Ada' },
				{ id: '2', name: 'Bob' },
			],
			execute: (args) => {
				received.value = args
				return args
			},
		})
		const args = { id: '1', name: 'Ada' }
		await tool.execute(args, createTestToolContext())
		// Normalization yields a parsed COPY, not the same reference — assert deep-equal.
		expect(received.value).toEqual(args)
	})

	it('rejects nonconforming args through the manager error envelope once without throwing at construction', async () => {
		const tool = createEndpointTool({
			name: 'lookupUser',
			description: 'Look up a user by id.',
			samples: [{ id: '1', name: 'Ada' }],
			execute: (args) => args,
		})
		const manager = createToolManager()
		manager.add(tool)
		const result = await manager.execute({
			id: 'call-1',
			name: 'lookupUser',
			// A boolean does not coerce to a string (unlike a number, which `parseString` stringifies) —
			// this is a genuine type mismatch, verified against the compiled contract directly.
			arguments: { id: true, name: 'Ada' },
		})
		if (result.success) throw new Error('expected malformed endpoint arguments to fail')
		expect(result.error).toBeDefined()
		expect(result.error.split('id: type').length).toBe(2)
	})

	it('rejects missing required or extra keys by default while passing extra keys when strict is false', async () => {
		// The door refuses what the closed inferred schema does not declare, where `parse` alone would
		// strip it, so the handler never reads a call with the key silently gone; only `strict: false`
		// passes it through raw.
		const definition = createLookupEndpointDefinition()
		const strict = createEndpointTool(definition)
		const caught = await captureToolboxFailure(async () => {
			await strict.execute({ id: '1' }, createTestToolContext())
		})
		expect(isToolError(caught) ? caught.code : undefined).toBe('ARGUMENTS')
		expect(isToolError(caught) ? caught.context?.faults : undefined).toMatchObject([
			{ reason: 'missing', path: ['name'] },
		])

		const strictEntered = createRecorder<readonly []>()
		const strictWithRecorder = createEndpointTool({
			...definition,
			execute: (args) => {
				strictEntered.handler()
				return args
			},
		})
		const extra = await captureToolboxFailure(async () => {
			await strictWithRecorder.execute(
				{ id: '1', name: 'Ada', extra: true },
				createTestToolContext(),
			)
		})
		expect(isToolError(extra) ? extra.context?.faults : undefined).toEqual([
			{ reason: 'extra', path: ['extra'] },
		])
		expect(strictEntered.calls).toHaveLength(0)

		const received = new ToolboxValue<unknown>(undefined)
		const lenient = createEndpointTool(
			{
				...definition,
				execute: (args) => {
					received.value = args
					return args
				},
			},
			{ strict: false },
		)
		await lenient.execute({ id: '1', name: 'Ada', extra: true }, createTestToolContext())
		expect(received.value).toEqual({ id: '1', name: 'Ada', extra: true })
	})

	it('enforces enum membership when enum is true', async () => {
		const samples = [{ status: 'open' }, { status: 'open' }, { status: 'closed' }]
		const received = new ToolboxValue<unknown>(undefined)
		const tool = createEndpointTool(
			{
				name: 'status',
				description: 'Status endpoint.',
				samples,
				execute: (args) => {
					received.value = args
					return args
				},
			},
			{ enum: true },
		)
		await tool.execute({ status: 'closed' }, createTestToolContext())
		expect(received.value).toEqual({ status: 'closed' })
		const caught = await captureToolboxFailure(async () => {
			await tool.execute({ status: 'pending' }, createTestToolContext())
		})
		expect(isToolError(caught) ? caught.code : undefined).toBe('ARGUMENTS')
		const text = caught instanceof Error ? caught.message : ''
		expect(text).toContain('send one of "closed", "open"')
	})

	it('never enforces format on { format: true } endpoints', async () => {
		const received = new ToolboxValue<unknown>(undefined)
		const tool = createEndpointTool(
			{
				name: 'notify',
				description: 'Notify by email.',
				samples: [{ email: 'ada@example.com' }, { email: 'bob@example.com' }],
				execute: (args) => {
					received.value = args
					return args
				},
			},
			{ format: true },
		)
		await tool.execute({ email: 'not-an-email' }, createTestToolContext())
		expect(received.value).toEqual({ email: 'not-an-email' })
	})

	it('accepts { value: string } and rejects { value: boolean } for bare-string samples', async () => {
		const received = new ToolboxValue<unknown>(undefined)
		const tool = createEndpointTool({
			name: 'text',
			description: 'Bare string samples.',
			samples: ['a', 'b', 'c'],
			execute: (args) => {
				received.value = args
				return args
			},
		})
		await tool.execute({ value: 'hello' }, createTestToolContext())
		expect(received.value).toEqual({ value: 'hello' })
		const caught = await captureToolboxFailure(async () => {
			// A boolean does not coerce to a string (unlike a number) — a genuine type mismatch.
			await tool.execute({ value: true }, createTestToolContext())
		})
		expect(isToolError(caught) ? caught.code : undefined).toBe('ARGUMENTS')
	})

	it('refuses hostile args without prototype pollution or unhandled throws', async () => {
		const tool = createEndpointTool({
			name: 'lookupUser',
			description: 'Look up a user by id.',
			samples: [{ id: '1', name: 'Ada' }],
			execute: (args) => args,
		})
		const hostile: unknown = JSON.parse('{"id":"1","name":"Ada","__proto__":{"polluted":true}}')
		if (!isRecord(hostile)) throw new Error('unreachable')
		const refused = await captureToolboxFailure(async () => {
			await tool.execute(hostile, createTestToolContext())
		})
		expect(isToolError(refused) ? refused.context?.faults : undefined).toEqual([
			{ reason: 'extra', path: ['__proto__'] },
		])
		const clean: Record<string, unknown> = {}
		expect(clean.polluted).toBeUndefined()

		const proxy = new Proxy(
			{ id: '1', name: 'Ada' },
			{
				get() {
					throw new Error('hostile getter')
				},
			},
		)
		const manager = createToolManager()
		manager.add(tool)
		const proxyResult = await manager.execute({
			id: 'call-1',
			name: 'lookupUser',
			arguments: proxy,
		})
		if (proxyResult.success) throw new Error('expected the hostile proxy to fail')
		expect(proxyResult.error).toBeDefined()
	})

	it('returns identical results across repeated executions with identical args', async () => {
		const samples = Array.from({ length: 50 }, (_, i) => ({ id: String(i), name: `user-${i}` }))
		const tool = createEndpointTool({
			name: 'lookupUser',
			description: 'Look up a user by id.',
			samples,
			execute: (args) => args,
		})
		const args = { id: '1', name: 'Ada' }
		const results: unknown[] = []
		for (const _ of Array.from({ length: 200 }).keys()) {
			results.push(await tool.execute(args, createTestToolContext()))
		}
		const first = results[0]
		expect(first).toEqual(args)
		for (const result of results) expect(result).toEqual(first)
	})
})

// ── refusal text — what a model reads must say what to send ──────────────────

describe('a refusal a model reads names what to send', () => {
	it('names the terminal, the form, and the fields to correct in terminal tool refusals', async () => {
		const manager = createTerminalManager()
		manager.add('agent')
		manager.add('reviewer')
		const askTool = createPromptTool({ manager, from: 'agent' })
		const answerTool = createAnswerTool({ manager, to: 'reviewer' })

		const unknownTerminal = await readToolboxRejection(
			askTool.execute(createAskCall('ghost', 'confirm', 'ok?'), createTestToolContext()),
		)
		expect(unknownTerminal instanceof Error ? unknownTerminal.message : '').toBe(
			'unknown terminal "ghost"; send to as one of "agent", "reviewer"',
		)
		expect(isToolboxError(unknownTerminal) ? unknownTerminal.context : undefined).toMatchObject({
			to: 'ghost',
			known: ['agent', 'reviewer'],
			count: 2,
		})

		const unknownForm = await readToolboxRejection(
			answerTool.execute(
				{ operation: 'answer', id: 'ghost', values: { value: true } },
				createTestToolContext(),
			),
		)
		expect(unknownForm instanceof Error ? unknownForm.message : '').toContain(
			'unknown form "ghost"; call { "operation": "pending" }',
		)

		const asked = manager.ask(
			'agent',
			'reviewer',
			createForm({ fields: [{ control: 'text', name: 'value', rule: { required: true } }] }),
		)
		const [form] = manager.pending('reviewer')
		if (form === undefined) throw new Error('expected a parked form')
		const rejected = await readToolboxRejection(
			answerTool.execute({ operation: 'answer', id: form.id, values: {} }, createTestToolContext()),
		)
		expect(isToolboxError(rejected) ? rejected.code : undefined).toBe('ANSWER')
		const text = rejected instanceof Error ? rejected.message : ''
		expect(text).toContain('correct these fields and answer again')
		expect(text).toContain('"value": "This field is required"')

		const undeclared = await readToolboxRejection(
			answerTool.execute(
				{ operation: 'answer', id: form.id, values: { ['x'.repeat(5000)]: 'a' } },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(undeclared) ? undeclared.code : undefined).toBe('ANSWER')
		expect((undeclared instanceof Error ? undeclared.message : '').length).toBeLessThanOrEqual(2048)

		const malformed = await readToolboxRejection(
			answerTool.execute(
				{ operation: 'answer', id: form.id, values: { value: { nested: 1 } } },
				createTestToolContext(),
			),
		)
		expect(malformed instanceof Error ? malformed.message : '').toContain(
			'send values as a record of each field name',
		)
		manager.answer('reviewer', form.id, { value: 'Ada' })
		await asked
	})

	it('bounds unknown-terminal candidates and reports an empty manager', async () => {
		const crowded = createTerminalManager()
		crowded.add('agent')
		for (const index of Array.from({ length: 30 }).keys()) {
			crowded.add(`${'terminal-'.repeat(400)}${index}`)
		}
		const refused = await readToolboxRejection(
			createPromptTool({ manager: crowded, from: 'agent' }).execute(
				createAskCall('x'.repeat(5000), 'confirm', 'ok?'),
				createTestToolContext(),
			),
		)
		const text = refused instanceof Error ? refused.message : ''
		expect(text.length).toBeLessThanOrEqual(2048)
		expect(text).toContain('"agent"')
		expect(text).toContain('more')

		const empty = await readToolboxRejection(
			createPromptTool({ manager: createTerminalManager(), from: 'agent' }).execute(
				createAskCall('ghost', 'confirm', 'ok?'),
				createTestToolContext(),
			),
		)
		expect(empty instanceof Error ? empty.message : '').toBe(
			'unknown terminal "ghost"; no mounted terminal name is available',
		)
	})

	it('encodes and caps a long registered tool name in the describe refusal', async () => {
		const manager = createToolManager()
		const long = `${'n'.repeat(3000)}\nfake line`
		manager.add(createTool({ name: long, execute: () => 'x' }))
		for (const index of Array.from({ length: 20 }).keys()) {
			manager.add(createTool({ name: `${'m'.repeat(3000)}${index}`, execute: () => 'x' }))
		}
		const error = await readToolboxRejection(
			createDescribeTool(manager).execute({ name: 'ghost' }, createTestToolContext()),
		)
		const text = error instanceof Error ? error.message : ''
		expect(text.length).toBeLessThanOrEqual(2048)
		expect(text).not.toContain('\nfake line')
		expect(text).toContain('send name as one of "')
		expect(text).toContain('more')
	})

	it('caps translated upstream text for long table, key, and relation names', async () => {
		const database = createDatabaseTool()
		await database.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const table = await readToolboxRejection(
			database.execute(
				{ operation: 'get', id: 'shop', table: 'x'.repeat(5000), key: 'a' },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(table) ? table.code : undefined).toBe('DATABASE')
		expect((table instanceof Error ? table.message : '').length).toBeLessThanOrEqual(2048)

		const row = createItemRow('k'.repeat(5000))
		await database.execute(
			{ operation: 'add', id: 'shop', table: 'items', row },
			createTestToolContext(),
		)
		const duplicate = await readToolboxRejection(
			database.execute(
				{ operation: 'add', id: 'shop', table: 'items', row },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(duplicate) ? duplicate.code : undefined).toBe('DATABASE')
		expect((duplicate instanceof Error ? duplicate.message : '').length).toBeLessThanOrEqual(2048)

		const relation = await readToolboxRejection(
			createRelationTool({ managers: { shop: buildRelationManager() } }).execute(
				{ operation: 'links', model: 'accounts', key: 'a1', relation: 'x'.repeat(5000) },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(relation) ? relation.code : undefined).toBe('RELATION')
		expect((relation instanceof Error ? relation.message : '').length).toBeLessThanOrEqual(2048)

		const closed = buildRelationDatabase('d'.repeat(5000))
		const tool = createRelationTool({ managers: { shop: buildRelationManager(closed) } })
		await closed.close()
		const underneath = await readToolboxRejection(
			tool.execute(
				{ operation: 'links', model: 'accounts', key: 'a1', relation: 'reps' },
				createTestToolContext(),
			),
		)
		expect(isToolboxError(underneath) ? underneath.code : undefined).toBe('DATABASE')
		expect((underneath instanceof Error ? underneath.message : '').length).toBeLessThanOrEqual(2048)
	})

	it('caps a wrapped definition with many undeclared keys at the strict gate', async () => {
		// The key length sets how close the report's last kept line lands to the report's own limit.
		for (const padding of Array.from({ length: 60 }, (_, index) => 'k'.repeat(index))) {
			const definition = Object.fromEntries([
				['id', 'wrapped'],
				['name', 'wrapped'],
				['phases', []],
				...Array.from({ length: 200 }, (_, index) => [`${padding}-${index}`, index]),
			])
			const tool = Reflect.apply(createWorkflowTool, undefined, [
				definition,
				createWorkflowRunner(),
			])
			const error = await readToolboxRejection(tool.execute({}, createTestToolContext()))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect((error instanceof Error ? error.message : '').length).toBeLessThanOrEqual(2048)
		}
	})

	it('lists the managers and models and states what an include path holds in the relation tool', async () => {
		const tool = createRelationTool({ managers: { shop: buildRelationManager() } })
		const manager = await readToolboxRejection(
			tool.execute(
				{ operation: 'load', manager: 'ghost', model: 'accounts', key: 'a1' },
				createTestToolContext(),
			),
		)
		expect(manager instanceof Error ? manager.message : '').toContain(
			'unknown relation manager "ghost"; send manager as one of "shop"',
		)
		const model = await readToolboxRejection(
			tool.execute({ operation: 'load', model: 'ghost', key: 'a1' }, createTestToolContext()),
		)
		expect(model instanceof Error ? model.message : '').toContain(
			'unknown model "ghost"; send model as one of "accounts"',
		)
		const include = await readToolboxRejection(
			tool.execute(
				{ operation: 'load', model: 'accounts', key: 'a1', include: ['contacts..account'] },
				createTestToolContext(),
			),
		)
		expect(include instanceof Error ? include.message : '').toContain(
			'malformed include path "contacts..account"; send dot-separated relation names',
		)
		const ambiguous = createRelationTool({
			managers: { one: buildRelationManager(), two: buildRelationManager() },
		})
		const unresolved = await readToolboxRejection(
			ambiguous.execute(
				{ operation: 'load', model: 'accounts', key: 'a1' },
				createTestToolContext(),
			),
		)
		expect(unresolved instanceof Error ? unresolved.message : '').toContain(
			'send manager as one of "one", "two"',
		)
	})

	it('names the id and the operations a readonly database tool accepts', async () => {
		const tool = createDatabaseTool()
		await tool.execute(
			{ operation: 'create', id: 'shop', tables: createItemTables() },
			createTestToolContext(),
		)
		const duplicate = await readToolboxRejection(
			tool.execute(
				{ operation: 'create', id: 'shop', tables: createItemTables() },
				createTestToolContext(),
			),
		)
		expect(duplicate instanceof Error ? duplicate.message : '').toContain(
			'database "shop" already exists; use it, destroy it first, or send another id',
		)
		const readonly = await readToolboxRejection(
			createDatabaseTool({ readonly: true }).execute(
				{ operation: 'destroy', id: 'shop' },
				createTestToolContext(),
			),
		)
		expect(readonly instanceof Error ? readonly.message : '').toContain(
			'call tables, get, records, count, or aggregate',
		)
	})

	it('states what to do past the depth bound and on a cycle in the agent tool', async () => {
		const registry = createAgentRegistry({
			providers: { main: new ScriptedProvider([{ content: 'x' }]) },
		})
		const depth = await readToolboxRejection(
			createAgentTool(registry, { provider: 'main', depth: AGENT_TOOL_DEPTH }).execute(
				{ task: 'x' },
				createTestToolContext(),
			),
		)
		expect(depth instanceof Error ? depth.message : '').toContain('without delegating')
		const cycle = await readToolboxRejection(
			createAgentTool(registry, { provider: 'main', ancestry: ['agent:main'] }).execute(
				{ task: 'x' },
				createTestToolContext(),
			),
		)
		const text = cycle instanceof Error ? cycle.message : ''
		expect(text).toContain('without delegating')
		expect(text).not.toContain('send another provider')
	})

	it('states what to do past the depth bound in the workflow tool', async () => {
		const tool = createWorkflowTool(createNestedWorkflow(), createWorkflowRunner(), {
			lineage: buildToolLineageFixture(MAX_WORKFLOW_CHAIN + 1),
		})
		const error = await readToolboxRejection(
			tool.execute({ ...createNestedWorkflow('deep') }, createTestToolContext()),
		)
		expect(error instanceof Error ? error.message : '').toContain(
			'without nesting another workflow',
		)
	})
})
