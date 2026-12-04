// Sample content from the artifacts folder, used until the Assets area and modules exist.
import croakerPlayer from '../../artifacts/5.9-croaker-cave-player.png';
import croakerGm from '../../artifacts/5.9-croaker-cave-gm.png';

/** Croaker Cave: 2550 x 1650 px, 50 px cells of 5 ft. (the grid V01 used for it). */
export const CROAKER_CAVE = {
  name: 'Croaker Cave',
  player: croakerPlayer,
  gm: croakerGm,
  grid: { size: 50, offsetX: 0, offsetY: 0, feet: 5 },
};
