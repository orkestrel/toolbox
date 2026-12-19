import type { DatabaseDefinition, DatabaseInterface } from '@orkestrel/database'
import { createInMemoryDriver } from '@orkestrel/database'
import { createInMemoryDefinitionStore, DatabaseResolver, isToolboxError } from '@src/core'
import {
	buildDatabaseStoreWithTable,
	captureToolboxFailure,
	createTestDatabase,
	createTestDefinition,
	GatedDefinitionStore,
} from '../../../setup.js'
import { describe, expect, it } from 'vitest'

describe('DatabaseResolver', () => {
	it('copies initial handles and owns subsequent cache mutations', async () => {
		const seeded = createTestDatabase()
		const added = createTestDatabase()
		const databases: Record<string, DatabaseInterface> = { seeded }
		const resolver = new DatabaseResolver({
			databases,
			drivers: { memory: createInMemoryDriver },
		})

		expect(resolver.has('seeded')).toBe(true)
		expect(resolver.get('seeded')).toBe(seeded)
		resolver.set('added', added)
		expect(resolver.get('added')).toBe(added)
		expect(Object.hasOwn(databases, 'added')).toBe(false)
		resolver.delete('added')
		expect(resolver.has('added')).toBe(false)

		await seeded.close()
		await added.close()
	})

	it('constructs and caches a named stored definition with all schema configuration', async () => {
		const store = createInMemoryDefinitionStore()
		const driver = createInMemoryDriver()
		await store.set({
			id: 'shop',
			driver: 'memory',
			tables: { items: { columns: { code: 'string', name: 'string' } } },
			primary: { items: 'code' },
			indexes: { items: [['name']] },
			version: 4,
		})
		const databases: Record<string, DatabaseInterface> = {}
		const resolver = new DatabaseResolver({
			databases,
			drivers: { memory: () => driver },
			generator: () => 'generated',
			store,
		})

		const database = await resolver.resolve('shop')
		expect(database.name).toBe('shop')
		expect(database.export().items?.primary).toBe('code')
		expect(await database.table('items').add({ name: 'generated row' })).toBe('generated')
		expect(await database.table('items').get('generated')).toEqual({
			code: 'generated',
			name: 'generated row',
		})
		if (driver.metadata === undefined)
			throw new Error('expected InMemoryDriver metadata capability')
		const metadata = await driver.metadata()
		expect(metadata?.version).toBe(4)
		expect(metadata?.schema[0]?.indexes).toEqual([['name']])
		expect(await resolver.resolve('shop')).toBe(database)
		expect(Object.hasOwn(databases, 'shop')).toBe(false)

		await database.close()
	})

	it('throws a typed tool error for an unknown database', async () => {
		const resolver = new DatabaseResolver({ drivers: { memory: createInMemoryDriver } })

		const caught = await resolver.resolve('missing').then(
			() => undefined,
			(error: unknown) => error,
		)
		expect(isToolboxError(caught)).toBe(true)
		expect(isToolboxError(caught) ? caught.code : undefined).toBe('TOOL')
		expect(caught instanceof Error ? caught.message : '').toContain('"operation": "create"')
	})

	it('stops resolution when a stored row is refused by the store instead of reading as unknown', async () => {
		const { store, table } = buildDatabaseStoreWithTable()
		await table.set({ id: 'shop', definition: { totally: 'not a definition' } })
		const resolver = new DatabaseResolver({ drivers: { memory: createInMemoryDriver }, store })
		const caught = await resolver.resolve('shop').then(
			() => undefined,
			(error: unknown) => error,
		)
		expect(isToolboxError(caught) ? caught.code : undefined).toBe('DATABASE')
	})

	it('lists the registered drivers when a stored definition names an unregistered driver', async () => {
		const { store } = buildDatabaseStoreWithTable()
		await store.set({ id: 'shop', driver: 'sqlite', tables: {} })
		const resolver = new DatabaseResolver({ drivers: { memory: createInMemoryDriver }, store })
		const caught = await resolver.resolve('shop').then(
			() => undefined,
			(error: unknown) => error,
		)
		expect(isToolboxError(caught) ? caught.code : undefined).toBe('TOOL')
		const text = caught instanceof Error ? caught.message : ''
		expect(text).toContain('"sqlite"')
		expect(text).toContain('memory')
	})
})

