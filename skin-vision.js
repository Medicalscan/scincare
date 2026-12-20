/* Local, explainable image-feature pipeline. No network, no remote model, no image upload. */
(function (global) {
  'use strict';

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

  function integral(values, width, height) {
    const stride = width + 1;
    const out = new Float32Array(stride * (height + 1));
    for (let y = 1; y <= height; y++) {
      let row = 0;
      for (let x = 1; x <= width; x++) {
        row += values[(y - 1) * width + (x - 1)];
        out[y * stride + x] = out[(y - 1) * stride + x] + row;
      }
    }
    return out;
  }

  function boxMean(sum, width, height, x, y, radius) {
    const x0 = clamp(x - radius, 0, width - 1);
    const y0 = clamp(y - radius, 0, height - 1);
    const x1 = clamp(x + radius + 1, 0, width);
    const y1 = clamp(y + radius + 1, 0, height);
    const stride = width + 1;
    const total = sum[y1 * stride + x1] - sum[y0 * stride + x1] - sum[y1 * stride + x0] + sum[y0 * stride + x0];
    return total / Math.max(1, (x1 - x0) * (y1 - y0));
  }

  function analyse(ctx, zones) {
    const width = ctx.canvas.width, height = ctx.canvas.height;
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const luminance = new Float32Array(width * height);
    const redGreen = new Float32Array(width * height);

    for (let i = 0, p = 0; i < luminance.length; i++, p += 4) {
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      // Gamma-space luminance is intentionally used only for local, relative contrast.
      luminance[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      redGreen[i] = r - g;
    }

    const lumSum = integral(luminance, width, height);
    const rgSum = integral(redGreen, width, height);
    const regionNames = ['forehead', 'cheekLeft', 'cheekRight', 'chin'];
    const perRegion = {};
    let total = { n: 0, red: 0, dark: 0, bright: 0, line: 0 };
    const step = 2, radius = 7;

    for (const name of regionNames) {
      const rect = zones[name];
      if (!rect) continue;
      const [rx, ry, rw, rh] = rect;
      const x0 = clamp(Math.floor(rx) + radius + 1, radius + 1, width - radius - 2);
      const y0 = clamp(Math.floor(ry) + radius + 1, radius + 1, height - radius - 2);
      const x1 = clamp(Math.ceil(rx + rw) - radius - 1, x0, width - radius - 1);
      const y1 = clamp(Math.ceil(ry + rh) - radius - 1, y0, height - radius - 1);
      const count = { n: 0, red: 0, dark: 0, bright: 0, line: 0 };

      for (let y = y0; y < y1; y += step) {
        for (let x = x0; x < x1; x += step) {
          const idx = y * width + x;
          const l = luminance[idx], rg = redGreen[idx];
          const localL = boxMean(lumSum, width, height, x, y, radius);
          const localRG = boxMean(rgSum, width, height, x, y, radius);
          const dL = l - localL;
          const dRG = rg - localRG;
          // Candidate contrast pixels, not diagnoses or lesion classifications.
          if (dRG > 9 && l > 28 && l < 238) count.red++;
          if (dL < -13 && l > 18 && l < 230) count.dark++;
          if (dL > 13 && l > 25 && l < 245) count.bright++;

          const gx = luminance[idx + 1] - luminance[idx - 1];
          const gy = luminance[idx + width] - luminance[idx - width];
          if (Math.hypot(gx, gy) > 18) count.line++;
          count.n++;
        }
      }
      if (!count.n) continue;
      const percent = key => +(100 * count[key] / count.n).toFixed(2);
      perRegion[name] = {
        redContrastPct: percent('red'),
        darkContrastPct: percent('dark'),
        brightContrastPct: percent('bright'),
        lineTexturePct: percent('line'),
        sampleCount: count.n
      };
      for (const key of Object.keys(total)) total[key] += count[key];
    }

    const percent = key => total.n ? +(100 * total[key] / total.n).toFixed(2) : null;
    return {
      version: 'local-cv-1',
      redContrastPct: percent('red'),
      darkContrastPct: percent('dark'),
      brightContrastPct: percent('bright'),
      lineTexturePct: percent('line'),
      regions: perRegion,
      sampledPixels: total.n,
      interpretation: 'Относительные контрасты и текстурные края на фотографии. Возможны ложные сигналы из-за света, волос, макияжа, веснушек, пор и особенностей камеры.'
    };
  }

  global.SkinVision = Object.freeze({ analyse });
})(window);
