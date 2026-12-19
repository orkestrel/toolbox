// Model: TerminalConnection replay, keepalive tick, and teardown guards across abort and stream close
// Traces: src/server/terminals/TerminalConnection.ts:132-154
// Traces: src/server/terminals/TerminalConnection.ts:188-203
// Traces: src/server/terminals/TerminalConnection.ts:213-221
interface TerminalConnectionTeardownState {
	phase: 'ready' | 'replaying' | 'open' | 'closed'
	signalAborted: boolean
	streamClosed: boolean
	listeners: boolean
	timerArmed: boolean
	tickPhase: 'idle' | 'afterToken' | 'commented'
	comments: number
	commentsAtClose: number
	timerArms: number
	timerArmsAtClose: number
}

const state: TerminalConnectionTeardownState = {
	phase: 'ready',
	signalAborted: false,
	streamClosed: false,
	listeners: false,
	timerArmed: false,
	tickPhase: 'idle',
	comments: 0,
	commentsAtClose: 0,
	timerArms: 0,
	timerArmsAtClose: 0,
}

export function beginOpen(): void {
	if (state.phase !== 'ready') return
	state.phase = 'replaying'
}

export function finishOpen(): void {
	if (state.phase !== 'replaying') return
	if (state.signalAborted || state.streamClosed) {
		state.listeners = false
		state.timerArmed = false
		state.streamClosed = true
		state.phase = 'closed'
		return
	}
	state.listeners = true
	state.timerArmed = true
	state.timerArms += 1
	state.phase = 'open'
}

export function abortSignal(): void {
	if (state.phase === 'closed' || state.signalAborted) return
	if (!state.streamClosed) {
		state.commentsAtClose = state.comments
		state.timerArmsAtClose = state.timerArms
	}
	state.signalAborted = true
}

export function endStream(): void {
	if (state.phase === 'closed' || state.streamClosed) return
	if (!state.signalAborted) {
		state.commentsAtClose = state.comments
		state.timerArmsAtClose = state.timerArms
	}
	state.streamClosed = true
}

export function startTick(): void {
	if (
		state.phase !== 'open' ||
		state.tickPhase !== 'idle' ||
		!state.timerArmed ||
		state.comments >= 1
	)
		return
	state.timerArmed = false
	if (state.streamClosed || state.signalAborted) {
		state.listeners = false
		state.streamClosed = true
		state.phase = 'closed'
		return
	}
	state.tickPhase = 'afterToken'
}

export function writeComment(): void {
	if (state.phase !== 'open' || state.tickPhase !== 'afterToken') return
	if (state.streamClosed || state.signalAborted) {
		state.listeners = false
		state.timerArmed = false
		state.streamClosed = true
		state.phase = 'closed'
		return
	}
	state.comments += 1
	state.tickPhase = 'commented'
}

export function rearmTimer(): void {
	if (state.phase !== 'open' || state.tickPhase !== 'commented') return
	if (state.streamClosed || state.signalAborted) {
		state.listeners = false
		state.timerArmed = false
		state.streamClosed = true
		state.phase = 'closed'
		return
	}
	state.timerArmed = true
	state.timerArms += 1
	state.tickPhase = 'idle'
}

export function destroy(): void {
	if (state.phase !== 'open' || (!state.signalAborted && !state.streamClosed)) return
	state.listeners = false
	state.timerArmed = false
	state.streamClosed = true
	state.tickPhase = 'idle'
	state.phase = 'closed'
}

export function noCommentWhenDead(): boolean {
	return (!state.signalAborted && !state.streamClosed) || state.comments === state.commentsAtClose
}

export function noOpenTimerWhenDead(): boolean {
	return (!state.signalAborted && !state.streamClosed) || state.timerArms === state.timerArmsAtClose
}

export function closedReleasesAllResources(): boolean {
	return state.phase !== 'closed' || (!state.listeners && !state.timerArmed && state.streamClosed)
}