describe('DatabaseResolver — concurrent resolve coalescing and invalidation', () => {
	it('coalesces concurrent resolve calls to a single store read and driver construction', async () => {
		const gate = Promise.withResolvers<DatabaseDefinition | undefined>()
		const entered = Promise.withResolvers<void>()
		const calls = { driver: 0 }
		const store = new GatedDefinitionStore({
			onGet: () => {
				entered.resolve()
				return gate.promise
			},
		})
		const resolver = new DatabaseResolver({
			drivers: {
				memory: () => {
					calls.driver += 1
					return createInMemoryDriver()
				},
			},
			store,
		})

		const first = resolver.resolve('shop')
		const second = resolver.resolve('shop')
		await entered.promise
		gate.resolve(createTestDefinition('shop'))
		const [left, right] = await Promise.all([first, second])

		expect(right).toBe(left)
		expect(store.gets).toBe(1)
		expect(calls.driver).toBe(1)
		await left.close()
	})

	it('prevents resurrection when delete runs while resolve awaits store.get', async () => {
		const gate = Promise.withResolvers<DatabaseDefinition | undefined>()
		const entered = Promise.withResolvers<void>()
		const calls = { driver: 0 }
		const store = new GatedDefinitionStore({
			onGet: () => {
				entered.resolve()
				return gate.promise
			},
		})
		const resolver = new DatabaseResolver({
			drivers: {
				memory: () => {
					calls.driver += 1
					return createInMemoryDriver()
				},
			},
			store,
		})

		const pending = resolver.resolve('shop')
		await entered.promise
		resolver.delete('shop')
		gate.resolve(createTestDefinition('shop'))
		const caught = await pending.then(
			() => undefined,
			(error: unknown) => error,
		)

		expect(isToolboxError(caught) ? caught.code : undefined).toBe('TOOL')
		expect(resolver.has('shop')).toBe(false)
		expect(calls.driver).toBe(0)
	})

	it('invalidates an earlier resolve across delete and an overlapping replacement resolve', async () => {
		const firstGate = Promise.withResolvers<DatabaseDefinition | undefined>()
		const firstEntered = Promise.withResolvers<void>()
		const secondGate = Promise.withResolvers<DatabaseDefinition | undefined>()
		const secondEntered = Promise.withResolvers<void>()
		const calls = { driver: 0 }
		const store = new GatedDefinitionStore({
			onGet: (_id, attempt) => {
				if (attempt === 1) {
					firstEntered.resolve()
					return firstGate.promise
				}
				secondEntered.resolve()
				return secondGate.promise
			},
		})
		const resolver = new DatabaseResolver({
			drivers: {
				memory: () => {
					calls.driver += 1
					return createInMemoryDriver()
				},
			},
			store,
		})

		const first = resolver.resolve('shop')
		await firstEntered.promise
		resolver.delete('shop')
		const second = resolver.resolve('shop')
		await secondEntered.promise
		secondGate.resolve(undefined)
		firstGate.resolve(createTestDefinition('shop'))

		const [firstError, secondError] = await Promise.all([
			first.then(
				() => undefined,
				(error: unknown) => error,
			),
			second.then(
				() => undefined,
				(error: unknown) => error,
			),
		])

		expect(isToolboxError(firstError) ? firstError.code : undefined).toBe('TOOL')
		expect(isToolboxError(secondError) ? secondError.code : undefined).toBe('TOOL')
		expect(resolver.has('shop')).toBe(false)
		expect(calls.driver).toBe(0)
	})

	it('returns a handle set while resolve awaits store.get without constructing a duplicate', async () => {
		const gate = Promise.withResolvers<DatabaseDefinition | undefined>()
		const entered = Promise.withResolvers<void>()
		const calls = { driver: 0 }
		const store = new GatedDefinitionStore({
			onGet: () => {
				entered.resolve()
				return gate.promise
			},
		})
		const replacement = createTestDatabase()
		const resolver = new DatabaseResolver({
			drivers: {
				memory: () => {
					calls.driver += 1
					return createInMemoryDriver()
				},
			},
			store,
		})

		const pending = resolver.resolve('shop')
		await entered.promise
		resolver.set('shop', replacement)
		gate.resolve(createTestDefinition('shop'))
		const resolved = await pending

		expect(resolved).toBe(replacement)
		expect(resolver.get('shop')).toBe(replacement)
		expect(calls.driver).toBe(0)
		await replacement.close()
	})

	it('leaves no rejected entry cached when store.get throws synchronously', async () => {
		const store = new GatedDefinitionStore({
			onGet: (_id, attempt) => {
				if (attempt === 1) throw new Error('sync store fault')
				return Promise.resolve(createTestDefinition('shop'))
			},
		})
		const resolver = new DatabaseResolver({
			drivers: { memory: createInMemoryDriver },
			store,
		})

		const firstError = await resolver.resolve('shop').then(
			() => undefined,
			(error: unknown) => error,
		)
		expect(firstError instanceof Error ? firstError.message : '').toContain('sync store fault')

		const recovered = await resolver.resolve('shop')
		expect(recovered.name).toBe('shop')
		expect(store.gets).toBe(2)
		await recovered.close()
	})

	it('rejects coalescing when store.get synchronously invalidates the key before returning', async () => {
		const firstGate = Promise.withResolvers<DatabaseDefinition | undefined>()
		const secondGate = Promise.withResolvers<DatabaseDefinition | undefined>()
		const box: { resolver?: DatabaseResolver } = {}
		const store = new GatedDefinitionStore({
			onGet: (_id, attempt) => {
				if (attempt === 1) {
					box.resolver?.delete('shop')
					return firstGate.promise
				}
				return secondGate.promise
			},
		})
		const resolver = new DatabaseResolver({
			drivers: { memory: createInMemoryDriver },
			store,
		})
		box.resolver = resolver

		const first = resolver.resolve('shop')
		const second = resolver.resolve('shop')
		expect(store.gets).toBe(2)
		firstGate.resolve(createTestDefinition('shop'))
		secondGate.resolve(createTestDefinition('shop'))

		const [firstError, recovered] = await Promise.all([
			first.then(
				() => undefined,
				(error: unknown) => error,
			),
			second,
		])
		expect(isToolboxError(firstError) ? firstError.code : undefined).toBe('TOOL')
		expect(recovered.name).toBe('shop')
		await recovered.close()
	})
})

