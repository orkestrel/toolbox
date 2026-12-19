// Model: createAgentFunction guards running agents, pre-aborted signals, user tools, and sync-throw rollback
// Traces: src/core/factories.ts:296-347
interface AgentFunctionBindingState {
	agentStatus: 'idle' | 'running' | 'done' | 'failed'
	tool: 'none' | 'bound' | 'user'
	savedTool: 'none' | 'bound' | 'user'
	hasRunner: boolean
	signalAborted: boolean
}

const state: AgentFunctionBindingState = {
	agentStatus: 'idle',
	tool: 'none',
	savedTool: 'none',
	hasRunner: false,
	signalAborted: false,
}

export function seedUserTool(): void {
	if (state.agentStatus !== 'idle' || state.tool !== 'none') return
	state.tool = 'user'
	state.savedTool = 'user'
}

export function seedBoundTool(): void {
	if (state.agentStatus !== 'idle' || state.tool !== 'none') return
	state.tool = 'bound'
	state.savedTool = 'bound'
}

export function abortSignal(): void {
	if (state.agentStatus !== 'idle' || state.signalAborted) return
	state.signalAborted = true
}

export function enterWithRunner(): void {
	if (state.agentStatus !== 'idle') return
	state.savedTool = state.tool
	state.hasRunner = true
	if (state.signalAborted) {
		state.agentStatus = 'running'
		return
	}
	state.tool = 'bound'
	state.agentStatus = 'running'
}

export function enterWithoutRunner(): void {
	if (state.agentStatus === 'running') return
	if (state.agentStatus === 'done' || state.agentStatus === 'failed') return
	state.savedTool = state.tool
	if (state.signalAborted) {
		state.agentStatus = 'running'
		return
	}
	if (state.tool === 'user') {
		state.agentStatus = 'running'
		return
	}
	state.tool = 'none'
	state.agentStatus = 'running'
}

export function failSync(): void {
	if (state.agentStatus !== 'running') return
	state.agentStatus = 'failed'
	state.tool = state.savedTool
}

export function completeRun(): void {
	if (state.agentStatus !== 'running') return
	state.agentStatus = 'done'
}

export function activeRunKeepsBoundTool(): boolean {
	return (
		state.agentStatus !== 'running' ||
		!state.hasRunner ||
		state.signalAborted ||
		state.tool === 'bound'
	)
}

export function preAbortedNeverMutatesTool(): boolean {
	return !state.signalAborted || state.tool === state.savedTool
}

export function noRunnerPreservesUserTool(): boolean {
	return (
		state.agentStatus !== 'running' ||
		state.hasRunner ||
		state.savedTool !== 'user' ||
		state.tool === 'user'
	)
}

export function syncThrowRestoresTool(): boolean {
	return state.agentStatus !== 'failed' || state.tool === state.savedTool
}
