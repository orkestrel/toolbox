import { isProviderAbortError } from '@orkestrel/agent'
import { isRecord } from '@orkestrel/contract'
import { createInMemoryDriver } from '@orkestrel/database'
import { createTerminalManager } from '@orkestrel/terminal'
import { createRecorder, waitForAbort } from '@orkestrel/test'
import { createTool } from '@orkestrel/tool'
import { buildEntryId, createWorkflowRunner } from '@orkestrel/workflow'
import { createWorkspaceManager } from '@orkestrel/workspace'
import { createDatabaseTool, createWorkflowTool } from '@src/core'
import {
	buildAgentDesk,
	buildDatabaseStoreWithTable,
	buildFormSchema,
	buildInheritedCallers,
	buildItemsHandle,
	buildRelationDatabase,
	buildRelationManager,
	buildShiftingCaller,
	buildTerminals,
	buildToolLineageFixture,
	buildUnreadableCallers,
	buildWorkflowLineageFixture,
	buildWorkspaceSeed,
	CallerInstance,
	captureToolboxFailure,
	ClosingGateDriver,
	collectDatabaseDispatchCases,
	collectOwnStrings,
	collectToolPages,
	collectWorkflowLineageCases,
	collectWorkspaceDispatchCases,
	collectWorkspaceText,
	createAskCall,
	createCallerToolContext,
	createDeskTurn,
	createItemRow,
	createItemTables,
	createLookupEndpointDefinition,
	createNestedWorkflow,
	createOpaqueLeafRegistry,
	createOpenAuthority,
	createSharedInMemoryDrivers,
	createTestDatabase,
	createTestDefinition,
	createTestTaskController,
	createTestTimer,
	createTestToolContext,
	createWorkflowProviderCall,
	DATABASE_DISPATCH_AXES,
	DATABASE_DISPATCH_SPOKEN_RULES,
	DESK_OPERATIONS,
	DESK_TEXT,
	executeThroughManager,
	GatedDefinitionStore,
	JunctionFaultDriver,
	LOOKALIKE_PATHS,
	LOOKALIKE_SEED,
	MalformedAgent,
	matchesFileIdentity,
	ORDERS_SEED,
	PATH_CALLS,
	readToolboxRejection,
	readToolboxSummary,
	RecordingToolManager,
	RecordingWorkflowStorage,
	releaseTestTaskControllers,
	renderRequestText,
	RETURNS_SEED,
	ScriptedProvider,
	SECRET_SEED,
	seedAccount,
	seedContact,
	seedRep,
	seedWorkspaceDesk,
	SyncThrowAgent,
	TOOLBOX_TERMINALS,
	ToolboxValue,
	WORKFLOW_LINEAGE_AXES,
	WORKFLOW_LINEAGE_SPOKEN_RULES,
	WORKSPACE_DISPATCH_AXES,
	WORKSPACE_DISPATCH_SPOKEN_RULES,
	WORKSPACE_TOOL_OPERATIONS,
} from './setup.js'
import { afterEach, describe, expect, it } from 'vitest'

