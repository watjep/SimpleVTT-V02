// Hosts a Map Renderer inside React: React owns the canvas element, the renderer owns everything drawn on it.
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { MapRenderer } from '../../renderer/map-renderer.js';

const MapCanvas = forwardRef(function MapCanvas({ src, grid, tokens, hotspots, fog, lighting, areas, areaDraft, weather, selected, onTokenDrop, onTokenClick, onTokenPress, onTokenDoubleClick, onCellClick, onCellDoubleClick, onCellDrag, onDoorClick, onReady }, ref) {
  const canvas = useRef(null);
  const renderer = useRef(null);

  useEffect(() => {
    const r = new MapRenderer(canvas.current);
    renderer.current = r;
    onReady?.(r);
    return () => { r.destroy(); renderer.current = null; };
  }, []);
  useImperativeHandle(ref, () => ({ get renderer() { return renderer.current; } }), []);

  useEffect(() => { renderer.current?.setHandlers({ onTokenDrop, onTokenClick, onTokenPress, onTokenDoubleClick, onCellClick, onCellDoubleClick, onCellDrag, onDoorClick }); });
  useEffect(() => { renderer.current?.setMap({ src: src ?? null, grid }).catch(() => {}); }, [src]);
  useEffect(() => { renderer.current?.setGrid(grid ?? {}); }, [JSON.stringify(grid)]);
  useEffect(() => { renderer.current?.setTokens(tokens); }, [tokens]);
  useEffect(() => { renderer.current?.setHotspots(hotspots); }, [hotspots]);
  useEffect(() => { renderer.current?.setFog(fog ?? null); }, [fog]);
  useEffect(() => { renderer.current?.setLighting(lighting ?? null); }, [lighting]);
  useEffect(() => { renderer.current?.setAreas(areas ?? []); }, [areas]);
  useEffect(() => { renderer.current?.setAreaDraft(areaDraft ?? null); }, [areaDraft]);
  useEffect(() => { renderer.current?.setWeather(weather ?? null); }, [JSON.stringify(weather)]);
  useEffect(() => { renderer.current?.setSelected(selected ?? null); }, [selected]);

  return <canvas ref={canvas} />;
});

export default MapCanvas;
