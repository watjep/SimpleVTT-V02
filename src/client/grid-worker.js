// Import text: finds a map's grid lines from its own picture, away from the page, because it can take a few seconds.
import { refineGrid, brightness } from '../shared/grid-refine.js';

self.onmessage = async ({ data: { blob, width, height, estimate } }) => {
  try {
    const bitmap = await createImageBitmap(blob);
    if (bitmap.width !== width || bitmap.height !== height) throw new Error('The picture is not the size it should be.');
    const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const { grid, sure, why } = refineGrid(brightness(ctx.getImageData(0, 0, width, height)), estimate);
    self.postMessage({ grid, sure, why });
  } catch {
    self.postMessage({ grid: null, sure: false, why: 'lines' });
  }
};
