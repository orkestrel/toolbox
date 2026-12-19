import type { DatabaseInterface, DriverInterface, KeyFunction } from '@orkestrel/database'
import type {
	DatabaseResolverInterface,
	DatabaseResolverOptions,
	DefinitionStoreInterface,
} from '../types.js'
import {
	defaultOption,
	isFunction,
	isObject,
	isRecord,
	optionalOption,
	preview,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { createDatabase } from '@orkestrel/database'
import { ToolboxError } from '../errors.js'
import { buildOptionRefusal, renderCandidates } from '../helpers.js'
import { expandTables } from '../compilers.js'

/**
 * Resolves a database definition into a cached live handle for a database tool, over the tool's
 * live handles, its stored definitions, its driver registry, and an optional key generator.
 *
 * @remarks
 * `createDatabaseTool` builds one over its `databases`, `drivers`, `generator`, and `store`
 * options; construct it directly to resolve stored definitions without a tool. The constructor
 * refuses a missing `drivers` registry and a `generator` that is not a function.
 *
 * @example
 * ```ts
 * import { DatabaseResolver } from '@orkestrel/toolbox'
 * import { createInMemoryDriver } from '@orkestrel/database'
 *
 * const resolver = new DatabaseResolver({ drivers: { memory: createInMemoryDriver } })
 * console.log(resolver.has('shop')) // false
 * ```
 */
export class DatabaseResolver implements DatabaseResolverInterface {
	readonly #handles: Map<string, DatabaseInterface>
	readonly #inflight = new Map<string, Promise<DatabaseInterface>>()
	readonly #resolving = new Map<string, number>()
	readonly #generations = new Map<string, number>()
	readonly #drivers: Readonly<Record<string, () => DriverInterface>>
	readonly #generator: KeyFunction | undefined
	readonly #store: DefinitionStoreInterface | undefined

	/**
	 * Creates a database resolver over the tool's live state and optional definition store.
	 *
	 * @param options - Driver registry, plus optional live handles, key generator, and definition store
	 * @throws {ToolboxError} Thrown with code `TOOL` for a missing `drivers` registry, a `generator`
	 *   that is not a function, or any other malformed option
	 */
	constructor(options: DatabaseResolverOptions) {
		const resolved = resolveOptions(
			options,
			{
				databases: defaultOption(
					(value): value is Readonly<Record<string, DatabaseInterface>> =>
						isRecord(value) &&
						Object.values(value).every(
							(member) => isObject(member) && isFunction(Reflect.get(member, 'table')),
						),
					{},
					{ limit: 'a record of live databases keyed by id' },
				),
				drivers: requiredOption(
					(value): value is Readonly<Record<string, () => DriverInterface>> =>
						isRecord(value) && Object.values(value).every(isFunction),
					{ limit: 'a record of driver factories keyed by driver name' },
				),
				generator: optionalOption((value): value is KeyFunction => isFunction(value), {
					limit: 'a key generator function',
				}),
				store: optionalOption(
					(value): value is DefinitionStoreInterface =>
						isObject(value) && isFunction(Reflect.get(value, 'get')),
					{ limit: 'a definition store' },
				),
			},
			{
				door: 'DatabaseResolver',
				refuse: (fault) => buildOptionRefusal('database resolver', fault),
			},
		)
		this.#handles = new Map(Object.entries(resolved.databases))
		this.#drivers = resolved.drivers
		this.#generator = resolved.generator
		this.#store = resolved.store
	}

	/**
	 * Determines whether a live database is cached by id.
	 *
	 * @param id - Database id
	 * @returns True if a live handle is cached; false otherwise
	 */
	has(id: string): boolean {
		return this.#handles.has(id)
	}

	/**
	 * Reads a cached database without consulting the definition store.
	 *
	 * @param id - Database id
	 * @returns The cached live database, or `undefined`
	 */
	get(id: string): DatabaseInterface | undefined {
		return this.#handles.get(id)
	}

	/**
	 * Caches a live database by id.
	 *
	 * @param id - Database id
	 * @param database - Live database handle
	 * @returns Nothing
	 */
	set(id: string, database: DatabaseInterface): void {
		this.#invalidate(id)
		this.#handles.set(id, database)
	}

	/**
	 * Removes a cached live database by id.
	 *
	 * @param id - Database id
	 * @returns Nothing
	 */
	delete(id: string): void {
		this.#invalidate(id)
		this.#handles.delete(id)
	}

	/**
	 * Resolves a live database by id — the cached handle when one exists, otherwise a database
	 * constructed from its stored definition.
	 *
	 * @param id - Database definition id
	 * @returns The cached or newly constructed live database
	 */
	async resolve(id: string): Promise<DatabaseInterface> {
		const cached = this.#handles.get(id)
		if (cached !== undefined) return cached
		const pending = this.#inflight.get(id)
		if (pending !== undefined) return pending
		if (this.#store === undefined) {
			throw new ToolboxError(
				'TOOL',
				`unknown database ${preview(id)}; define it first with { "operation": "create", "id", "tables" }`,
				{ id },
			)
		}
		const generation = this.#generations.get(id) ?? 0
		this.#resolving.set(id, (this.#resolving.get(id) ?? 0) + 1)
		const slot: { settled: boolean; promise: Promise<DatabaseInterface> | undefined } = {
			settled: false,
			promise: undefined,
		}
		const promise = this.#hydrate(id, generation, slot)
		slot.promise = promise
		if (!slot.settled && (this.#generations.get(id) ?? 0) === generation) {
			this.#inflight.set(id, promise)
		}
		return promise
	}

	#invalidate(id: string): void {
		this.#inflight.delete(id)
		if (this.#resolving.has(id)) {
			this.#generations.set(id, (this.#generations.get(id) ?? 0) + 1)
		}
	}

	async #hydrate(
		id: string,
		generation: number,
		slot: { settled: boolean; promise: Promise<DatabaseInterface> | undefined },
	): Promise<DatabaseInterface> {
		try {
			const definition = await this.#store?.get(id)
			if ((this.#generations.get(id) ?? 0) !== generation) {
				const replaced = this.#handles.get(id)
				if (replaced !== undefined) return replaced
				throw new ToolboxError(
					'TOOL',
					`unknown database ${preview(id)}; define it first with { "operation": "create", "id", "tables" }`,
					{ id },
				)
			}
			if (definition === undefined) {
				throw new ToolboxError(
					'TOOL',
					`unknown database ${preview(id)}; define it first with { "operation": "create", "id", "tables" }`,
					{ id },
				)
			}
			const factory = this.#drivers[definition.driver]
			if (factory === undefined) {
				throw new ToolboxError(
					'TOOL',
					`database ${preview(id)} names unknown driver ${preview(definition.driver)}; register it in the tool's drivers, one of ${renderCandidates(Object.keys(this.#drivers))}`,
					{ id, driver: definition.driver },
				)
			}
			const handle = createDatabase({
				driver: factory(),
				tables: expandTables(definition.tables),
				name: id,
				...(definition.primary === undefined ? {} : { primary: definition.primary }),
				...(definition.indexes === undefined ? {} : { indexes: definition.indexes }),
				...(definition.version === undefined ? {} : { version: definition.version }),
				...(this.#generator === undefined ? {} : { generator: this.#generator }),
			})
			this.#handles.set(id, handle)
			return handle
		} finally {
			slot.settled = true
			if (slot.promise !== undefined && this.#inflight.get(id) === slot.promise) {
				this.#inflight.delete(id)
			}
			const remaining = (this.#resolving.get(id) ?? 1) - 1
			if (remaining <= 0) {
				this.#resolving.delete(id)
				this.#generations.delete(id)
			} else {
				this.#resolving.set(id, remaining)
			}
		}
	}
}
