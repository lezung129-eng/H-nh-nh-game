export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes the tightest bounding rectangle enclosing non-transparent pixels
 * (alpha > threshold) in the image's exact original pixel coordinates.
 * Never alters or crops the image itself.
 */
export function computeTightBounds(
  src: string,
  naturalWidth: number,
  naturalHeight: number,
  alphaThreshold = 10
): Promise<PixelRect> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || naturalWidth;
        const h = img.naturalHeight || naturalHeight;
        if (w <= 0 || h <= 0) {
          resolve({ x: 0, y: 0, width: naturalWidth, height: naturalHeight });
          return;
        }

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve({ x: 0, y: 0, width: w, height: h });
          return;
        }

        ctx.drawImage(img, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);

        let minX = w;
        let minY = h;
        let maxX = -1;
        let maxY = -1;

        for (let y = 0; y < h; y++) {
          const rowOffset = y * w * 4;
          for (let x = 0; x < w; x++) {
            const alpha = data[rowOffset + x * 4 + 3];
            if (alpha > alphaThreshold) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }

        if (maxX < minX || maxY < minY) {
          // Fully transparent image fallback
          resolve({ x: 0, y: 0, width: w, height: h });
          return;
        }

        resolve({
          x: minX,
          y: minY,
          width: maxX - minX + 1,
          height: maxY - minY + 1,
        });
      } catch {
        resolve({ x: 0, y: 0, width: naturalWidth, height: naturalHeight });
      }
    };
    img.onerror = () => {
      resolve({ x: 0, y: 0, width: naturalWidth, height: naturalHeight });
    };
    img.src = src;
  });
}
