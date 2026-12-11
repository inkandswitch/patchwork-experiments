// The manual of the scene interface (src/index.js): how to work scene documents well.

export default `# Working a scene document

A \`scene\` document is a 3D stage that composes other documents (CAD models,
meshes, flows, game pieces, other scenes) as objects. A person assembles and
views it in the scene tool; nothing in it is drawn by hand.

- **Place a document with \`scene_add_object\`**, giving the source document's
  url (optionally at fixed heads). The best installed scene:source provider for
  the source's type is used, and a render document is made when the provider
  needs one. Pass \`providerId\` only to override that choice, \`parent\` to
  nest the object under another, and \`transform\` for its place (position in
  metres, rotation as XYZ Euler radians, uniform scale).
- **The call places, it does not build.** The result says the object's id and
  its render document; open the scene to check the geometry. A render
  document records its last build in \`result\` or \`failure\`.
- **An occupied id is refused**: leave \`id\` out to get a fresh one.
- Read the scene with doc_read to see its objects and their order.
`