describe('setup', () => {
	afterEach(releaseTestTaskControllers)

	it('returns a fresh closable live database from createTestDatabase', async () => {
		const first = createTestDatabase()
		const second = createTestDatabase()

		expect(second).not.toBe(first)
		expect(first.name).toEqual(expect.any(String))
		await first.open()
		await first.close()
		await second.close()
	})

	it('builds the mixed-column indexed versioned fixture from createTestDefinition', () => {
		const defaultDefinition = createTestDefinition()
		const namedDefinition = createTestDefinition('warehouse')

		expect(defaultDefinition).toEqual({
			id: 'shop',
			driver: 'memory',
			tables: {
				items: {
					columns: {
						id: 'string',
						price: { primitive: 'number', optional: true },
						name: 'string',
					},
				},
			},
			primary: { items: 'id' },
			indexes: { items: [['name'], ['name', 'price']] },
			version: 3,
		})
		expect(namedDefinition.id).toBe('warehouse')
	})

	it('returns a fresh non-aborted signal context from createTestToolContext', () => {
		const first = createTestToolContext()
		const second = createTestToolContext()

		expect(first.signal).toBeInstanceOf(AbortSignal)
		expect(first.signal).not.toBe(second.signal)
		expect(first.signal.aborted).toBe(false)
		expect(first.caller).toBeUndefined()
	})

	it('wires a real task controller with defaults and caller options via createTestTaskController', async () => {
		const defaultController = await createTestTaskController()
		expect(defaultController.input).toEqual({})
		expect(defaultController.aborted).toBe(false)
		expect(defaultController.attempt).toBe(1)
		expect(defaultController.results()).toEqual([])

		const abortController = new AbortController()
		const wired = await createTestTaskController({
			signal: abortController.signal,
			input: { path: '/repo' },
		})
		expect(wired.input).toEqual({ path: '/repo' })
		abortController.abort('stop')
		await waitForAbort(wired.signal)
		expect(wired.aborted).toBe(true)
	})

	it('records journal entries, snapshots, and leading rejections in RecordingWorkflowStorage', async () => {
		const storage = new RecordingWorkflowStorage()
		const first: Parameters<typeof storage.snapshots.set>[0] = {
			id: 'wf',
			name: 'wf',
			status: 'running',
			bail: false,
			paused: false,
			sequence: 0,
			phases: [],
			created: 1,
			updated: 1,
		}
		const second = { ...first, sequence: 1, updated: 2 }
		const entry: Parameters<typeof storage.journal.save>[0] = {
			id: buildEntryId('wf', 0),
			run: 'wf',
			sequence: 0,
			event: 'execute',
			owner: 'test',
			timestamp: 1,
			path: [],
			snapshot: first,
		}

		await storage.journal.save(entry)
		await storage.snapshots.set(first)
		await storage.snapshots.set(second)
		expect(storage.attempts).toBe(3)
		expect(storage.recordedEntries).toEqual([entry])
		expect(await storage.snapshots.get('wf')).toEqual(second)
		await storage.snapshots.delete('wf')
		expect(await storage.snapshots.get('wf')).toBeUndefined()

		const failingStorage = new RecordingWorkflowStorage(2)
		await expect(failingStorage.journal.save(entry)).rejects.toThrow('checkpoint refused')
		await expect(failingStorage.snapshots.set(first)).rejects.toThrow('checkpoint refused')
		await failingStorage.journal.save(entry)
		await failingStorage.snapshots.set(first)
		expect(failingStorage.attempts).toBe(4)
		expect(failingStorage.recordedEntries).toEqual([entry])
		expect(failingStorage.recordedSnapshots).toEqual([first])
	})

	it('replays scripted turns, records tools, honours abort, and throws failure in ScriptedProvider', async () => {
		const provider = new ScriptedProvider([{ content: 'first' }, { content: 'second' }])

		const one = await provider.generate(
			[{ id: 'm1', role: 'user', content: 'go' }],
			new AbortController().signal,
			[{ name: 'search' }, { name: 'read' }],
		)
		const two = await provider.generate([], new AbortController().signal)
		const three = await provider.generate([], new AbortController().signal)

		expect(one.content).toBe('first')
		expect(two.content).toBe('second')
		expect(three.content).toBe('second')
		expect(provider.started).toBe(3)
		expect(provider.calls.map((call) => call.tools)).toEqual([['search', 'read'], [], []])

		const abortedController = new AbortController()
		abortedController.abort()
		const abortError = await provider
			.generate([], abortedController.signal)
			.catch((caught: unknown) => caught)
		expect(isProviderAbortError(abortError)).toBe(true)

		const failure = new Error('scripted failure')
		const failingProvider = new ScriptedProvider([{ content: 'unreached' }], { failure })
		await expect(failingProvider.generate([], new AbortController().signal)).rejects.toBe(failure)

		const entered = Promise.withResolvers<void>()
		const gate = Promise.withResolvers<void>()
		const gatedProvider = new ScriptedProvider([{ content: 'released' }], {
			entered,
			gate: gate.promise,
		})
		const pending = gatedProvider.generate([], new AbortController().signal)
		await entered.promise
		expect(gatedProvider.started).toBe(1)
		gate.resolve()
		expect((await pending).content).toBe('released')
	})

	it('creates a permissive fallback authority via createOpenAuthority', () => {
		const authority = createOpenAuthority()
		const decision = authority.evaluate({
			call: { id: 'c1', name: 'workspace', arguments: {} },
		})

		expect(decision.verdict).toBe('allow')
	})

	it('returns non-string runtime content and real wrapped status from MalformedAgent', async () => {
		const agent = new MalformedAgent()
		const result = await agent.generate()

		expect(typeof result.content).toBe('number')
		expect(agent.id).toBe('malformed')
		expect(agent.status).toBe('idle')
		expect(typeof agent.emitter.on).toBe('function')
		expect(typeof agent.context.workspaces.workspaces).toBe('function')
	})

	it('throws synchronously from SyncThrowAgent.generate and exposes real wrapped state', () => {
		const failure = new Error('sync boom')
		const agent = new SyncThrowAgent(failure)
		expect(agent.id).toBe('sync-throw')
		expect(agent.status).toBe('idle')
		expect(() => agent.generate()).toThrow(failure)
	})

	it('gates, counts, and optionally fails close in ClosingGateDriver', async () => {
		const entered = Promise.withResolvers<void>()
		const gate = Promise.withResolvers<void>()
		const driver = new ClosingGateDriver({ entered, gate: gate.promise })
		const closing = driver.close()
		await entered.promise
		expect(driver.closeCalls).toBe(1)
		gate.resolve()
		await closing

		const failing = new ClosingGateDriver({ failure: new Error('close boom') })
		await expect(failing.close()).rejects.toThrow('close boom')
		expect(failing.closeCalls).toBe(1)
	})

	it('intercepts reads, writes, and deletes in GatedDefinitionStore while delegating to real storage', async () => {
		const seed = createTestDefinition('shop')
		const deleted: string[] = []
		const store = new GatedDefinitionStore({
			seed: [seed],
			onGet: (id, attempt, backing) =>
				attempt === 1 ? Promise.resolve(undefined) : backing.get(id),
			onDelete: async (id, _attempt, backing) => {
				deleted.push(id)
				await backing.delete(id)
			},
		})
		expect(await store.get('shop')).toBeUndefined()
		expect(await store.get('shop')).toEqual(seed)
		expect(store.gets).toBe(2)
		await store.delete('shop')
		expect(store.deletes).toBe(1)
		expect(deleted).toEqual(['shop'])
		expect(await store.get('shop')).toBeUndefined()
	})

	it('arms, fires, and cancels deterministic timers via createTestTimer', () => {
		const timer = createTestTimer()
		const fired: number[] = []

		timer.timer(() => fired.push(0), 5)
		const cancelSecond = timer.timer(() => fired.push(1), 5)
		expect(timer.armed).toBe(2)

		timer.fire(0)
		cancelSecond()
		timer.fire(1)
		expect(fired).toEqual([0])
		expect(timer.cancelled).toBe(1)
	})

	it('stores and updates a wrapped mutable value in ToolboxValue', () => {
		const box = new ToolboxValue('initial')
		expect(box.value).toBe('initial')
		box.value = 'updated'
		expect(box.value).toBe('updated')
	})

	it('constructs nested workflow fixtures and summarizes records via createNestedWorkflow and readToolboxSummary', () => {
		const workflow = createNestedWorkflow('sample')
		expect(workflow.id).toBe('sample')
		expect(workflow.phases).toHaveLength(1)
		expect(readToolboxSummary({ status: 'completed', count: 2 })).toEqual({
			status: 'completed',
			count: 2,
		})
		expect(readToolboxSummary({ status: 'completed' })).toBeUndefined()
	})

	it('builds confirm, select, checkbox, and text schemas via buildFormSchema and createAskCall', () => {
		expect(buildFormSchema('confirm', 'Ok?')).toEqual({
			fields: [{ control: 'confirm', name: 'value', label: 'Ok?' }],
		})
		expect(buildFormSchema('select', 'Pick')).toMatchObject({
			fields: [{ control: 'select', name: 'value', label: 'Pick' }],
		})
		expect(buildFormSchema('checkbox', 'Many')).toMatchObject({
			fields: [{ control: 'checkbox', name: 'value', label: 'Many' }],
		})
		expect(createAskCall('human', 'text', 'Name?')).toEqual({
			to: 'human',
			schema: { fields: [{ control: 'text', name: 'value', label: 'Name?' }] },
		})
	})

	it('builds alternating workflow and tool lineages and provider calls', () => {
		expect(buildWorkflowLineageFixture(2)).toEqual([
			'workflow:w0',
			'agent:a1',
			'workflow:w1',
			'agent:a2',
			'workflow:w2',
		])
		expect(buildToolLineageFixture(0)).toEqual([])
		expect(buildToolLineageFixture(2)).toEqual([
			'workflow:w0',
			'agent:a1',
			'workflow:w1',
			'agent:a2',
		])
		const call = createWorkflowProviderCall('nested', 'step')
		expect(call.tools).toHaveLength(1)
		expect(call.tools?.[0]?.arguments).toMatchObject({ id: 'nested', bail: true })
	})

	it('captures rejections and executes workflow tools via readToolboxRejection, captureToolboxFailure, and executeThroughManager', async () => {
		const rejected = await readToolboxRejection(Promise.reject(new Error('boom')))
		const resolved = await readToolboxRejection(Promise.resolve('ok'))
		const syncThrown = await captureToolboxFailure(() => {
			throw new Error('sync')
		})
		expect(rejected).toBeInstanceOf(Error)
		expect(resolved).toBeUndefined()
		expect(syncThrown).toBeInstanceOf(Error)

		const tool = createWorkflowTool(createNestedWorkflow('via-mgr'), createWorkflowRunner())
		const outcome = await executeThroughManager(tool)
		expect(outcome.success ? outcome.value : undefined).toEqual({
			status: 'completed',
			count: 1,
		})
	})

	it('creates item tables, item rows, and live item handles', async () => {
		expect(createItemTables()).toHaveProperty('items')
		expect(createItemRow('a', { active: false })).toEqual({
			id: 'a',
			name: 'item-a',
			price: 10,
			active: false,
		})
		const handle = buildItemsHandle()
		const table = handle.table('items')
		await table.set({ id: 'a', name: 'item-a', price: 10, active: true })
		expect(await table.get('a')).toEqual({ id: 'a', name: 'item-a', price: 10, active: true })
		await handle.close()
	})

	it('throws a fault on the first junction removal in JunctionFaultDriver and succeeds thereafter', async () => {
		const driver = new JunctionFaultDriver(new Error('junction fault'))
		const database = buildRelationDatabase('fault-test', driver)
		await database.open()
		expect(() => driver.delete('accountReps', 'j1')).toThrow('junction fault')
		expect(await driver.delete('accountReps', 'j1')).toBe(false)
		expect(await driver.delete('accounts', 'a1')).toBe(false)
		await database.close()
	})

	it('creates relation databases, managers, and seeded accounts, contacts, and reps', async () => {
		const database = buildRelationDatabase('shop')
		expect(database.name).toBe('shop')
		const manager = buildRelationManager(database)
		await seedAccount(manager, 'a1', 'Acme')
		await seedContact(manager, 'c1', 'a1', 'Ada')
		await seedRep(manager, 'r1', 'Lin')

		expect(await manager.repository('accounts').table.get('a1')).toEqual({ id: 'a1', name: 'Acme' })
		expect(await manager.repository('contacts').table.get('c1')).toEqual({
			id: 'c1',
			name: 'Ada',
			accountId: 'a1',
		})
		expect(await manager.repository('reps').table.get('r1')).toEqual({ id: 'r1', name: 'Lin' })
		await database.close()
	})

	it('builds workflow registries, shared drivers, endpoint definitions, terminals, and database definition stores', async () => {
		const registry = createOpaqueLeafRegistry()
		expect(registry.leaf?.(await createTestTaskController())).toBe('leaf')

		const driver = createInMemoryDriver()
		const shared = createSharedInMemoryDrivers(driver)
		expect(shared.memory?.()).toBe(driver)

		const endpoint = createLookupEndpointDefinition()
		expect(endpoint.execute({ id: '1' })).toEqual({ id: '1' })

		const manager = createTerminalManager()
		buildTerminals(manager)
		expect(TOOLBOX_TERMINALS).toHaveLength(10)
		expect(manager.terminal('t0')).toBeDefined()

		const { store, table } = buildDatabaseStoreWithTable()
		await store.set(createTestDefinition('stored'))
		expect(await table.get('stored')).toBeDefined()
	})

	it('builds workspace seeds, contract implication cases, and desk helpers', async () => {
		const seed = buildWorkspaceSeed()
		expect(seed).toHaveLength(2)
		expect(WORKSPACE_TOOL_OPERATIONS).toHaveLength(11)
		expect(DESK_OPERATIONS).toHaveLength(11)
		expect(PATH_CALLS).toHaveLength(7)
		expect(DESK_TEXT.code).toBe('7731')
		expect(ORDERS_SEED['orders.txt']).toBe(DESK_TEXT.orders)
		expect(RETURNS_SEED['returns.txt']).toBe(DESK_TEXT.returns)
		expect(SECRET_SEED['secret.md']).toBe(DESK_TEXT.secret)
		expect(LOOKALIKE_PATHS).toContain('./notes.md')
		expect(LOOKALIKE_SEED['./notes.md']).toBe('Lookalike at ./notes.md.')

		const desk = seedWorkspaceDesk(createWorkspaceManager())
		expect(collectWorkspaceText(desk.orders)).toEqual(ORDERS_SEED)
		expect(matchesFileIdentity(desk.orders.files(), desk.orders.files())).toBe(true)
		expect(matchesFileIdentity(desk.orders.files(), desk.returns.files())).toBe(false)

		const context = createCallerToolContext({ workspace: desk.orders, files: undefined })
		expect(context.caller).toEqual({ workspace: desk.orders, files: undefined })
	})

	it('records tool contexts in RecordingToolManager and drives buildAgentDesk turns', async () => {
		const tools = new RecordingToolManager()
		tools.add(createTool({ name: 'echo', description: 'Echo', execute: (args) => args }))
		const customContext = createCallerToolContext(undefined)
		await tools.execute({ id: 'c1', name: 'echo', arguments: { ok: true } }, customContext)
		expect(tools.contexts).toEqual([customContext])

		const desk = buildAgentDesk([
			createDeskTurn(['switch', { workspace: 'returns' }]),
			{ content: 'done' },
		])
		const result = await desk.agent.generate()
		expect(result.content).toBe('done')
		expect(renderRequestText(desk.provider.calls[0])).toContain('orders')
	})

	it('collects own strings and produces shifting, unreadable, instance, and inherited callers', () => {
		expect(collectOwnStrings({ alpha: ['beta', { gamma: 'delta' }] }, 4)).toEqual([
			'alpha',
			'0',
			'beta',
			'1',
			'gamma',
			'delta',
			'length',
		])

		const reads = createRecorder<readonly []>()
		const shifting = buildShiftingCaller(reads)
		expect(Reflect.get(shifting, 'files')).toEqual(['notes.md'])
		expect(Reflect.get(shifting, 'files')).toBe('notes.md')

		const workspace = createWorkspaceManager().add({ id: 'w' })
		expect(buildUnreadableCallers(workspace).length).toBeGreaterThanOrEqual(4)
		expect(new CallerInstance(workspace, ['notes.md']).workspace).toBe(workspace)
		expect(buildInheritedCallers(workspace)).toHaveLength(2)
	})

	it('paginates truncated tool queries via collectToolPages', async () => {
		const tool = createDatabaseTool({ limit: 2 })
		await tool.execute(
			{
				operation: 'create',
				id: 'shop',
				tables: { items: { columns: { id: 'string', name: 'string' } } },
			},
			createTestToolContext(),
		)
		for (const id of ['a', 'b', 'c']) {
			await tool.execute(
				{ operation: 'add', id: 'shop', table: 'items', row: { id, name: `n-${id}` } },
				createTestToolContext(),
			)
		}

		const paged = await collectToolPages(tool, (offset) => ({
			operation: 'records',
			id: 'shop',
			table: 'items',
			query: { order: [{ column: 'id', direction: 'ascending' }], offset },
		}))
		expect(paged.pages).toHaveLength(2)
		expect(paged.rows.map((row) => (isRecord(row) ? row.id : undefined))).toEqual(['a', 'b', 'c'])
	})

	it('collects live workspace, database, and workflow matrix cases', async () => {
		expect(WORKSPACE_DISPATCH_AXES.caller).toHaveLength(5)
		expect(WORKSPACE_DISPATCH_SPOKEN_RULES.length).toBeGreaterThan(0)
		expect(DATABASE_DISPATCH_AXES.operation).toHaveLength(4)
		expect(DATABASE_DISPATCH_SPOKEN_RULES.length).toBeGreaterThan(0)
		expect(WORKFLOW_LINEAGE_AXES.form).toHaveLength(4)
		expect(WORKFLOW_LINEAGE_SPOKEN_RULES.length).toBeGreaterThan(0)

		const workspaceCases = await collectWorkspaceDispatchCases()
		const databaseCases = await collectDatabaseDispatchCases()
		const workflowCases = await collectWorkflowLineageCases()

		expect(workspaceCases.length).toBeGreaterThan(0)
		expect(databaseCases.length).toBeGreaterThan(0)
		expect(workflowCases.length).toBeGreaterThan(0)
	})
})
