// The consumer-side guides-parity entry runs `@orkestrel/guide` against this
// repository's own `guides/README.md` manifest. The constants that follow are this
// package's own, as is the executed section that closes the file.

import { GuideCommand } from '@orkestrel/guide/server'
import { readInventory } from '@orkestrel/test/server'
import { createVitest } from 'vitest/node'

/** Every fence language this package's guides are allowed to use. */
const FENCE_LANGUAGES = Object.freeze(['ts'])
/** The fence language whose blocks count as worked examples. */
const EXAMPLE_LANGUAGE = 'ts'
/** The one guide this package sources, whose tagline the README pitch equals. */
const GUIDE_SPEC = 'guides/toolbox.md'
/** The package identity that binds its manifest, module map, and README pitch. */
const PACKAGE_NAME = '@orkestrel/toolbox'
/** Each import specifier this package's own guides may resolve against. */
const MODULES = Object.freeze({
	[PACKAGE_NAME]: 'src/core',
	'@orkestrel/toolbox/server': 'src/server',
	'@src/core': 'src/core',
	'@src/server': 'src/server',
})
/**
 * Declarations deliberately kept out of the barrel, as `computeSymbolKey` strings.
 *
 * A class that one-class-per-file evicted from its single consumer cannot become a
 * local, so it stays exported without being public. Naming it here is what makes that
 * intentional rather than forgotten, and the assertion that follows it fails when a name
 * here stops being stranded, so the list cannot rot.
 */
const INTERNAL: readonly string[] = Object.freeze([
	'class TerminalBridge',
	'class TerminalConnection',
])