describe('DatabaseResolver — construction refuses options that leave the resolver unusable', () => {
	it('refuses a missing drivers registry, naming the option', async () => {
		for (const args of [[], [{}], [{ drivers: undefined }], [{ drivers: 'memory' }]]) {
			const error = await captureToolboxFailure(() => Reflect.construct(DatabaseResolver, args))
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('drivers')
			expect(isToolboxError(error) ? error.context?.key : undefined).toBe('drivers')
		}
	})

	it('refuses an options bag that is not a record, naming the bag', async () => {
		for (const options of [null, 5, 'options', []]) {
			const error = await captureToolboxFailure(() =>
				Reflect.construct(DatabaseResolver, [options]),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(isToolboxError(error) ? error.context : undefined).toEqual({ reason: 'record' })
			expect(error instanceof Error ? error.message : '').toContain(
				'database resolver refused options (record): expected a plain record',
			)
		}
	})

	it('refuses a drivers registry whose member is not a factory function', async () => {
		const error = await captureToolboxFailure(() =>
			Reflect.construct(DatabaseResolver, [{ drivers: { memory: 5 } }]),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(isToolboxError(error) ? error.context : undefined).toEqual({
			reason: 'invalid',
			key: 'drivers',
		})
	})

	it('refuses a definition store that holds no get function', async () => {
		const error = await captureToolboxFailure(() =>
			Reflect.construct(DatabaseResolver, [
				{ drivers: { memory: createInMemoryDriver }, store: {} },
			]),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(isToolboxError(error) ? error.context : undefined).toEqual({
			reason: 'invalid',
			key: 'store',
		})
	})

	it('refuses live databases whose member is not a database', async () => {
		for (const databases of [{ shop: 5 }, { shop: {} }, { shop: null }]) {
			const error = await captureToolboxFailure(() =>
				Reflect.construct(DatabaseResolver, [
					{ drivers: { memory: createInMemoryDriver }, databases },
				]),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(isToolboxError(error) ? error.context : undefined).toEqual({
				reason: 'invalid',
				key: 'databases',
			})
		}
	})

	it('refuses a generator that is not a function', async () => {
		for (const generator of ['uuid', 5, null, {}]) {
			const error = await captureToolboxFailure(() =>
				Reflect.construct(DatabaseResolver, [
					{ drivers: { memory: createInMemoryDriver }, generator },
				]),
			)
			expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
			expect(error instanceof Error ? error.message : '').toContain('generator')
			expect(isToolboxError(error) ? error.context : undefined).toEqual({
				reason: 'invalid',
				key: 'generator',
			})
		}
	})

	it('refuses an undeclared option key', async () => {
		const error = await captureToolboxFailure(() =>
			Reflect.construct(DatabaseResolver, [
				{ drivers: { memory: createInMemoryDriver }, handles: {} },
			]),
		)
		expect(isToolboxError(error) ? error.code : undefined).toBe('TOOL')
		expect(error instanceof Error ? error.message : '').toContain('handles')
		expect(isToolboxError(error) ? error.context : undefined).toEqual({
			reason: 'unknown',
			key: 'handles',
		})
	})
})
