import contexts from "./context.ts";
await Promise.all(contexts.map((context) => context.watch()));
