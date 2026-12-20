/* Local skin image analysis. WebGPU compute shaders are preferred when available;
   a CPU implementation keeps older browsers usable. No image or profile leaves the device. */
(function (global) {
  'use strict';

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const WORKGROUP = 8;
  const COUNTERS = 6; // samples, micro, fine, coarse, edges, ridge response sum
  let gpuState = null;

  const WGSL = `
struct Params { width: u32, height: u32, zoneCount: u32, _pad: u32 };
@group(0) @binding(0) var<storage, read> luma: array<f32>;
@group(0) @binding(1) var<storage, read> zones: array<vec4<u32>>;
@group(0) @binding(2) var<storage, read_write> stats: array<atomic<u32>>;
@group(0) @binding(3) var<uniform> params: Params;

fn lumAt(x: i32, y: i32) -> f32 {
  return luma[u32(y) * params.width + u32(x)];
}
fn darkLineResponse(x: i32, y: i32, scale: i32) -> f32 {
  let c = lumAt(x, y);
  let r0 = (lumAt(x, y-scale) + lumAt(x, y+scale)) * 0.5 - c;
  let r1 = (lumAt(x-scale, y) + lumAt(x+scale, y)) * 0.5 - c;
  let r2 = (lumAt(x-scale, y-scale) + lumAt(x+scale, y+scale)) * 0.5 - c;
  let r3 = (lumAt(x-scale, y+scale) + lumAt(x+scale, y-scale)) * 0.5 - c;
  return max(0.0, max(max(r0, r1), max(r2, r3)));
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let x = gid.x;
  let y = gid.y;
  if (x >= params.width || y >= params.height || x < 4u || y < 4u || x + 4u >= params.width || y + 4u >= params.height) { return; }
  let xi = i32(x);
  let yi = i32(y);
  let micro = darkLineResponse(xi, yi, 1);
  let fine = darkLineResponse(xi, yi, 2);
  let coarse = darkLineResponse(xi, yi, 3);
  let gx = abs(lumAt(xi+1, yi) - lumAt(xi-1, yi));
  let gy = abs(lumAt(xi, yi+1) - lumAt(xi, yi-1));
  let edge = max(gx, gy);
  let response = max(micro, max(fine, coarse));
  for (var zi = 0u; zi < params.zoneCount; zi = zi + 1u) {
    let rect = zones[zi];
    if (x >= rect.x && x < rect.z && y >= rect.y && y < rect.w) {
      let base = zi * 6u;
      atomicAdd(&stats[base], 1u);
      if (micro > 6.0) { atomicAdd(&stats[base+1u], 1u); }
      if (fine > 8.0) { atomicAdd(&stats[base+2u], 1u); }
      if (coarse > 10.0) { atomicAdd(&stats[base+3u], 1u); }
      if (edge > 18.0) { atomicAdd(&stats[base+4u], 1u); }
      atomicAdd(&stats[base+5u], u32(clamp(response, 0.0, 100.0) * 100.0));
    }
  }
}`;

  function prepareZones(zones, width, height) {
    return Object.entries(zones || {}).map(([name, rect]) => {
      const x0 = clamp(Math.floor(rect[0]) + 4, 4, width - 5);
      const y0 = clamp(Math.floor(rect[1]) + 4, 4, height - 5);
      const x1 = clamp(Math.ceil(rect[0] + rect[2]) - 4, x0 + 1, width - 4);
      const y1 = clamp(Math.ceil(rect[1] + rect[3]) - 4, y0 + 1, height - 4);
      return { name, rect: [x0, y0, x1, y1] };
    }).filter(z => z.rect[2] > z.rect[0] && z.rect[3] > z.rect[1]);
  }

  function readLuminance(ctx) {
    const { width, height } = ctx.canvas;
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const luma = new Float32Array(width * height);
    for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
      luma[i] = 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2];
    }
    return luma;
  }

  async function getGpuState() {
    if (gpuState) return gpuState;
    if (!global.navigator || !global.navigator.gpu) return null;
    try {
      let adapter;
      try { adapter = await global.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); }
      catch { adapter = await global.navigator.gpu.requestAdapter(); }
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      const module = device.createShaderModule({ code: WGSL });
      if (module.getCompilationInfo) {
        const info = await module.getCompilationInfo();
        const errors = (info.messages || []).filter(m => m.type === 'error');
        if (errors.length) throw new Error(errors.map(e => e.message).join('; '));
      }
      const pipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module, entryPoint: 'main' }
      });
      gpuState = { adapter, device, pipeline };
      device.lost.then(() => { if (gpuState && gpuState.device === device) gpuState = null; });
      return gpuState;
    } catch (error) {
      gpuState = null;
      return null;
    }
  }

  async function analyseWebGPU(ctx, prepared, luma) {
    const state = await getGpuState();
    if (!state) return null;
    const { device, pipeline } = state;
    const width = ctx.canvas.width, height = ctx.canvas.height;
    const zoneData = new Uint32Array(prepared.length * 4);
    prepared.forEach((z, i) => zoneData.set(z.rect, i * 4));
    const statsBytes = prepared.length * COUNTERS * Uint32Array.BYTES_PER_ELEMENT;
    const inputBuffer = device.createBuffer({ size: luma.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const zonesBuffer = device.createBuffer({ size: zoneData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const statsBuffer = device.createBuffer({ size: statsBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const uniformBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const readBuffer = device.createBuffer({ size: statsBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      device.queue.writeBuffer(inputBuffer, 0, luma);
      device.queue.writeBuffer(zonesBuffer, 0, zoneData);
      device.queue.writeBuffer(uniformBuffer, 0, new Uint32Array([width, height, prepared.length, 0]));
      device.queue.writeBuffer(statsBuffer, 0, new Uint32Array(prepared.length * COUNTERS));
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: inputBuffer } },
          { binding: 1, resource: { buffer: zonesBuffer } },
          { binding: 2, resource: { buffer: statsBuffer } },
          { binding: 3, resource: { buffer: uniformBuffer } }
        ]
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(Math.ceil(width / WORKGROUP), Math.ceil(height / WORKGROUP));
      pass.end();
      encoder.copyBufferToBuffer(statsBuffer, 0, readBuffer, 0, statsBytes);
      device.queue.submit([encoder.finish()]);
      await readBuffer.mapAsync(GPUMapMode.READ);
      const values = Array.from(new Uint32Array(readBuffer.getMappedRange().slice(0)));
      readBuffer.unmap();
      return formatResults(prepared, values, 'webgpu');
    } finally {
      inputBuffer.destroy(); zonesBuffer.destroy(); statsBuffer.destroy(); uniformBuffer.destroy(); readBuffer.destroy();
    }
  }

  function responseAt(luma, width, x, y, scale) {
    const at = (xx, yy) => luma[yy * width + xx];
    const c = at(x, y);
    const r0 = (at(x, y - scale) + at(x, y + scale)) * 0.5 - c;
    const r1 = (at(x - scale, y) + at(x + scale, y)) * 0.5 - c;
    const r2 = (at(x - scale, y - scale) + at(x + scale, y + scale)) * 0.5 - c;
    const r3 = (at(x - scale, y + scale) + at(x + scale, y - scale)) * 0.5 - c;
    return Math.max(0, r0, r1, r2, r3);
  }

  function analyseCPU(prepared, luma, width, height) {
    const values = new Array(prepared.length * COUNTERS).fill(0);
    prepared.forEach((zone, zi) => {
      const [x0, y0, x1, y1] = zone.rect;
      const base = zi * COUNTERS;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const micro = responseAt(luma, width, x, y, 1);
          const fine = responseAt(luma, width, x, y, 2);
          const coarse = responseAt(luma, width, x, y, 3);
          const i = y * width + x;
          const gx = Math.abs(luma[i + 1] - luma[i - 1]);
          const gy = Math.abs(luma[i + width] - luma[i - width]);
          values[base]++;
          if (micro > 6) values[base + 1]++;
          if (fine > 8) values[base + 2]++;
          if (coarse > 10) values[base + 3]++;
          if (Math.max(gx, gy) > 18) values[base + 4]++;
          values[base + 5] += Math.round(clamp(Math.max(micro, fine, coarse), 0, 100) * 100);
        }
      }
    });
    return formatResults(prepared, values, 'cpu-fallback');
  }

  function formatResults(prepared, values, backend) {
    const regions = {};
    const total = new Array(COUNTERS).fill(0);
    prepared.forEach((zone, i) => {
      const v = values.slice(i * COUNTERS, (i + 1) * COUNTERS);
      v.forEach((n, j) => { total[j] += n; });
      const n = v[0] || 0;
      regions[zone.name] = {
        microLinePct: n ? +(100 * v[1] / n).toFixed(3) : null,
        fineLinePct: n ? +(100 * v[2] / n).toFixed(3) : null,
        coarseLinePct: n ? +(100 * v[3] / n).toFixed(3) : null,
        edgeDensityPct: n ? +(100 * v[4] / n).toFixed(3) : null,
        meanLineResponse: n ? +(v[5] / (n * 100)).toFixed(3) : null,
        sampleCount: n
      };
    });
    const n = total[0] || 0;
    const pct = i => n ? +(100 * total[i] / n).toFixed(3) : null;
    const average = names => {
      const items = names.map(name => regions[name]).filter(x => x && Number.isFinite(x.microLinePct));
      return items.length ? +(items.reduce((s, x) => s + x.microLinePct, 0) / items.length).toFixed(3) : null;
    };
    const cheekItems = ['cheekLeft', 'cheekRight'].map(name => regions[name]).filter(Boolean);
    return {
      version: 'skin-lines-2',
      backend,
      backendLabel: backend === 'webgpu' ? 'WebGPU · GPU-ускорение' : 'Резервный режим · CPU',
      microLinePct: pct(1),
      fineLinePct: pct(2),
      coarseLinePct: pct(3),
      edgeDensityPct: pct(4),
      crowFeetLinePct: average(['crowFeetLeft', 'crowFeetRight']),
      foreheadLinePct: average(['forehead']),
      glabellaLinePct: average(['glabella']),
      nasolabialLinePct: average(['nasolabialLeft', 'nasolabialRight']),
      cheekTextureEdgePct: cheekItems.length ? +(cheekItems.reduce((s, x) => s + x.edgeDensityPct, 0) / cheekItems.length).toFixed(3) : null,
      regions,
      sampledPixels: n,
      interpretation: 'Доля пикселей с откликом тёмной линейной структуры на нескольких масштабах. Это кандидаты на тонкие линии, а не точное число или глубина морщин: алгоритм также реагирует на поры, волосы, тени, складки и артефакты съёмки.'
    };
  }

  async function analyse(ctx, zones) {
    const started = performance.now();
    const width = ctx.canvas.width, height = ctx.canvas.height;
    const prepared = prepareZones(zones, width, height);
    if (!prepared.length) throw new Error('Не найдены области для анализа.');
    const luma = readLuminance(ctx);
    let result = null;
    try { result = await analyseWebGPU(ctx, prepared, luma); } catch (error) { result = null; }
    if (!result) result = analyseCPU(prepared, luma, width, height);
    result.processingMs = Math.round(performance.now() - started);
    result.hardwareAccelerated = result.backend === 'webgpu';
    return result;
  }

  global.SkinVision = Object.freeze({ analyse, webgpuAvailable: () => !!(global.navigator && global.navigator.gpu) });
})(window);
