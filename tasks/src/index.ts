import { Plugin } from '@inkandswitch/patchwork-plugins';
import {
  POOL_COMPONENT_ID,
  POOL_SETTINGS_DATATYPE_ID,
  POOL_SETTINGS_TOOL_ID,
  QUEUE_DATATYPE_ID,
  QUEUE_TOOL_ID,
  TASKS_LIBRARY,
  TITLEBAR_TOOL_ID,
  TRAY_COMPONENT_ID,
} from './ids';

// Threepane mounts neither the pool's background component nor, unless its
// config lists it, the tray badge, until patchwork-base's branch
// threepane-background-and-tray is deployed: till then, in a threepane page,
// Tasks starts the pool and puts its badge on the tray itself
// (threepane-fit.ts, which goes once that branch is deployed). Only in the
// top page of a browser, never in a worker, a sandboxed frame or Node.
if (typeof window !== 'undefined' && window.top === window) {
  void import('./threepane-fit').then(({ fitIntoThreepane }) => fitIntoThreepane());
}

export const plugins: Plugin<any>[] = [
  {
    type: 'patchwork:datatype',
    id: QUEUE_DATATYPE_ID,
    name: 'Task Queue (experimental)',
    icon: 'CirclePlus',
    // Listed, so a queue can be made the way any document is. Opening it then
    // offers to join it (see the queue browser).
    load: async () => (await import('./datatype')).TaskQueueDatatype
  },
  {
    type: 'patchwork:tool',
    id: QUEUE_TOOL_ID,
    name: 'Task Queue Browser (experimental)',
    icon: 'CirclePlus',
    // Only this system's queues: one made by the older framework is served by
    // that framework's own pool, and opening it here would offer to lend it this one.
    supportedDatatypes: [QUEUE_DATATYPE_ID],
    load: async () => (await import('./task-queue-tool')).TaskQueueTool,
  },
  {
    // A pool's settings: made by a pool with no page of its own (one on
    // Cloudflare), never from the list of new documents.
    type: 'patchwork:datatype',
    id: POOL_SETTINGS_DATATYPE_ID,
    name: 'Task Pool (experimental)',
    icon: 'Cpu',
    unlisted: true,
    load: async () => (await import('./pool-settings')).PoolSettingsDatatype,
  },
  {
    type: 'patchwork:tool',
    id: POOL_SETTINGS_TOOL_ID,
    name: 'Task Pool Settings (experimental)',
    icon: 'Cpu',
    supportedDatatypes: [POOL_SETTINGS_DATATYPE_ID],
    load: async () => (await import('./pool-settings-tool')).PoolSettingsTool,
  },
  {
    type: 'patchwork:tool',
    id: TITLEBAR_TOOL_ID,
    name: 'Tasks (experimental)',
    icon: 'Square',
    supportedDatatypes: '*',
    unlisted: true,
    tags: ['titlebar-tool'],
    load: async () => (await import('./titlebar-tool')).TitlebarTool,
  },
  {
    // The same badge for frames that have a system tray rather than title bar
    // slots (see titlebar-tool.tsx).
    type: 'patchwork:component',
    id: TRAY_COMPONENT_ID,
    name: 'Tasks (experimental)',
    icon: 'CirclePlus',
    tags: ['system-tray'],
    load: async () => (await import('./titlebar-tool')).TaskTray,
  },
  {
    // What puts this page in the browser's pool. `background`: it shows
    // nothing, and a frame mounts it once, inside its providers, for as long
    // as the frame lives (see pool-starter.ts).
    type: 'patchwork:component',
    id: POOL_COMPONENT_ID,
    name: 'Task pool (experimental)',
    icon: 'Cpu',
    tags: ['background'],
    load: async () => (await import('./pool-starter')).PoolStarter,
  },
  // the client, for every other package (ids.ts)
  TASKS_LIBRARY,
  {
    // How to use the client, for agents: the agent lists each `patchwork:skill`
    // by id and description, and reads `documentation` when it needs it.
    type: 'patchwork:skill',
    id: 'running-tasks',
    name: 'Running work as a task',
    description:
      'How to have work done as a task with the Tasks package (tasks-next): send one yourself with task_run (inline code, no files), have a tool ask with doWork / watchWork / stopWork from the "tasks-next" library, and write the code of a task. Read before making anything that runs in the background, outlives its page, or needs another machine.',
    load: async () => ({ documentation: (await import('./SKILL.md?raw')).default }),
  },
  {
    // The agent's way to ask for work, beside a person's (the queue browser's
    // New task). A host tool: it asks through doWork in a page (agent-tool.js).
    type: 'agent:tool',
    id: 'task_run',
    name: 'Run a task',
    description:
      'Run code as a task in the person\'s pool (a worker of their browser, or a Node machine of theirs) and wait for its result. Give `code`, a module whose default export is `async (input, ctx) => result`, for one-off work (it is sent as a data: URL; no files), or `importUrl` for a module in a package. Use it to try something in a worker (no DOM), to do slow or heavy work, or to run on a machine with something this one lacks (`needs`). Read the running-tasks skill for what task code may use.',
    where: 'host',
    risk: 'write',
    target: 'none',
    input_schema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'The module source, with `export default async (input, ctx) => result`. Imports only by bare name from the import map or by full url; no relative imports.' },
        importUrl: { type: 'string', description: 'Instead of code: where the module is, a file in a package kept in automerge.' },
        input: { description: 'What the task is handed as `input`. Anything JSON can carry; pass document urls, not their contents.' },
        key: { type: 'string', description: 'What makes two asks the same task. Asking again under a key whose task has not ended waits for that task instead of starting another. Left out, a fresh key.' },
        needs: { type: 'array', items: { type: 'string' }, description: 'Labels a pool must have to take it: "browser", "node", or what a machine was started with ("ollama").' },
        waitMs: { type: 'number', description: 'How long this call waits before returning with the task still going. Default 120000, at most 600000.' },
      },
    },
    load: async () => (await import('./agent-tool.js')).default,
  },
];
