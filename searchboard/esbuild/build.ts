import { main, task, worker } from "./options.ts";
import * as esbuild from "esbuild";
await esbuild.build(main);
await esbuild.build(worker);
await esbuild.build(task);
