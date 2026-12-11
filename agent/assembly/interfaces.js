/**
 * This package's own datatype interfaces (INTERFACES.md): each its
 * declaration, as any package's, and what only an interface of this package
 * may add in code (interfaces/tools.js `builtin`). Their tools are built-ins
 * (assembly/builtin.js), so the privileges a built-in `needs` reach them.
 */

import { interfaceTools } from "../interfaces/tools.js"
import brief from "../workflow/brief-interface.js"
import workflow from "../workflow/workflow-interface.js"

/** `[{ meta, methods, builtin }]` */
export const BUILTIN_INTERFACES = Object.freeze([brief, workflow])

export const builtinInterfaceTools = () => BUILTIN_INTERFACES.flatMap(({ meta, methods, builtin }) => interfaceTools(meta, async () => methods, { builtin }))
