// Hosts a Map Renderer inside React: React owns the canvas element, the renderer owns everything drawn on it.
import { useEffect, useRef } from 'react';
import { MapRenderer } from '../../renderer/map-renderer.js';

export default function MapCanvas({ src, grid, tokens = [], onReady }) {
  const canvas = useRef(null);
  const renderer = useRef(null);

  useEffect(() => {
    const r = new MapRenderer(canvas.current);
    renderer.current = r;
    onReady?.(r);
    return () => { r.destroy(); renderer.current = null; };
  }, []);

  useEffect(() => { renderer.current?.setMap({ src, grid }).catch(() => {}); }, [src]);
  useEffect(() => { renderer.current?.setGrid(grid); }, [grid]);
  useEffect(() => { renderer.current?.setTokens(tokens); }, [tokens]);

  return <canvas ref={canvas} />;
}
