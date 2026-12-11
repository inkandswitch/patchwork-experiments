// Test helper: the methods as `{ execute(input, ctx) }` calls, where `register` names the document the
// method is called on (the agent adds it as `url`, then hands the method the handle).
import * as m from "./agent-tools.js"

const on = (fn) => ({
  async execute({ register, ...args }, ctx) {
    return fn(await ctx.repo.find(String(register).trim()), args, { actor: { kind: "agent", session: ctx.session?.url ?? null }, ...ctx })
  },
})

export const create = { execute: (args, ctx) => m.create(args, { actor: { kind: "agent", session: ctx.session?.url ?? null }, ...ctx }) }
export const read = on(m.read)
export const set = on(m.set)
export const check = on(m.check)
export const where = on(m.where)
export const exportTool = on(m.exportTool)
