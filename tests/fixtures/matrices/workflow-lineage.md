# Workflow Lineage

How do authoring input `form`, canonical contract `soundness`, ancestor `cycle` presence, and chain `depth` govern `createWorkflowTool` execution?

## Reading

- Every row matches a `createWorkflowTool` call over `(form, soundness, cycle, depth)`.
- A blank condition cell imposes no restriction on that axis; `|` matches any listed scalar value.
- Only `empty` accepts a prebound `definition` directly without `requireToolCall`, so only `empty` can reach `!strict.is(target)` (`invalid`); `steps` and `phases` synthesize `valid` definitions after `requireToolCall` accepts them.
- `holds` rows match `resolveWorkflowTarget` and `createWorkflowTool` in `src/core/factories.ts`.

## Axes

| column    | part      | from                                                                                        |
| --------- | --------- | ------------------------------------------------------------------------------------------- |
| form      | condition | Authoring input form (`empty`, `steps`, `phases`, `malformed`)                              |
| soundness | condition | Whether resolved target satisfies `strict` contract (`valid`, `invalid`)                    |
| cycle     | condition | Whether target workflow id appears in caller lineage (`clear`, `ancestor`)                  |
| depth     | condition | Whether extended workflow chain stays within `MAX_WORKFLOW_CHAIN` (`within`, `exceeds`)     |
| admitted  | outcome   | Whether runner executes (`yes`, `no`)                                                       |
| outcome   | outcome   | Gate result (`executes`, `refusesArgs`, `refusesSoundness`, `refusesCycle`, `refusesDepth`) |
| error     | outcome   | Thrown error code (`ok`, `ARGUMENTS`, `TOOL`, `DEPTH`)                                      |

## Rules

| id                 | form                     | soundness | cycle    | depth   | admitted | outcome          | error     | why                                                                                             | state | today |
| ------------------ | ------------------------ | --------- | -------- | ------- | -------- | ---------------- | --------- | ----------------------------------------------------------------------------------------------- | ----- | ----- |
| workflow-lineage-1 | malformed                |           |          |         | no       | refusesArgs      | ARGUMENTS | A `malformed` call rejects at `cloneJSONRecord` or `requireToolCall` before soundness checks.   | holds |       |
| workflow-lineage-2 | empty                    | invalid   |          |         | no       | refusesSoundness | TOOL      | An `empty` call over an `invalid` prebound definition rejects at the strict contract (`TOOL`).  | holds |       |
| workflow-lineage-3 | empty \| steps \| phases | valid     | ancestor |         | no       | refusesCycle     | DEPTH     | A `valid` target whose id is an `ancestor` in lineage rejects with `DEPTH` before depth checks. | holds |       |
| workflow-lineage-4 | empty \| steps \| phases | valid     | clear    | exceeds | no       | refusesDepth     | DEPTH     | A `valid`, cycle-`clear` target whose extended depth `exceeds` the limit rejects with `DEPTH`.  | holds |       |
| workflow-lineage-5 | empty \| steps \| phases | valid     | clear    | within  | yes      | executes         | ok        | A `valid`, cycle-`clear` target `within` depth executes on the runner and summarizes results.   | holds |       |
