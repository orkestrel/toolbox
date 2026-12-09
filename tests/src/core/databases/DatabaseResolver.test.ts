import type { DatabaseInterface } from '@orkestrel/database'
import { createInMemoryDriver } from '@orkestrel/database'
import { createInMemoryDefinitionStore, DatabaseResolver, isToolboxError } from '@src/core'
import {
	buildDatabaseStoreWithTable,
	captureToolboxFailure,
	createTestDatabase,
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
