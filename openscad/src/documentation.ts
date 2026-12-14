// The manual of the openscad interface (index.ts): how to work these documents well.

export default `# Working an OpenSCAD document

A document of type \`openscad\` is a parametric 3D model written as OpenSCAD
source. A person sees the source beside a live preview; a scene can place the
model as an object.

- **Read and change the source with doc_read and doc_edit.** \`source\` is the
  .scad text; \`imports\` lists other Automerge documents whose data the source
  includes by name (\`<name.scad>\`). To use a document's data (an assumptions
  register, say), add \`{name, docUrl, label}\` to \`imports\`; never retype
  its numbers into the source.
- **Keep it parametric.** Name dimensions at the top as variables, so a person
  can adjust them and a register can supply them.
- **Export with \`openscad_export\`** (\`format\`: stl or 3mf) when the model is
  to leave Patchwork: a slicer, a printer, a colleague. It exports the document
  as it is now, including its imports, runs as a task in the person's pool, and
  returns a file document in no folder: link it where it belongs. STL is
  triangles only; 3MF keeps the colours. An empty model, or one that fails to
  render, exports nothing and says why. If the call returns while the export is
  still going, call it again with the same format to wait for the same export.
`
