import { main, task, worker } from "./options.ts";
import * as esbuild from "esbuild";
export default await Promise.all([
  esbuild.context(main),
  esbuild.context(worker),
  esbuild.context(task),
]);
