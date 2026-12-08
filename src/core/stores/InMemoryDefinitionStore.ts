import type { DatabaseDefinition } from '@orkestrel/database'
import type { DefinitionStoreInterface } from '../types.js'

/**
 * Represents the in-memory {@link DefinitionStoreInterface} — a process-lifetime `Map` of
 * {@link DatabaseDefinition}s keyed by database id, the default store
 * {@link import('../factories.js').createInMemoryDefinitionStore} builds. It implements the same
 * {@link DefinitionStoreInterface} contract as
 * {@link import('./DatabaseDefinitionStore.js').DatabaseDefinitionStore}: this store copies on
 * write and on read; the table-backed store narrows an untrusted stored blob and refuses a malformed
 * one.
 *
 * @remarks
 * A plain `Map<string, DatabaseDefinition>` (the definition is already pure,
 * self-contained config-only JSON, so no encoding is needed for the memory tier). Values are
 * structured-cloned on both write and read, keeping caller mutation outside the store. There is no
 * idle-TTL and no eviction: a persisted definition lives until an explicit `delete`. A durable
 * backend (JSON / SQLite / IndexedDB) swaps in through the same interface without touching a
 * consumer — its driver-pluggable twin is
 * {@link import('./DatabaseDefinitionStore.js').DatabaseDefinitionStore} (the definition as one
 * opaque JSON column).
 *
 * - **`get` resolves the persisted definition for an id**, or `undefined` if none is stored.
 * - **`set` inserts / replaces under the definition's own `id`** (no separate id param).
 * - **`delete` drops a definition by id**; an absent id is a no-op (no throw).
 *
 * The public surface is exactly `get` / `set` / `delete` — no extra members (the method
 * bijection with {@link DefinitionStoreInterface}).
 *
 * @example
 * ```ts
 * import { createInMemoryDefinitionStore } from '@src/core'
 *
 * const store = createInMemoryDefinitionStore()
 * await store.set({ id: 'shop', driver: 'memory', tables: {} })
 * const definition = await store.get('shop')
 * await store.delete('shop')
 * ```
 */
export class InMemoryDefinitionStore implements DefinitionStoreInterface {
	readonly #definitions = new Map<string, DatabaseDefinition>()

	/**
	 * Resolves the persisted definition for `id`, copied out of the backing `Map`.
	 *
	 * @param id - The database id to read
	 * @returns The stored {@link DatabaseDefinition}, or `undefined` when none is stored
	 */
	get(id: string): Promise<DatabaseDefinition | undefined> {
		const definition = this.#definitions.get(id)
		return Promise.resolve(definition === undefined ? undefined : structuredClone(definition))
	}

	/**
	 * Inserts or replaces a definition under its own `id`, copied into the backing `Map`.
	 *
	 * @param definition - The config to persist; its own `id` is the key (no separate id param)
	 * @returns A promise settling after the definition is stored
	 */
	set(definition: DatabaseDefinition): Promise<void> {
		this.#definitions.set(definition.id, structuredClone(definition))
		return Promise.resolve()
	}

	/**
	 * Drops the definition stored under `id`.
	 *
	 * @param id - The database id to drop; an absent id is a no-op, never a throw
	 * @returns A promise settling after no definition is stored under `id`
	 */
	delete(id: string): Promise<void> {
		this.#definitions.delete(id)
		return Promise.resolve()
	}
}
