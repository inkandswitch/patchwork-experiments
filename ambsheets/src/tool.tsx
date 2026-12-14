import type { AmbsheetHandle } from './datatype';
import { mount } from './mount';
import { createSharing } from './ui/sharing';

/**
 * The Patchwork tool: renders the ambsheet in `handle` into `element`. As a host (see
 * host.ts), Patchwork offers the Tasks package for sharing a sheet's work, where that is
 * installed (ui/sharing.ts).
 */
export default function AmbsheetTool(handle: AmbsheetHandle, element: HTMLElement) {
  // (Patchwork puts the Repo the document is in on the element it gives a tool)
  const repo = (element as { repo?: unknown }).repo;
  return mount(handle, element, { sharing: (handle, doc) => createSharing(handle, repo, doc) });
}
