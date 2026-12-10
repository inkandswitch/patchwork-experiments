// What Ambsheets asks of whatever it is running in.
//
// It runs in two places: in Patchwork, as a tool (tool.tsx), and on a web page of its own
// (../standalone). Both show the same sheet with the same code (mount.tsx), on a document
// that each of them supplies. This is the rest of what they supply, and it is the only
// place where the two differ: nothing else in src/ asks where it is.
//
// Either way a sheet has the other cores of its machine to help with (ui/pool.ts). In
// Patchwork it can have the other people who have it open as well (ui/sharing.ts).

import type { Accessor } from 'solid-js';
import type { AmbsheetDoc, AmbsheetHandle } from './datatype';
import type { ShareEnv } from './model/share';

export interface Host {
  /**
   * Sets up whatever help there is with the work of evaluating the sheet in `handle`.
   * Called once for each sheet that is shown, where an onCleanup is heard.
   */
  sharing(handle: AmbsheetHandle, doc: Accessor<AmbsheetDoc | undefined>): Sharing;
  /**
   * True where the host lists the example sheets itself (the web page has them next to
   * the person's own sheets, each opening as a sheet of its own), so that a sheet doesn't
   * offer them a second time. Elsewhere a sheet has an Examples button, and an example
   * takes the place of what is in the sheet (ui/Examples.tsx).
   */
  listsExamples?: boolean;
}

/**
 * Help with the work of evaluating a sheet: somewhere to ask for pieces of it
 * (model/share.ts says when that is done, and what a piece is), and what the person is
 * shown of that.
 */
export interface Sharing {
  /**
   * What pieces are asked of. A piece that other people did comes back marked
   * `by: 'others'` (model/remote.ts's Found), so that each is credited to whoever did it.
   */
  env: ShareEnv;

  // The switch in the status bar, for a host where helping each other is something a
  // person agrees to. Where `available` is never true there is no switch.
  available(): boolean;
  on(): boolean;
  turnOn(): void;
  turnOff(): void;
  /**
   * How many other machines are doing work for this sheet right now (this one not
   * counted), whether or not this one has joined them: what someone who hasn't is shown.
   */
  others(): number;
  /** Why it could not be turned on, in words (or null). */
  problem(): string | null;
}
