# Workspace Dispatch

How do `context.caller`, the active workspace, the caller `files` allow-list, and the operation family determine workspace tool admission and side effects?

## Reading

- Every row matches when `caller`, `active`, `path`, and `operation` match one `createWorkspaceTool` execution input.
- A blank condition cell imposes no restriction on that axis; `|` matches any listed scalar value.
- `holds` rows match implemented `createWorkspaceTool` behavior in `src/core/factories.ts`.

## Axes

| column    | part      | from                                                                                                   |
| --------- | --------- | ------------------------------------------------------------------------------------------------------ |
| caller    | condition | Caller shape (`direct`, `validWorkspace`, `noWorkspace`, `foreignCaller`, `malformedCaller`)           |
| active    | condition | Active workspace presence when `caller` is `direct` (`present`, `absent`)                              |
| path      | condition | Path membership against `caller.files` (`listed`, `unlisted`, `pathless`)                              |
| operation | condition | Workspace operation family (`pathlessRead`, `pathlessMutate`, `pathRead`, `createWrite`, `pathMutate`) |
| admitted  | outcome   | Whether dispatch executes (`yes`, `no`)                                                                |
| behavior  | outcome   | Workspace behavior (`reads`, `empty`, `createsDefault`, `mutates`, `refuses`)                          |
| error     | outcome   | Thrown `ToolboxError` code (`ok`, `TOOL`)                                                              |

## Rules

| id                    | caller                        | active  | path     | operation                             | admitted | behavior       | error | why                                                                                                  | state | today |
| --------------------- | ----------------------------- | ------- | -------- | ------------------------------------- | -------- | -------------- | ----- | ---------------------------------------------------------------------------------------------------- | ----- | ----- |
| workspace-dispatch-1  | malformedCaller               |         |          |                                       | no       | refuses        | TOOL  | A `malformedCaller` claiming a `workspace` key refuses before any operation executes.                | holds |       |
| workspace-dispatch-2  | foreignCaller                 |         |          |                                       | no       | refuses        | TOOL  | A `foreignCaller` whose workspace is absent from the tool manager refuses immediately.               | holds |       |
| workspace-dispatch-3  | validWorkspace \| noWorkspace |         | unlisted | pathRead \| createWrite \| pathMutate | no       | refuses        | TOOL  | An `AgentCaller` with an `unlisted` path refuses `pathRead`, `createWrite`, and `pathMutate` calls.  | holds |       |
| workspace-dispatch-4  | direct                        | present | pathless | pathlessRead                          | yes      | reads          | ok    | With `direct` caller and an active workspace, `pathlessRead` inspects the active workspace.          | holds |       |
| workspace-dispatch-5  | direct                        | absent  | pathless | pathlessRead                          | yes      | empty          | ok    | With `direct` caller and `absent` active workspace, `pathlessRead` returns empty results.            | holds |       |
| workspace-dispatch-6  | validWorkspace                |         | pathless | pathlessRead                          | yes      | reads          | ok    | With `validWorkspace`, `pathlessRead` inspects the caller workspace with any `files` filter.         | holds |       |
| workspace-dispatch-7  | noWorkspace                   |         | pathless | pathlessRead                          | yes      | empty          | ok    | With `noWorkspace`, `pathlessRead` returns empty results and creates no workspace.                   | holds |       |
| workspace-dispatch-8  | direct                        | present | listed   | pathRead                              | yes      | reads          | ok    | With `direct` caller, an active workspace, and a `listed` path, `pathRead` reads that workspace.     | holds |       |
| workspace-dispatch-9  | direct                        | absent  | listed   | pathRead                              | yes      | empty          | ok    | With `direct` caller, `absent` active workspace, and a `listed` path, `pathRead` returns empty.      | holds |       |
| workspace-dispatch-10 | validWorkspace                |         | listed   | pathRead                              | yes      | reads          | ok    | With `validWorkspace` and a `listed` path, `pathRead` reads from the caller workspace.               | holds |       |
| workspace-dispatch-11 | noWorkspace                   |         | listed   | pathRead                              | yes      | empty          | ok    | With `noWorkspace` and a `listed` path, `pathRead` returns empty without creating a workspace.       | holds |       |
| workspace-dispatch-12 | direct                        | present | pathless | pathlessMutate                        | yes      | mutates        | ok    | With `direct` caller and an active workspace, `pathlessMutate` (`replace`) mutates it.               | holds |       |
| workspace-dispatch-13 | direct                        | absent  | pathless | pathlessMutate                        | no       | refuses        | TOOL  | With `direct` caller and `absent` active workspace, `pathlessMutate` refuses without creating one.   | holds |       |
| workspace-dispatch-14 | validWorkspace                |         | pathless | pathlessMutate                        | yes      | mutates        | ok    | With `validWorkspace`, `pathlessMutate` (`replace`) mutates only listed paths if configured.         | holds |       |
| workspace-dispatch-15 | noWorkspace                   |         | pathless | pathlessMutate                        | no       | refuses        | TOOL  | With `noWorkspace`, `pathlessMutate` refuses without creating any workspace.                         | holds |       |
| workspace-dispatch-16 | direct                        | present | listed   | createWrite \| pathMutate             | yes      | mutates        | ok    | With `direct` caller and an active workspace, `createWrite` and `pathMutate` mutate a `listed` path. | holds |       |
| workspace-dispatch-17 | direct                        | absent  | listed   | createWrite                           | yes      | createsDefault | ok    | With `direct` caller and `absent` active workspace, `createWrite` creates a default workspace.       | holds |       |
| workspace-dispatch-18 | direct                        | absent  | listed   | pathMutate                            | no       | refuses        | TOOL  | With `direct` caller and `absent` active workspace, `pathMutate` refuses instead of creating one.    | holds |       |
| workspace-dispatch-19 | validWorkspace                |         | listed   | createWrite \| pathMutate             | yes      | mutates        | ok    | With `validWorkspace` and a `listed` path, `createWrite` and `pathMutate` mutate that workspace.     | holds |       |
| workspace-dispatch-20 | noWorkspace                   |         | listed   | createWrite \| pathMutate             | no       | refuses        | TOOL  | With `noWorkspace` and a `listed` path, `createWrite` and `pathMutate` refuse and create none.       | holds |       |