await new GuideCommand({
	root: new URL('../', import.meta.url),
	patterns: ['src/**/*.ts', 'tests/**/*.ts', 'guides/*.md', '*.md', 'package.json'],
	modules: MODULES,
	languages: FENCE_LANGUAGES,
	language: EXAMPLE_LANGUAGE,
	reader: readInventory,
	runner: createVitest,
}).execute(async ({ files, report, rows }) => {
	const {
		createContract,
		isRecord,
		literalShape,
		numberShape,
		objectShape,
		parseJSON,
		stringShape,
		unionShape,
	} = await import('@orkestrel/contract')
	const { computeSymbolKey, findMissingSymbols } = await import('@orkestrel/guide')
	const { createToolManager } = await import('@orkestrel/tool')
	const { requireValue } = await import('@orkestrel/test')
	const { createWorkspaceManager } = await import('@orkestrel/workspace')
	const {
		buildArgumentRefusal,
		clampQuery,
		completeTaskDraft,
		createEndpointTool,
		createWorkflowDraftContract,
		deriveWorkflowDepth,
		describeDefinitionMismatch,
		describeDefinitionRefusal,
		expandInclude,
		extendLineage,
		isAgentFunction,
		isIndexMap,
		isPrimaryMap,
		isTableSpec,
		isToolboxError,
		isWorkflowLineage,
		createWorkspaceTool,
		limitRefusal,
		normalizeLineage,
		readToolCaller,
		renderCandidates,
		requireListedPath,
		requireToolCall,
		requireToolWorkspace,
		resolveBound,
		resolveToolWorkspace,
		tagAgent,
		tagWorkflow,
	} = await import('@src/core')
	const { describe, expect, it } = await import('vitest')
	const manifest = parseJSON(requireValue(files['package.json'], 'Missing inventory: package.json'))
	if (!isRecord(manifest)) throw new Error('Invalid package manifest: package.json')

	it('lists at least one guide in the manifest', () => {
		expect(report.input).toEqual([])
		expect(rows.length).toBeGreaterThan(0)
		expect(rows.map((row) => row.entry.spec)).toContain(GUIDE_SPEC)
	})

	// The example half of the equality case is silent over an empty population: with no
	// title on either side, the comparison has no pair. This pins the population this
	// repository's own guide contributes.
	it('pairs at least one example title across the guide and the source', () => {
		expect(report.examples.titles.filter((finding) => finding.spec === GUIDE_SPEC)).toEqual([])
	})

	it('opens the README with the guide tagline', () => {
		expect(manifest.name).toBe(PACKAGE_NAME)
		expect(report.pitch).toEqual([])
	})

	describe.for(rows.map((row) => ({ ...row, concept: row.entry.concept })))(
		'$concept',
		({ entry, guide, source }) => {
			it('uses only listed fence languages', () => {
				expect(report.fences.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('extracts a non-empty documented surface', () => {
				expect(guide.surface().length).toBeGreaterThan(0)
			})

			it('carries a summary for every documented and declared symbol', () => {
				expect(guide.surface().filter((symbol) => symbol.summary === undefined)).toEqual([])
				expect(source.surface().filter((symbol) => symbol.summary === undefined)).toEqual([])
			})

			it('re-exports every direct declaration that is not named internal', () => {
				const stranded = findMissingSymbols(source.exports(), source.surface())
				expect(stranded.filter((key) => !INTERNAL.includes(key))).toEqual([])
			})

			it('names no symbol internal that the barrel already exports', () => {
				const stranded = findMissingSymbols(source.exports(), source.surface())
				expect(INTERNAL.filter((key) => !stranded.includes(key))).toEqual([])
			})

			it('re-exports only direct declarations', () => {
				expect(findMissingSymbols(source.surface(), source.exports())).toEqual([])
			})

			it('documents every barrel export', () => {
				expect(findMissingSymbols(source.surface(), guide.surface())).toEqual([])
			})

			it('documents only barrel exports', () => {
				expect(findMissingSymbols(guide.surface(), source.surface())).toEqual([])
			})

			it('exposes no hidden module-scope declarations', () => {
				expect(source.hidden().map(computeSymbolKey)).toEqual([])
			})

			it('documents a populated method group', () => {
				expect(report.sections.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('keeps behavioral interfaces and implementing classes in parity', () => {
				expect(report.methods.filter((finding) => finding.spec === entry.spec)).toEqual([])
				expect(report.declarations.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('keeps every compared summary and example equal to its source', () => {
				expect(report.drift.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('documents an example for every Surface function', () => {
				expect(report.examples.fences.filter((finding) => finding.spec === entry.spec)).toEqual([])
				expect(report.examples.functions.filter((finding) => finding.spec === entry.spec)).toEqual(
					[],
				)
			})

			it('documents an example for every method', () => {
				expect(report.examples.methods.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('imports only real exports in every ```ts fence', () => {
				expect(report.imports.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('resolves every relative link', () => {
				expect(report.links.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('links only to test files that exist', () => {
				expect(report.tests.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})
		},
	)

	// The EXECUTED half. Every preceding check reads a name from guide or source text.
	// These cases run the flagship fences and assert the values their comments claim.
	describe('flagship fences', () => {
		it('returns the tags, depth, and guard verdicts claimed by the ancestry-tag fence', () => {
			expect(tagWorkflow('release')).toBe('workflow:release')
			expect(tagAgent('reviewer')).toBe('agent:reviewer')
			const lineage = normalizeLineage(['workflow:release'])
			expect(isWorkflowLineage(extendLineage(lineage, tagAgent('reviewer')))).toBe(true)
			expect(deriveWorkflowDepth(lineage)).toBe(0)
			expect(isAgentFunction(() => 'opaque')).toBe(false)
		})

		it('fills the ids and names claimed by the draft-completion fence', () => {
			expect(
				createWorkflowDraftContract().parse({ phases: [{ tasks: [{ behavior: 'compile' }] }] }),
			).toBeDefined()
			expect(completeTaskDraft({ behavior: 'compile' }, 'phase-0', 0)).toEqual({
				id: 'phase-0-task-0',
				name: 'phase-0-task-0',
				behavior: 'compile',
			})
		})

		it('expands the flat dot-paths into the tree claimed by the relation-include fence', () => {
			expect(expandInclude(['contacts', 'contacts.account'], 3)).toEqual({
				contacts: { account: true },
			})
		})

		it('probes one row past the effective limit claimed by the clampQuery fence', () => {
			const { query, limit } = clampQuery(undefined, 100)
			expect(limit).toBe(100)
			expect(query.limit).toBe(101)
		})

		it('returns what the comments claim in the refusal fence', () => {
			expect(isTableSpec({ items: { columns: { id: 'string' } } })).toBe(true)
			expect(isPrimaryMap({ items: 'id' })).toBe(true)
			expect(isIndexMap({ items: [['id']] })).toBe(true)
			const amount = createContract(objectShape({ amount: numberShape() }))
			expect(requireToolCall(amount, { amount: '3' })).toEqual({ amount: 3 })
			const { schema } = createContract(
				unionShape(
					objectShape({ operation: literalShape(['read']), path: stringShape() }),
					objectShape({ operation: literalShape(['list']) }),
				),
			)
			expect(buildArgumentRefusal(schema, { operation: 'read' }, []).message).toBe(
				'path: missing; expected string\nsend {"operation": "read", "path": string} | {"operation": "list"}',
			)
			expect(
				buildArgumentRefusal(schema, { operation: 'nope' }, []).context?.faults?.[0]?.reason,
			).toBe('variant')
			expect(resolveBound(undefined, 100, 'database limit')).toBe(100)
			expect(resolveBound(25, 100, 'database limit')).toBe(25)
			const manager = createWorkspaceManager()
			const workspace = manager.add()
			expect(resolveToolWorkspace(manager, undefined)).toBe(workspace)
			expect(requireToolWorkspace(workspace, undefined, 'remove')).toBe(workspace)
			expect(readToolCaller({ subject: 'reader' })).toBeUndefined()
			expect(() => readToolCaller({ workspace: 'returns' })).toThrow('no AgentCaller')
			expect(requireListedPath(['notes.md'], 'notes.md')).toBeUndefined()
			expect(() => requireListedPath(['notes.md'], 'secret.md')).toThrow(
				'path "secret.md" is outside the files this run reaches;',
			)
			expect(describeDefinitionRefusal('shop', [{ reason: 'extra', path: ['keys'] }])).toContain(
				'database "shop" holds a definition this version refuses (extra key "keys" at the root;',
			)
			expect(describeDefinitionMismatch('shop', 'other')).toContain(
				'database "shop" holds a definition that names id "other"; its id must be "shop";',
			)
			expect(renderCandidates(['read', 'list'])).toBe('"read", "list"')
			expect(limitRefusal('x'.repeat(5000)).length).toBe(2048)
		})

		it('reads, refuses, and keeps the active workspace as claimed by the run-workspace fence', async () => {
			const manager = createWorkspaceManager()
			const orders = manager.add({ id: 'orders' })
			const returns = manager.add({ id: 'returns' })
			returns.write('notes.md', 'Refund noted.')
			returns.write('secret.md', 'The vault code is 7731.')
			const tool = createWorkspaceTool({ manager })
			const signal = new AbortController().signal
			const caller = { workspace: returns, files: ['notes.md'] }
			expect(await tool.execute({ operation: 'read', path: 'notes.md' }, { signal, caller })).toBe(
				'Refund noted.',
			)
			expect(
				await tool.execute({ operation: 'search', query: 'code' }, { signal, caller }),
			).toEqual([])
			const hidden = await Promise.resolve()
				.then(() => tool.execute({ operation: 'read', path: 'secret.md' }, { signal, caller }))
				.then(
					() => undefined,
					(error: unknown) => error,
				)
			expect(isToolboxError(hidden) ? hidden.code : undefined).toBe('TOOL')
			expect(hidden instanceof Error ? hidden.message : '').toContain(
				'path "secret.md" is outside the files this run reaches;',
			)
			const none = { workspace: undefined, files: undefined }
			expect(
				await tool.execute({ operation: 'read', path: 'notes.md' }, { signal, caller: none }),
			).toBeNull()
			const copy = createWorkspaceManager().add({ id: 'returns' })
			const foreign = await Promise.resolve()
				.then(() =>
					tool.execute(
						{ operation: 'list' },
						{ signal, caller: { workspace: copy, files: undefined } },
					),
				)
				.then(
					() => undefined,
					(error: unknown) => error,
				)
			expect(isToolboxError(foreign) ? foreign.code : undefined).toBe('TOOL')
			expect(foreign instanceof Error ? foreign.message : '').toContain(
				"the run's workspace is not one this tool's manager holds;",
			)
			expect(manager.active).toBe(orders)
		})

		it('returns the row claimed by the endpoint-bridge fence comment', async () => {
			const tool = createEndpointTool({
				name: 'lookupUser',
				description: 'Look up a user by id.',
				samples: [
					{ id: '1', name: 'Ada' },
					{ id: '2', name: 'Bob' },
				],
				execute: async (args) => ({ id: args.id, name: 'Ada' }),
			})
			const tools = createToolManager()
			tools.add(tool)

			const result = await tools.execute({
				id: 'call-1',
				name: 'lookupUser',
				arguments: { id: '1', name: 'Ada' },
			})

			if (!result.success) throw new Error('expected the endpoint call to succeed')
			expect(result.value).toEqual({ id: '1', name: 'Ada' })
		})
	})
})
