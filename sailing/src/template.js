// The "Ship at sea", "Ship at anchor" and "Laser at sea" templates: an empty
// scene's start screen offers them, and each lays out a boat (layout.js), the
// doc starting people off her quarter, where a click on her comes aboard. At
// sea the sloop is under way on a reach; at anchor she lies head to wind off
// the islet in a moderate breeze, her sail down and her anchor down, somewhere
// to set things up aboard (a card table in her cockpit) and still get under
// way from. The Laser drifts on a reach in a breeze she sails flat in with her
// sailor hiking (LASER_AIR), her main down: nobody's in her yet (layout.js
// EMPTY_DINGHY). Each sails on while anyone edits her;
// pausing the clock is what stops her.

import { ANCHORAGE_AIR, LASER_AIR, layOutShip } from "./layout.js";

export default {
  async create(ctx) {
    await layOutShip(ctx);
    ctx.notify?.("A sloop on a reach, the wind from the north-east. Click her (or press Enter) to come aboard.", "info");
  },
};

export const atAnchor = {
  async create(ctx) {
    await layOutShip(ctx, { anchored: true, wind: ANCHORAGE_AIR });
    ctx.notify?.("A sloop at anchor off the islet, in a moderate breeze. Click her (or press Enter) to come aboard; raise the sail (take the helm or the mainsheet in the cockpit with F, then hold R; or hold R at the mast) and weigh the anchor at the windlass (hold F) to get under way.", "info");
  },
};

export const laserAtSea = {
  async create(ctx) {
    await layOutShip(ctx, { boat: "laser", wind: LASER_AIR });
    ctx.notify?.("A Laser in a 10-knot breeze, the wind from the north-east, her sail down. Click her (or press Enter) to come aboard; take the tiller (F), hold R to raise her sail, and steer her and work her sheet from there.", "info");
  },
};
