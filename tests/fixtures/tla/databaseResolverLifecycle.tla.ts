// Model: DatabaseResolver generation invalidation and createDatabaseTool destroy eviction and straggler close
// Traces: src/core/databases/DatabaseResolver.ts:121-232
// Traces: src/core/factories.ts:1467-1492
interface DatabaseResolverLifecycleState {
	storePresent: boolean
	cached: 'none' | 'h1' | 'h2'
	openHandles: number
	resolveState: 'idle' | 'reading' | 'done' | 'rejected'
	resolveGen: number
	generation: number
	destroyState: 'idle' | 'deleting' | 'done'
	destroyHeld: boolean
}

const state: DatabaseResolverLifecycleState = {
	storePresent: true,
	cached: 'none',
	openHandles: 0,
	resolveState: 'idle',
	resolveGen: 0,
	generation: 0,
	destroyState: 'idle',
	destroyHeld: false,
}

export function createHandle(): void {
	if (!state.storePresent || state.cached !== 'none' || state.destroyState !== 'idle') return
	state.generation += 1
	state.cached = 'h1'
	state.openHandles = 1
}

export function startResolve(): void {
	if (
		!state.storePresent ||
		state.cached !== 'none' ||
		state.resolveState !== 'idle' ||
		state.destroyState === 'done'
	)
		return
	state.resolveState = 'reading'
	state.resolveGen = state.generation
}

export function finishResolve(): void {
	if (state.resolveState !== 'reading') return
	if (state.resolveGen !== state.generation) {
		state.resolveState = state.cached !== 'none' ? 'done' : 'rejected'
		return
	}
	state.cached = 'h2'
	state.openHandles += 1
	state.resolveState = 'done'
}

export function startDestroy(): void {
	if (state.destroyState !== 'idle') return
	state.destroyHeld = state.cached !== 'none'
	state.cached = 'none'
	state.generation += 1
	state.destroyState = 'deleting'
}

export function finishDestroy(): void {
	if (state.destroyState !== 'deleting') return
	state.storePresent = false
	if (state.destroyHeld) {
		state.openHandles -= 1
		state.destroyHeld = false
	}
	if (state.cached === 'h2') {
		state.openHandles -= 1
		state.cached = 'none'
	}
	state.generation += 1
	state.destroyState = 'done'
}

export function evictedBeforeAwait(): boolean {
	return state.destroyState !== 'deleting' || state.cached !== 'h1'
}

export function destroyedDatabaseNeverResurrects(): boolean {
	return state.destroyState !== 'done' || state.cached === 'none'
}

export function noHandleLeakAfterDestroy(): boolean {
	return state.destroyState !== 'done' || state.openHandles === 0
}
