/* The wand's per-picture analysis, off the main thread. */
import { analyseWand } from './wandEdges';

self.onmessage = (event: MessageEvent<{ rgba: Uint8ClampedArray; w: number; h: number }>) => {
  const { rgba, w, h } = event.data;
  const analysis = analyseWand(rgba, w, h);
  (self as unknown as Worker).postMessage(analysis, [analysis.lab.buffer, analysis.edge.buffer]);
};
