import { getRegistry } from "@inkandswitch/patchwork-plugins";
import { planObject, prepareObject } from "./prepare-object.js";

export default {
  async execute({ scene, source, name, providerId, id, parent, transform }, { repo, signal }) {
    const handle = await repo.find(scene);
    const doc = () => handle.doc();
    function check() {
      signal?.throwIfAborted();
      if (doc()?.["@patchwork"]?.type !== "scene") throw new Error("The destination must be a scene document.");
      if (parent && !doc().objects?.[parent]) throw new Error("Unknown parent object: " + parent);
    }
    const make = (url, options) => prepareObject({ repo, registry: getRegistry, check }, url, options);
    const plan = await planObject(make, doc, source, { name, providerId, id, parent, transform });
    check();
    handle.change(plan, { message: "Place a source document in the scene" });
    const placed = doc().objects[plan.id];
    return { text: JSON.stringify({ id: plan.id, scene: handle.url, providerId: placed.providerId, renderUrl: placed.renderUrl }) + "\nPlaced. Open the scene to check the geometry. A render document records its last build in result or failure." };
  },
};
