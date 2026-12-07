# Datatype interfaces

A datatype's interface is its manual and its verbs, declared once: what its
documents are for, how to work them well, and the few methods they can be
worked with. The same declaration is an agent's tools, an object in code,
and a panel for people. Nothing is declared twice.

An interface is a `patchwork:skill` plugin that names the datatype it is the
manual for and declares its methods. A skill without `supportedDatatypes` and
`methods` is prose only, as before.

## The declaration

```js
{
  type: "patchwork:skill",
  id: "assumptions-register",
  name: "Assumptions register",
  description: "What a document of this kind is for, and when to reach for it.",
  supportedDatatypes: ["assumptions"],
  toolPrefix: "assumptions",          // tools are assumptions_<method>
  methods: {
    read:   { kind: "read",   description: "…", args: { type: "object", properties: { … } } },
    set:    { kind: "change", description: "…", args: { … } },
    check:  { kind: "do",     description: "…", where: "host" },
    create: { kind: "create", description: "…", args: { … } },
  },
  pin: { method: "read", args: { view: "standing" } },   // optional: the standing view
  async load() {
    return {
      documentation: (await import("./SKILL.md?raw")).default,
      methods: await import("./methods.js"),
    }
  },
}
```

Everything above `load` is plain JSON: a registry lists the whole interface,
and hands it to a worker, without loading the package. `load()` gives the
documentation (prose: how to work these documents well) and the methods'
code. `interfaces/contract.js` checks a declaration; it has no imports, so a
package may copy it into its own tests.

### Methods

Each method:

| field | | |
|---|---|---|
| `kind` | required | `read` (what is there), `change` (writes the document: one list of ops, all or none), `do` (starts work: a check, an export, a run), `create` (makes a document) |
| `description` | required | when and why to call it, not only what it does; a model reads it in every request that offers the method |
| `args` | | a JSON Schema of type object; every property has a `description`. A method on a document may not name an argument `url` |
| `risk` | | `read`, `self`, `edit`, `write`, `external` (session/grants.js); default `read` for a read, else `edit` |
| `where` | | `worker` (default) or `host`, when it needs a page |
| `actors` | | who may call it: `["person", "agent"]` (default), or one of them. A person's-only method is never an agent's tool |
| `scoped` | | `true`: a research step may have it (it works only through what it is handed) |
| `upfront` | | `true`: offered in every request, not only on meeting the datatype |
| `present` | | `{ verb, detail? }`, `detail` naming an argument: how a call reads in a log |
| `title` | | a short label for the panel and the tool's name |

At most ten methods: more is a sign that verbs belong as ops of one `change`
method. Three to six is usual.

### The code

```js
export async function read(handle, args, ctx) { … }   // a method on a document
export async function create(args, ctx) { … }         // a create method
```

`ctx.repo` is a repo to find and make documents with. `ctx.actor` is who is
calling: `{ kind: "person" }` or `{ kind: "agent", session }`, the calling
session's URL. A method may refuse an actor, or treat their writes
differently (the register refuses an agent's verdict on a requirement). A host may
add more to `ctx`; a method that needs it says so in its documentation.

A method answers with a string, or `{ text, doc?, made?, facts?, image?, isError? }`
as an agent tool does (kernel/tool.js runTool): `text` is what the caller is
told, `doc` the document made or meant.

`pin`, when given, names one of the read methods and its arguments: what a
session about such a document is shown of it, and shown again when it changes
(JOB.md, *The subject's standing view*). It should be short, and change only
when what the document stands for does.

## Three uses

**An agent's tools.** Each method an agent may call is a tool named
`<toolPrefix>_<method>`; the prefix defaults to the datatype id with
non-alphanumerics as `_`. A method on a document takes `url`, which defaults
to the session's document (its subject); a call on a document of another
type fails, saying which. Tools are offered as a whole interface, at once:

- from the first request, when the session's subject is of the datatype;
- on the next request, after the agent first reads a document of the
  datatype (doc_read says what it is for and names the methods);
- after doc_create makes one, or registry_list finds them.

The code is looked up at each call, as an `agent:tool`'s is: a package
edited mid-run is called as it now is. A method whose tool would take a
built-in's id or another tool's is left out, and so is a whole interface
whose declaration is wrong; the page's log says why.

**People.** The Interface panel (tool `interface`, for any document) shows
the datatype's description, then each method a person may call as a form
built from its arguments, and what the call answered. A datatype's own view
can do better; the panel is the path every method has.

**Code.** The `datatype-interfaces` library opens a document as an object:

```js
const { open } = (await getRegistry("patchwork:library").loadWhenReady("datatype-interfaces")).module
const register = await open(url, { repo })
await register.set({ entries: [ … ] })
```

Calls through it are a person's (`actor: { kind: "person" }`) unless given
another actor.

## This package's own

The agent package's one interface is built in (assembly/interfaces.js): the
workflow's (WORKFLOW.md). It is declared as any package's and registered in
the registry too, for the panel and for code; its tools are built-ins, so the
privileges a built-in `needs` (kernel/runner.js privileges) reach them, and a
package cannot take their ids.

## What is not an interface

- **Services:** verbs about no document, such as `task_run` or `web_search`,
  stay `agent:tool` plugins or built-ins.
- **Session roles:** what a session in a role answers or asks — a delegate's
  `delegation_answer`, a step's `workflow_request` — are the agent's own tools.
- **Any document:** `doc_read` and `doc_edit` work on every document; they
  are the interface of a datatype that declares none.

## Writing one

- Say in `description` what the document is for: the reader decides from it
  whether this is the thing in front of them.
- Put the how in the documentation, the what in the methods. Name only
  methods that exist.
- A `change` method takes a list of typed ops and applies all or none; the
  datatype's invariants live in it, so every caller goes through them.
- Keep a method that only a person should call to `actors: ["person"]`, and
  check `ctx.actor` in its code too.
