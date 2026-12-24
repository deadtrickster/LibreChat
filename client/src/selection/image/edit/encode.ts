/**
 * A raster as PNG bytes for the version store. The page's own encoder compresses far better than
 * the stored-block fallback, which keeps a big photo under the upload cap.
 */
import { encodePng } from '../png';
import type { Raster } from './ops';

export async function rasterPng(raster: Raster): Promise<Blob | Uint8Array> {
  if (typeof document !== 'undefined' && typeof ImageData !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = raster.w;
    canvas.height = raster.h;
    const context = canvas.getContext('2d');
    if (context) {
      context.putImageData(
        new ImageData(new Uint8ClampedArray(raster.rgba), raster.w, raster.h),
        0,
        0,
      );
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob) {
        return blob;
      }
    }
  }
  return encodePng(raster.w, raster.h, raster.rgba, 'rgba');
}
