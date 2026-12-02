// esbuild's file loader: a .wasm import is the copied file's path, relative to
// the importing bundle (see esbuild/options.ts).
declare module "*.wasm" {
  const path: string;
  export default path;
}
