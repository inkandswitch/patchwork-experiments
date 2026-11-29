# sailing

A sea you can crew a ship on together, as a kind of scene: open water with
wind and waves, a 12 m sloop and a Laser dinghy that float and sail by the
forces on them, and
first-person play where everyone in the scene walks her deck, takes the
helm, trims the sail, works the windlass, falls overboard and climbs back up
the ladder. The sea and the ships run on the scene's world clock (scene
NATIVE.md, "Native services"): one view computes it, everyone else sees the same ship, played
back smoothly, and takes over if that view goes. Anyone may pause the world
(the clock chip); nobody present, no time passes.

It is two scene extensions, three templates and parts for the scene tool (see
[../scene/STAGE.md](../scene/STAGE.md)), not a tool of its own. How it's
built, and the conventions its modules share, are in [DESIGN.md](DESIGN.md).

## A ship at sea

- **From the template.** In an empty scene, pick **Ship at sea** on the start
  screen. It lays out a sloop under way on a beam reach (sail up, anchor
  up), a sea with a north-easterly breeze, two buoys and an islet upwind,
  and starts people off her quarter (Look, the orbit camera: a click on her comes aboard). Or **Ship at anchor**: the same sloop lying head to
  wind at anchor off the islet in a moderate breeze, sail down, anchor down,
  somewhere still to set things up aboard (a card table in her cockpit:
  tabletop's *Card table* and *Lost Cities* parts) and to get under way
  from (raise the sail, weigh the anchor).
- **Coming aboard.** Click her, her hull or a fitting of hers (or press
  Enter, or *Come aboard* on the bar of tools above the view, there in
  every body, Edit included). The sea, the sky and the shore are the
  world's, not hers, so a click on them doesn't come aboard (since 2026-11-14:
  the sea became its own part, water/WATER.md Decisions 24). A click on
  something else aboard her, a card on a table in her cockpit say, isn't a
  way aboard: it's that thing's (the scene's carry picks the card up).
  Seated at a table aboard her (the seat body), only Enter or the bar's
  *Come aboard* comes aboard, so a stray click on the benches round the table
  doesn't throw you into first person; the HUD then shows no walking keys
  (S and D are the table's Shuffle and Draw), and before you're aboard its
  panel is just the dial, top left, clear of your hand of cards, with no
  hint beside it (a click on her comes aboard in Look and selects her in
  Edit, and the HUD can't tell which). The HUD only reads: it has no
  buttons and takes no press. Nothing of hers can be picked up: what can be carries the
  scene's `scene.carry` trait (a game's cards and pieces), and the ship and
  her fittings don't, so a game aboard her can't dismast her.
- **From the parts bin, in any scene.** The toolbar's Parts opens the bin,
  with a *Sailing* group: drag **Sloop** onto the view and she's on the
  water where you dropped her, rigged, her bow away from you (and the scene
  gets a Sea and a breeze if it had no open water). **Sea** puts open water
  with waves on it into any scene; the water package's **Pond** puts a box
  of water there, which the scene keeps wherever it is linked. The rest are
  her parts on their own: **Mast
  and sail**, **Wheel**, **Mainsheet**, **Jib winches**, **Windlass and
  anchor**, **Ladder**, **Companionway**, to drag onto a hull; **Red buoy**, **Green buoy** and **Islet** to sail past. Dropped on
  a hull that's a ship, a part lines up with her bow and attaches under her
  (on the sloop, each snaps to its place); a click instead of a drag puts it
  where you're looking.
- **By hand, in any scene.** With the inspector's *Add behaviour…*:
  - **Sea** on the scene (wind speed and direction, a seed, wave height);
  - **Ship** on the hull object (its size and weight come from the
    `extras.ship` its GLB declares, else its box; *Bow points* or the frame
    say which way is forward when the model doesn't; the spec field
    overrides);
  - attached under the hull: **Helm** on the wheel, **Sail** on the
    boom-and-sail (its `Sail` node is lowered and bellied in play),
    **Jib** on the jib (it swings about its luff) and **Jib winch** on
    each winch its sheets are led to,
    **Mainsheet** on whatever the sheet is worked at in the cockpit,
    **Anchor** on the windlass, **Anchor (the hook)** on the anchor itself,
    **Ladder** on the ladder;
  - **Float** on anything that should bob where it's moored.

  A ship sails only at the scene's root, and only on a scene with a sea.

## A Laser

- **From the template.** In an empty scene, pick **Laser at sea**: a Laser
  (ILCA 7) drifting on a reach in a 10-knot breeze (5 m/s) from the
  north-east, her sail down, past the same buoys and islet as Ship at sea,
  people starting off her quarter, close in. Click her (or press Enter) to
  come aboard: you come aboard where her helmsman stands, in her cockpit
  forward of the tiller. Take the tiller (F) and hold R to raise her sail.
  Nobody in her, she's empty: with her sail up and nobody to sit her out,
  she'd go over.
- **From the parts bin.** Drag **Laser** onto the view and she's on the
  water where you dropped her, rigged, her bow away from you (and the
  scene gets a Sea, a 30 m box of it, and a breeze if it had no open water).
  She is four pieces: her hull, her mast and sail (one piece, swinging about
  the mast), her tiller with its rudder, and her centreboard. Her tiller is
  her one station: her sheet is worked from it, so she has no mainsheet,
  jib, winch, windlass, anchor, ladder or companionway. **Tiller** and
  **Centreboard** are parts on their own too, to drag onto any hull (on a
  Laser each snaps to its place: her rudder stock, her trunk).
- **What she sails by.** Her rig carries naval's Laser fixture as its
  contract (`src/laser-rig.js`, all of it but its prediction), restated in
  her own frame and naming her hull, so it is taken on her hull and on no
  other: 160 kg with her sailor, her daggerboard and kick-up rudder, her
  resistance and planing, her one main and her sailor hiking to windward
  are the fixture's, and she floats on the canoe body it describes, which
  is the hull drawn. Her cockpit, tiller and extension aren't in the
  contract: they are drawn at a Laser's size (DESIGN.md, "The Laser").

## Sailing a hull from another tool

A hull drawn elsewhere (camber's, or any model) sails once she has a rig:

1. Drop the hull's document into a scene, as any model. Build her at her
   length (camber: *Scale to length*), or scale the object up to it: she
   sails in metres either way. The parts are drawn for the 12 m sloop (the
   mast's stays, the wheel), so they suit a hull of about that size.
2. Give it **Ship** (*Add behaviour…*). If her model says where her bow
   points and where her middle is on her waterline (camber's does:
   `extras.ship.forward` and `origin`), that's all; else set *Ship frame*:
   `{ "rotation": [0, -1.5708, 0] }` turns a model whose bow is +X, and a
   `position` says where her middle is on her waterline. Her waterline is
   her model's y = 0.
3. Drag **Mast and sail**, **Wheel**, **Mainsheet** (into her cockpit,
   under the boom's end), **Windlass and anchor** and **Ladder** from the
   parts onto her deck (locked or not), and place them
   with the halo. Each squares itself to her bow.
4. Give the scene a sea if it hasn't one (the sloop part brings one; else
   **Sea** on the scene), and play.

Where you put the mast is where the sail pulls: forward and she bears away,
aft and she rounds up. Her weight is her model's stated displacement, else
the sloop's scaled to her size.

A rig built by the **Rig** tool (in the `naval/` package) carries its design as
`extras.rig`. Put on her as her sail station, it states her frame, her
waterline, weight, centre of gravity, keel, rudder and sail for her, in
place of her model's guesses; a rig designed on a different hull says so
in the console. Her keel and rudder are the ones it drew, her weight sits
where it put it, and a dinghy's crew hike to windward. She floats on her
own hull (her drawn model, when the rig was designed on it), meets the
water's resistance the rig worked out for her, and a dinghy that can plane
climbs onto the plane past her hull speed. The wind on her hull, mast and
rigging is the rig's windage (its §3.13 elements, each pushed by the air
where it is, §6.1); a boat without a contract gets the same rules applied
to her box and mast. She flies its main and jib, each
its own sail where the rig drew it, swinging about its luff with its sheet
and its centre of effort with it, a reef lowering the main's head. That
swing is sailing's own: each sail by its own air and sheet, where the
specification's §6.6 swings the set's CE by its trimmed sheets, so on a
dead run the two still disagree (DESIGN.md, "The rig contract", Sails). The jib is worked at
a jib winch (below) and can be backed to get her out of irons; a boat with
no Jib piece flies it trimmed with the main.

Sailing reads the contract (patchwork-rig v1) in full: every part its
specification's §7 gives sailing's physics, and the windage §7 still calls
"not yet" (DESIGN.md, "What sailing reads of v1"), and only in v1's
current shape. A rig whose `extras.rig` predates the contract's windage
(a doc holding `sailing/rig@3`, or an older rig-aid export) isn't read: it
sails the plain path until it is made again.

The stock sloop carries such a contract too, drawn from her own lines and
rig (DESIGN.md, "Trim feedback"), her windage stated by §3.13 from where
her mast and rigging are drawn: a "Mast and sail" filed as
`sailing/rig@4` on the stock hull sails her separate main and jib. A rig
whose file carries no contract is a plain one, and so is the stock rig on
any other hull (camber's): its contract describes the stock hull only.

## Conventions

What other packages may rely on (scene/CONVENTIONS.md lists them). Her other
traits (`sailing.ship`, `.helm`, `.winch`, …) are hers alone; the inspector
writes them from their descriptions (`src/index.js`).

| Name | |
|---|---|
| trait `sailing.sea` | `{ seed: 1, scale: 1 }` on an object with the water package's `water`: waves on it, raised by the world's `wind` (an integer seed; `scale` × the wave height, 0..3). Sailing contributes them as `water.waves` |
| trait `sailing.sail` | `{ raised: 1, sheet: 0.5 }` on the main's object (attached under a ship): hoisted 0..1, sheet 0 in .. 1 out |
| trait `sailing.jib` | `{ sheet: 0.5, held: null, furl: 0 }` on the jib's object: sheet 0 in .. 1 out; `held` `null` (tends itself), `"port"` or `"starboard"` (made fast there); furled 0 out .. 1 rolled away |
| trait `sailing.anchor` | `{ down: true, rode: 0 }` on the windlass: the anchor down or up, metres of rode out |
| trait `sailing.tiller` | `{ angle: 0 }` on a ship's tiller (attached under her): where it was left, −1..1, + turning her bow to starboard. Its origin is on her rudder stock at the tiller's height; it turns about its own Y, the tiller reaching forward along its −Z and the blade aft of the stock |
| trait `sailing.board` | `{}` on a dinghy's centreboard or daggerboard (attached under her): its origin the board's root where it leaves her bottom, the board reaching down its −Y |
| part `sailing.sloop` | looked up by id (`registry("scene:part").load("sailing.sloop")`, module `default` or itself): `create(ctx, at)` (scene EDITOR.md, "Parts") puts the rigged 12 m sloop at `at.world`'s x and z, on y = 0 and turned by its heading, her pieces with these traits as made, and a Sea and the weather where the doc has no open water; it returns her hull's id. Terrain's templates moor her this way, writing `sailing.sail.raised`, `sailing.jib.furl` and `sailing.anchor` on what is attached under her |
| GLB extras `ship` | on a hull GLB's glTF scene, what sailing takes her frame and size from (any field may be missing): `{ forward?: [x, y, z], up?: [x, y, z], origin?: [x, y, z], length?, beam?, draft?, freeboard?, displacement? }`: her bow's and up's directions and her middle on her waterline, in the model's frame; metres; kilograms. camber's hulls and her own say it |
| GLB extras `sail` | on a sail's GLB (the rig's, the jib's): `{ plan?: { tack: [x, y, z], luff, foot, area }, at?: { position, rotation }, cloth? }`: the lumped sail the physics flies (metres, m²), where the rig's model is fitted on the mast, and the cloth `src/cloth.js` draws. naval's rigs write `plan` |
| reads GLB extras `rig` | the naval package's patchwork-rig v1 contract, on a rig GLB (naval README, "Conventions") |

She reads walk's traits, body and contributions (her parts write `walk.*`),
`joints.slide` and `traversal.exit` (her companionway), and the water and
weather packages' names.

## Controls

Click her (or press Enter) to come aboard; the body chip's Leave goes
back to the view off her quarter (Escape releases the pointer, and never
your body: scene/STAGE.md, "Keys"). Where pointer lock is refused, drag to look.

| Where | Keys |
|---|---|
| On deck | WASD walk · Shift run · Space jump · mouse look · F use what you look at |
| At the wheel (F) | A / D steer · Q / E haul in / ease out the sheet · hold R raise or lower the sail · B back the jib to windward (head to wind: opposite the wheel, so her bow goes the way it's over; furled, it unrolls backed) / let it fly · F leave |
| At the mainsheet, aft in the cockpit just forward of the wheel (F) | Q / E haul in / ease out · hold R raise or lower the sail · F leave |
| At the mast (F) | hold R raise or lower the sail · F leave |
| At a jib winch, either side of the cockpit's forward end (F) | Q / E haul in / ease out the jib sheet (from the winch on the jib's side; the other is the lazy sheet) · B make the jib fast on this side / let it fly · hold R furl or unfurl the jib · F leave |
| Looking at a jib winch | hold Q haul in · hold E ease out (the working winch only) |
| Looking at the mainsheet | hold Q haul in · hold E ease out |
| Looking at the mast or the boom | hold R raise or lower the sail |
| At the windlass | hold F raise the anchor (it says how much chain is out) · F drop it |
| Looking at the hatch, on the cabin top over the companionway | F slide it open / shut |
| At a tiller (F), on a dinghy | A / D steer · Q / E haul in / ease out the sheet · hold R raise or lower the sail · W / S hike out / sit in · Space cross the boat · F leave |
| In the water by a capsized dinghy | F at her centreboard to climb onto it (turned turtle, onto her gunwale) · W / S lean back / come in · F let go. Righted, once she stops swinging, you climb in to the tiller |
| In the water | WASD swim · F at the ladder to climb aboard |

On a touchscreen nothing locks the pointer: drag to look, and the stage's
touch pad shows the keys above by what they do (Forward, Back, Left, Right,
Run, Jump on deck; at a station Steer to port / starboard, Haul in, Ease
out, Halyard, Furler, Back jib / let fly, Leave; at a tiller Hike out, Sit
in, Cross the boat; on the board Lean back, Come in, Let go). The use
prompt's buttons are their keys: a finger held on "hold F Raise anchor"
winds the chain in for as long as it's down (scene/HISTORY.md, TOOLS
Decisions 15).

**Sailing a dinghy.** On a dinghy you are the ballast. At the tiller you sit
on the windward side deck; hike out (W) as she heels and the wind rises, sit
in (S) as it drops, and cross the boat (Space) when you tack or gybe: the
boom comes over and so must you, your weight crossing in about a second.
Left to leeward, or hiked out with no wind to hold you, she rolls over. Past
65° of heel you're in the water by her board. Her mast floats and her sail
lies on the water, so she rests on her side for a few seconds before she
turns turtle. Swim to her board and climb onto it (F), or onto her upturned
gunwale if she's turtled, and lean back (W) until she comes up. You hang on
in the water till she stops swinging, then climb in, low, into the middle of
her cockpit with the tiller in your hand: hike out (W) as soon as the sail
fills, or she'll go straight back over. Fall in with her still upright and
her board is your way aboard too (F, Climb aboard), into the middle the same
way. With nobody at the tiller her crew sit out by
themselves, so a dinghy sailing on her own stays up (DESIGN.md, "A dinghy's
sailor").

**The companionway**, at the cockpit's forward end, is the way below:
washboards in the cabin's aft end, and a hatch over them that slides forward
along the cabin top (the joints package's slide, `joints.slide`: F within
reach, or Open from its menu). The companionway itself is an exit (the
traversal package's `traversal.exit`, its verb "Go below") that leads
nowhere: it offers nothing until a scene gives it a document to lead to (its
`to`, the inspector's *Leads to*). Neither the template nor the parts bin
gives it one. Sailing reads neither trait; it only puts them on her parts.

The sheet and the halyard are led aft: the wheel and the mainsheet work
both, so a helmsman can sail her alone. The mast is no place to trim from:
only a ship with neither a wheel nor a mainsheet trims there (and from the
boom). Within reach means within 2.5 m of the point you look at, so the boom
over the cockpit is in reach though the mast isn't. A station further off
(up to 12 m) still answers, greyed, with where to go: *Sail · walk to the
cockpit*; or, standing in the cockpit already, which station to take: *Sail
· work it at the wheel or the mainsheet (F)*. Hold R raises the sail without
taking a station only at the mast (or looking at the boom); at the wheel and
the mainsheet, take the station with F first. Walking her deck, the hint line names her stations and what each
works; with her sail down and her anchor up, it says where to raise it.

The jib tends itself (it crosses when she tacks) until someone makes it
fast on one side (B): held on the windward side it is backed, and pushes
her bow away from the wind; tack with it held and it stays put, so she
heaves to. Two people can't trim one sheet: whoever's key is down on the
jib holds it, and someone else's key does nothing meanwhile.

The panel bottom left reads her speed over the ground, her heading, the
true wind (and on the dial, the apparent wind as an arrow and the true wind
as a hollow mark), her sails and the anchor. On the stock sloop (her rig
carries its contract) that is a row per sail, coloured by how it's
trimmed: *Main drawing · sheet 40%*, *Jib soft · sheet 60%*, *luffing*,
*stalled*, *eased out · stalled*, *backed · port*, *unrolling · backed
starboard*, *wing*, *reefed 30%*, *furled 40%*; a rig without a contract
shows one *Sail* row.

**Reading the sails.** Each sail is in one of four bands, the same on the
cloth, the telltales and the panel:

- *luffing* (amber): eased too far. The front of the sail bubbles back to
  windward, and the windward telltales on the jib's luff stand up and
  spin. Eased right past the wind, the whole sail flogs and its sheet hangs
  in a curve.
- *soft* (pale green): nearly there. The sail is full but the windward
  telltales are lifting. Trim in a little.
- *drawing* (green): right. Both of the jib's telltales stream straight
  aft, the main's leech telltales stream off its battens, and the sheets
  are straight lines.
- *stalled* (red): trimmed too hard. The leeward telltales curl forward,
  the main's leech ones curl round behind it, and the leech closes. Ease.
  *eased out · stalled* (plain) means the sheet is already all the way
  out: bear away or head up, the sheet can't help.

To trim, ease until the windward telltales lift, then trim in until they
stream. The masthead arrow shows the apparent wind; turn on the burgee
(`sailing.ship.burgee`) to see the true wind as well.

**Working the jib.** Walk to either jib winch at the forward end of the
cockpit and press F. You stand on the side deck across the well from it,
on the high side, looking up at the jib's luff, and you're locked in until F. Q trims the
sheet in, E eases it. Only the winch on the jib's side works the sheet; at
the other one the hint says where the jib is. B makes the jib fast on this
winch's side, which backs it if that's to windward, and B again lets it
fly. Hold R to furl or unfurl it. One person trims the jib at a time: while
someone holds it, your keys do nothing and the hint says so. At the wheel,
tacking takes the jib across with her unless it's made fast. B there backs
it to windward (unrolling it first if it's rolled up) to swing her bow off
the wind.

Leaving the anchor (or stopped head to wind, or in irons, going astern),
her rudder hardly bites. Do what a crew does: raise the main while she's
anchored, weigh, take the wheel and press B. Lying back on her rode she is
head to wind; laid at anchor in a seaway (as Ship at anchor lays her) she
may not be, and the anchor can break out with her well off the wind
(DESIGN.md, "Leaving the anchor", Open): read the HUD, which says to back
the jib only when she is head to wind or in irons. The
jib (unrolled first, if it was rolled away at anchor) is backed to
windward and pushes her bow away from the wind, off in under ten seconds
in the anchorage's breeze; press B again to let it fly and sail off. Dead
ahead, where either side would do, turn the wheel the way you want her bow
to go first and B backs it on the other side. The hint names the way she'll
go (*B back jib, bow to port*). Left alone she drifts astern and falls off
by herself, in about a minute; turn the wheel against her sternway and
it's quicker. On a one-sail rig, lower the sail and let her fall off, then
raise it, which is slow. Drop the anchor only where you mean to stay.

## Working on it

```sh
pnpm install
pnpm test          # the fast tier (~6 s): the physics, the sea, the stations, the crew over walk (the walk traits her parts write, each station's take and leave), the parts on a fake stage
pnpm test:slow     # the slow tier (~5 s alone, longer beside other work): *.slow.test.js
pnpm test:all      # both
pnpm build
node probes/sailing-run.mjs   # two views crewing her in headless Chrome (build scene/, walk/ too); --sea N picks the sea, --trace <file> keeps every step the computer took
node probes/trace-diff.mjs a.jsonl b.jsonl --until left   # two traces compared: the first step where they differ (same-seed runs are the same world through the leave step: DESIGN.md, "Determinism")
node probes/camber-run.mjs    # a camber hull rigged from the parts bin and sailed (build ~/dev/camber/patchwork too)
node probes/touch-run.mjs     # the crew by touch (Chrome touch emulation): aboard, the pad, the helm by the prompt and the pad, the anchor dropped and raised by the prompt's buttons (build scene/, walk/, water/ too)
node probes/aboard-run.mjs    # Lost Cities at a table in her cockpit, two players, at anchor and under way (build scene/, walk/, tabletop/ too)
node probes/publish-aboard.mjs --dry-run   # make that scene with the tools and check it; without --dry-run, publish it
node probes/ship-shots.mjs <dir> "quarter?trim=luff"   # her parts rendered; ?trim= dresses the sails with looks.js (beat, luff, stall, backed, reef, run)
```

Tests come in two tiers. `pnpm test` runs every `src/**/*.test.js` except
`*.slow.test.js`, and should stay well under a minute: run it, or just the
files you touched (`npx vitest run src/stations.test.js`), while you work.
`pnpm test:slow` (vitest.slow.config.ts) runs only the `*.slow.test.js`
files: the long physics settles (the polar, 45 s on a seeded sea), the full
agreement sweep over the rig contract fixtures, the stage cases that sail her
for many simulated seconds and the two-crew aboard case. Run it once before
you finish a change to the physics or the simulator. (Walking her deck is
walk's: its navmesh, walker and their cases are walk's tests, the stock
sloop among them as an exported fixture: `node probes/export-deck.mjs`,
and `scripts/check-fixtures.mjs` at the repo root.) A new test that sails her for more than a second or
so of wall time belongs in a `.slow.test.js` file; its shared setup goes in
`src/test/` (sim-stage.js, sail-runs.js, frame-hulls.js).
