# Database Dispatch

How do `readonly` mode, operation category, handle/store `location`, and `driver` availability govern `createDatabaseTool` and `DatabaseResolver` resolution?

## Reading

- Every row matches a `createDatabaseTool` call over `(readonly, operation, location, driver)`.
- A blank cell imposes no restriction on that axis; `|` matches any listed scalar value.
- `holds` rows match implemented `createDatabaseTool` and `DatabaseResolver` behavior.

## Axes

| column    | part      | from                                                                                        |
| --------- | --------- | ------------------------------------------------------------------------------------------- |
| readonly  | condition | Tool `readonly` option (`on`, `off`)                                                        |
| operation | condition | Operation category (`create`, `read`, `write`, `destroy`)                                   |
| location  | condition | Database id location (`cached`, `stored`, `missing`)                                        |
| driver    | condition | Driver factory status (`known`, `unknown`)                                                  |
| admitted  | outcome   | Whether execution succeeds (`yes`, `no`)                                                    |
| outcome   | outcome   | Tool result behavior (`created`, `executes`, `hydrates`, `destroyed`, `missing`, `refuses`) |
| error     | outcome   | Thrown `ToolboxError` code (`ok`, `TOOL`)                                                   |

## Rules

| id                   | readonly | operation                  | location         | driver  | admitted | outcome   | error | why                                                                                          | state | today |
| -------------------- | -------- | -------------------------- | ---------------- | ------- | -------- | --------- | ----- | -------------------------------------------------------------------------------------------- | ----- | ----- |
| database-dispatch-1  | on       | create \| write \| destroy |                  |         | no       | refuses   | TOOL  | When `readonly` is `on`, mutating operations (`create`, `write`, `destroy`) refuse.          | holds |       |
| database-dispatch-2  | off      | create                     | cached \| stored |         | no       | refuses   | TOOL  | With `readonly` `off`, `create` rejects an id already `cached` or `stored` in definitions.   | holds |       |
| database-dispatch-3  | off      | create                     | missing          | unknown | no       | refuses   | TOOL  | With `readonly` `off` and a `missing` id, `create` rejects an `unknown` driver name.         | holds |       |
| database-dispatch-4  | off      | create                     | missing          | known   | yes      | created   | ok    | With `readonly` `off`, a `missing` id, and a `known` driver, `create` creates and caches it. | holds |       |
| database-dispatch-5  |          | read                       | cached           |         | yes      | executes  | ok    | A `read` against a `cached` database returns directly from cache without driver lookup.      | holds |       |
| database-dispatch-6  | off      | write                      | cached           |         | yes      | executes  | ok    | With `readonly` `off`, a `write` against a `cached` database mutates the cached handle.      | holds |       |
| database-dispatch-7  |          | read                       | stored           | known   | yes      | hydrates  | ok    | A `read` against a `stored` database with a `known` driver hydrates and caches a handle.     | holds |       |
| database-dispatch-8  | off      | write                      | stored           | known   | yes      | hydrates  | ok    | With `readonly` `off`, a `write` against a `stored` database with `known` driver hydrates.   | holds |       |
| database-dispatch-9  |          | read                       | stored           | unknown | no       | refuses   | TOOL  | A `read` against a `stored` database whose driver is `unknown` fails hydration with `TOOL`.  | holds |       |
| database-dispatch-10 | off      | write                      | stored           | unknown | no       | refuses   | TOOL  | With `readonly` `off`, a `write` against a `stored` entry with `unknown` driver refuses.     | holds |       |
| database-dispatch-11 |          | read                       | missing          |         | no       | refuses   | TOOL  | A `read` against a `missing` database id throws `TOOL` from `DatabaseResolver`.              | holds |       |
| database-dispatch-12 | off      | write                      | missing          |         | no       | refuses   | TOOL  | With `readonly` `off`, a `write` against a `missing` database id refuses with `TOOL`.        | holds |       |
| database-dispatch-13 | off      | destroy                    | cached \| stored |         | yes      | destroyed | ok    | With `readonly` `off`, `destroy` closes and removes a `cached` or `stored` database.         | holds |       |
| database-dispatch-14 | off      | destroy                    | missing          |         | yes      | missing   | ok    | With `readonly` `off`, `destroy` on a `missing` id returns `destroyed: false` cleanly.       | holds |       |
