/* Local FFHQ-Wrinkle inference pipeline.
   BiSeNet face parsing + attention U-Net wrinkle segmentation.
   Images are never uploaded: ONNX inference stays in this browser. */
(function (global) {
  'use strict';

  const DB_NAME = 'beauty-skin-ai-model-v2';
  const STORE = 'models';
  const ORT_VERSION = '1.31.1';
  const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
  // The all-in-one build contains WebGPU, WebGL and WASM execution providers.
  const ORT_SCRIPT = ORT_BASE + 'ort.all.min.js';
  const SIZE = 512;
  const THRESHOLD = 0.5;
  const EXCLUDED_FACE_LABELS = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16, 17, 18]);
  const KEEP_FACE_LABELS = new Set([1, 14, 15]);
  const MODEL_INFO = Object.freeze({
    id: 'ffhq-wrinkle-unet-bisenet',
    title: 'FFHQ-Wrinkle · BiSeNet + Attention U-Net / ResNet50',
    input: SIZE,
    threshold: THRESHOLD,
    validationIoU: 0.3254,
    license: 'CC BY-NC-SA 4.0',
    nonCommercial: true,
    components: {
      parser: { key: 'parser', file: 'ffhq_face_parsing_bisenet.onnx', expectedApproxMB: 54 },
      wrinkle: { key: 'wrinkle', file: 'ffhq_wrinkle_unet.onnx', expectedApproxMB: 289 }
    }
  });

  let dbPromise = null;
  let runtimePromise = null;
  let runtime = null;
  let current = null;
  let inferenceLock = false;

  function isIOSBrowser() {
    const nav = global.navigator || {};
    const ua = nav.userAgent || '';
    const platform = nav.platform || '';
    return /iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && Number(nav.maxTouchPoints || 0) > 1);
  }

  function getCapabilities() {
    const nav = global.navigator || {};
    const ios = isIOSBrowser();
    const webgl = typeof global.WebGLRenderingContext !== 'undefined' || typeof global.WebGL2RenderingContext !== 'undefined';
    // ONNX Runtime's published browser matrix currently marks WebGPU unavailable
    // for Safari/Chromium browsers on iOS. The independent SkinVision WGSL path
    // still probes native WebGPU separately and falls back to CPU when needed.
    const webgpu = !ios && !!nav.gpu && global.isSecureContext !== false;
    const order = [...(webgpu ? ['webgpu'] : []), ...(webgl ? ['webgl'] : []), 'wasm'];
    return {
      ios,
      webgpu,
      webgl,
      wasm: true,
      order,
      label: order.map(x => ({ webgpu: 'WebGPU GPU', webgl: 'WebGL GPU', wasm: 'WASM CPU' }[x])).join(' → '),
      note: ios
        ? 'На iPhone ONNX Runtime использует WebGL, затем WASM. WebGPU Execution Provider для iOS в текущей матрице совместимости не заявлен.'
        : webgpu
          ? 'Сначала проверяется WebGPU, затем WebGL и WASM.'
          : webgl
            ? 'WebGPU недоступен для ONNX Runtime в этом браузере; используется WebGL, затем WASM.'
            : 'Доступен резервный режим WASM на CPU.'
    };
  }

  function backendOrder() {
    return getCapabilities().order;
  }

  function openDb() {
    if (!('indexedDB' in global)) return Promise.reject(new Error('IndexedDB недоступна в этом браузере.'));
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Не удалось открыть хранилище моделей.'));
    }).catch(error => { dbPromise = null; throw error; });
    return dbPromise;
  }

  async function dbRequest(mode, action, key, value) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      const req = action === 'get' ? store.get(key) : action === 'delete' ? store.delete(key) : store.put(value, key);
      let result;
      req.onsuccess = () => { result = req.result; };
      req.onerror = () => reject(req.error || new Error('Ошибка хранилища модели.'));
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error('Ошибка транзакции IndexedDB.'));
      tx.onabort = () => reject(tx.error || new Error('Сохранение модели отменено.'));
    });
  }

  async function getStatus() {
    try {
      const [parser, wrinkle] = await Promise.all([
        dbRequest('readonly', 'get', 'parser'),
        dbRequest('readonly', 'get', 'wrinkle')
      ]);
      const info = record => record && record.blob ? {
        name: record.name,
        bytes: record.blob.size,
        importedAt: record.importedAt || null
      } : null;
      return {
        installed: !!(parser && parser.blob && wrinkle && wrinkle.blob),
        parser: info(parser),
        wrinkle: info(wrinkle),
        title: MODEL_INFO.title,
        totalBytes: (parser && parser.blob ? parser.blob.size : 0) + (wrinkle && wrinkle.blob ? wrinkle.blob.size : 0),
        capabilities: getCapabilities()
      };
    } catch (error) {
      return { installed: false, parser: null, wrinkle: null, error: error.message, capabilities: getCapabilities() };
    }
  }

  async function importModel(file, kind) {
    if (!['parser', 'wrinkle'].includes(kind)) throw new Error('Не указан тип модели: face parsing или wrinkle U-Net.');
    if (!file || !/\.onnx$/i.test(file.name || '')) throw new Error('Нужен файл модели с расширением .onnx.');
    const expected = MODEL_INFO.components[kind].file;
    if (file.name !== expected) throw new Error(`Для этого поля выбери файл ${expected}. Не переименовывай ONNX-файлы после экспорта.`);
    const minimum = (kind === 'parser' ? 10 : 100) * 1024 * 1024;
    const maximum = (kind === 'parser' ? 120 : 400) * 1024 * 1024;
    if (file.size < minimum || file.size > maximum) {
      const range = kind === 'parser' ? '10–120 МБ' : '100–400 МБ';
      throw new Error(`Размер ${file.name} выглядит неверным. Для этой модели ожидается ${range}; повтори экспорт на Windows.`);
    }
    try { if (global.navigator.storage && global.navigator.storage.persist) await global.navigator.storage.persist(); } catch (_) {}
    try {
      if (global.navigator.storage && global.navigator.storage.estimate) {
        const estimate = await global.navigator.storage.estimate();
        if (Number.isFinite(estimate.quota) && Number.isFinite(estimate.usage)) {
          const available = estimate.quota - estimate.usage;
          if (available < file.size * 1.15) throw new Error(`Недостаточно свободного места в браузере: доступно около ${(available / 1048576).toFixed(0)} МБ, файл занимает ${(file.size / 1048576).toFixed(0)} МБ. Освободи место в хранилище iPhone и повтори импорт.`);
        }
      }
    } catch (error) {
      if (error && /Недостаточно свободного места/.test(error.message || '')) throw error;
    }
    const blob = file.slice(0, file.size, 'application/octet-stream');
    await dbRequest('readwrite', 'put', kind, {
      blob,
      name: file.name,
      size: file.size,
      importedAt: Date.now(),
      modelId: kind === 'parser' ? 'ffhq-face-parser-bisenet' : 'ffhq-wrinkle-unet'
    });
    await releaseCurrent();
    return getStatus();
  }

  async function releaseCurrent() {
    const previous = current;
    current = null;
    if (previous && previous.session && typeof previous.session.release === 'function') {
      try { await previous.session.release(); } catch (_) {}
    }
  }

  async function removeModels() {
    await releaseCurrent();
    await Promise.all([
      dbRequest('readwrite', 'delete', 'parser'),
      dbRequest('readwrite', 'delete', 'wrinkle'),
      dbRequest('readwrite', 'delete', 'ffhq-wrinkle-unet')
    ]);
    return getStatus();
  }

  function configureRuntime(ort) {
    try {
      ort.env.wasm.wasmPaths = ORT_BASE;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
    } catch (_) {}
    return ort;
  }

  function loadRuntime() {
    if (runtime && runtime.InferenceSession) return Promise.resolve(runtime);
    if (runtimePromise) return runtimePromise;
    if (global.ort && global.ort.InferenceSession) {
      runtime = configureRuntime(global.ort);
      return Promise.resolve(runtime);
    }
    runtimePromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = ORT_SCRIPT;
      script.async = true;
      script.onload = () => {
        if (!global.ort || !global.ort.InferenceSession) return reject(new Error('ONNX Runtime загрузился некорректно.'));
        runtime = configureRuntime(global.ort);
        resolve(runtime);
      };
      script.onerror = () => reject(new Error('Не удалось загрузить ONNX Runtime. При первом запуске нужен интернет; фотографии при этом никуда не отправляются.'));
      document.head.appendChild(script);
    }).catch(error => { runtimePromise = null; throw error; });
    return runtimePromise;
  }

  async function loadSession(kind, backend) {
    if (current && current.kind === kind && current.backend === backend) return current;
    await releaseCurrent(); // Only one large network remains resident to protect iPhone memory.
    const record = await dbRequest('readonly', 'get', kind);
    if (!record || !record.blob) throw new Error(kind === 'parser' ? 'Не установлена модель разметки лица (BiSeNet).' : 'Не установлена модель сегментации морщин (U-Net).');
    const ort = await loadRuntime();
    const bytes = new Uint8Array(await record.blob.arrayBuffer());
    const providers = backend === 'wasm' ? ['wasm'] : [backend, 'wasm'];
    const options = {
      graphOptimizationLevel: 'all',
      executionMode: 'sequential',
      enableMemPattern: false,
      executionProviders: providers
    };
    const session = await ort.InferenceSession.create(bytes, options);
    current = { kind, session, backend, ort };
    return current;
  }

  function resizedPixels(canvas) {
    const work = document.createElement('canvas');
    work.width = SIZE;
    work.height = SIZE;
    const ctx = work.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0, SIZE, SIZE);
    return ctx.getImageData(0, 0, SIZE, SIZE).data;
  }

  function makeTensor(rgba, keepMask) {
    const plane = SIZE * SIZE;
    const tensor = new Float32Array(3 * plane);
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    for (let i = 0; i < plane; i++) {
      const keep = !keepMask || keepMask[i];
      const r = keep ? rgba[i * 4] / 255 : 0;
      const g = keep ? rgba[i * 4 + 1] / 255 : 0;
      const b = keep ? rgba[i * 4 + 2] / 255 : 0;
      tensor[i] = (r - mean[0]) / std[0];
      tensor[plane + i] = (g - mean[1]) / std[1];
      tensor[2 * plane + i] = (b - mean[2]) / std[2];
    }
    return tensor;
  }

  function makeFaceMask(parserOutput) {
    const dims = parserOutput.dims || [];
    const data = parserOutput.data;
    if (!data || dims.length !== 4 || dims[0] !== 1 || dims[1] !== 19 || dims[2] !== SIZE || dims[3] !== SIZE) {
      throw new Error(`BiSeNet вернул неожиданную форму тензора (${dims.join('×')}). Ожидается 1×19×512×512.`);
    }
    const plane = SIZE * SIZE;
    const mask = new Uint8Array(plane);
    for (let i = 0; i < plane; i++) {
      let bestClass = 0;
      let best = -Infinity;
      for (let c = 0; c < 19; c++) {
        const value = Number(data[c * plane + i]);
        if (value > best) { best = value; bestClass = c; }
      }
      mask[i] = KEEP_FACE_LABELS.has(bestClass) && !EXCLUDED_FACE_LABELS.has(bestClass) ? 1 : 0;
    }
    let kept = 0;
    for (let i = 0; i < mask.length; i++) kept += mask[i];
    if (kept < plane * 0.12) throw new Error('BiSeNet выделил слишком маленькую область лица. Проверь, что фото анфас и без сильных теней.');
    return mask;
  }

  function sigmoidMask(logits) {
    const dims = logits.dims || [];
    const data = logits.data;
    if (!data || dims.length !== 4 || dims[0] !== 1 || dims[1] !== 1 || dims[2] !== SIZE || dims[3] !== SIZE) {
      throw new Error(`U-Net вернул неожиданную форму (${dims.join('×')}). Ожидается 1×1×512×512.`);
    }
    const probabilities = new Float32Array(SIZE * SIZE);
    for (let i = 0; i < probabilities.length; i++) {
      const x = Number(data[i]);
      probabilities[i] = x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
    }
    return probabilities;
  }

  function makeOverlay(canvas, probabilities, faceMask) {
    // Build a compact overlay directly at 320×320. This avoids an additional
    // 512×512 mask buffer and a second full-size canvas on memory-limited iPhones.
    const OUT = 320;
    const out = document.createElement('canvas');
    out.width = OUT;
    out.height = OUT;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Не удалось создать графический слой подсветки.');
    const image = ctx.createImageData(OUT, OUT);
    const sourceIndex = (x, y) => {
      const sx = Math.min(SIZE - 1, Math.max(0, Math.floor((x + 0.5) * SIZE / OUT)));
      const sy = Math.min(SIZE - 1, Math.max(0, Math.floor((y + 0.5) * SIZE / OUT)));
      return sy * SIZE + sx;
    };
    const markedAt = (x, y) => {
      if (x < 0 || y < 0 || x >= OUT || y >= OUT) return false;
      const i = sourceIndex(x, y);
      return !!faceMask[i] && probabilities[i] >= THRESHOLD;
    };

    for (let y = 0; y < OUT; y++) {
      for (let x = 0; x < OUT; x++) {
        const i = sourceIndex(x, y);
        if (!faceMask[i]) continue;
        const current = probabilities[i] >= THRESHOLD;
        const left = markedAt(x - 1, y);
        const right = markedAt(x + 1, y);
        const up = markedAt(x, y - 1);
        const down = markedAt(x, y + 1);
        const neighbor = left || right || up || down;
        const boundary = current && !(left && right && up && down);
        const at = (y * OUT + x) * 4;

        if (current) {
          if (boundary) {
            image.data[at] = 255;
            image.data[at + 1] = 255;
            image.data[at + 2] = 255;
            image.data[at + 3] = 245;
          } else {
            image.data[at] = 255;
            image.data[at + 1] = 0;
            image.data[at + 2] = 170;
            image.data[at + 3] = 220;
          }
        } else if (neighbor) {
          image.data[at] = 45;
          image.data[at + 1] = 12;
          image.data[at + 2] = 38;
          image.data[at + 3] = 225;
        }
      }
    }

    ctx.putImageData(image, 0, 0);
    return out.toDataURL('image/png');
  }

  function summarizeZones(probabilities, faceMask, zones, width, height) {
    const scaleX = SIZE / width;
    const scaleY = SIZE / height;
    const regions = {};
    for (const [name, rect] of Object.entries(zones || {})) {
      const x0 = Math.max(0, Math.floor(rect[0] * scaleX));
      const y0 = Math.max(0, Math.floor(rect[1] * scaleY));
      const x1 = Math.min(SIZE, Math.ceil((rect[0] + rect[2]) * scaleX));
      const y1 = Math.min(SIZE, Math.ceil((rect[1] + rect[3]) * scaleY));
      let positive = 0, sum = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = y * SIZE + x;
        if (!faceMask[i]) continue;
        const p = probabilities[i];
        if (!Number.isFinite(p)) continue;
        n++;
        sum += p;
        if (p >= THRESHOLD) positive++;
      }
      regions[name] = {
        segmentedPixelPct: n ? +(100 * positive / n).toFixed(3) : null,
        meanModelProbability: n ? +(sum / n).toFixed(4) : null,
        eligibleFacePixels: n
      };
    }
    let facePositive = 0, faceEligible = 0;
    for (let i = 0; i < faceMask.length; i++) {
      if (!faceMask[i]) continue;
      faceEligible++;
      if (probabilities[i] >= THRESHOLD) facePositive++;
    }
    return {
      regions,
      segmentedPixelPct: faceEligible ? +(100 * facePositive / faceEligible).toFixed(3) : null,
      eligibleFacePixels: faceEligible
    };
  }

  async function runModel(kind, tensor) {
    const failures = [];
    for (const backend of backendOrder()) {
      try {
        const loaded = await loadSession(kind, backend);
        const input = new loaded.ort.Tensor('float32', tensor, [1, 3, SIZE, SIZE]);
        const feeds = { [loaded.session.inputNames[0]]: input };
        const results = await loaded.session.run(feeds);
        const output = results[loaded.session.outputNames[0]];
        if (!output || !output.data) throw new Error('Сессия не вернула выходной тензор.');
        return { output, backend, fallbackNotes: failures };
      } catch (error) {
        const detail = error && error.message ? error.message : String(error);
        failures.push(`${backend}: ${detail.slice(0, 220)}`);
        await releaseCurrent();
      }
    }
    throw new Error(`Модель ${kind} не запустилась ни на одном доступном ускорителе. ${failures.join(' | ')}`);
  }

  function backendName(value) {
    return ({ webgpu: 'WebGPU GPU', webgl: 'WebGL GPU', wasm: 'WASM CPU' })[value] || String(value || 'unknown');
  }

  async function analyse(canvas, zones) {
    if (inferenceLock) throw new Error('Нейросеть уже анализирует снимок. Дождись завершения текущего анализа.');
    inferenceLock = true;
    const started = performance.now();
    let parserMs = 0, wrinkleMs = 0;
    try {
      const status = await getStatus();
      if (!status.installed) throw new Error('Для полноценной модели нужны оба ONNX-файла: BiSeNet face parsing и FFHQ-Wrinkle U-Net.');
      const rgba = resizedPixels(canvas);

      const parserStart = performance.now();
      const parserRun = await runModel('parser', makeTensor(rgba, null));
      const faceMask = makeFaceMask(parserRun.output);
      // BiSeNet returns a large 19×512×512 tensor. Drop its JS reference
      // before allocating the much larger U-Net session on memory-limited iPhones.
      parserRun.output = null;
      parserMs = performance.now() - parserStart;
      await releaseCurrent(); // Drop BiSeNet before allocating the larger U-Net.

      const wrinkleStart = performance.now();
      const wrinkleRun = await runModel('wrinkle', makeTensor(rgba, faceMask));
      const probabilities = sigmoidMask(wrinkleRun.output);
      wrinkleRun.output = null;
      wrinkleMs = performance.now() - wrinkleStart;
      const summary = summarizeZones(probabilities, faceMask, zones, canvas.width, canvas.height);
      const capabilities = getCapabilities();
      const backendLabel = `BiSeNet: ${backendName(parserRun.backend)} · U-Net: ${backendName(wrinkleRun.backend)}; ${capabilities.ios ? 'iPhone: WebGL/WASM' : 'автовыбор GPU/CPU'}`;
      const fallbackNotes = [
        ...parserRun.fallbackNotes.map(x => `BiSeNet ${x}`),
        ...wrinkleRun.fallbackNotes.map(x => `U-Net ${x}`)
      ];
      const result = {
        ready: true,
        modelId: MODEL_INFO.id,
        modelTitle: MODEL_INFO.title,
        modelLicense: MODEL_INFO.license,
        parserBackend: parserRun.backend,
        wrinkleBackend: wrinkleRun.backend,
        backendLabel,
        backendPlan: capabilities.label,
        fallbackNotes,
        threshold: THRESHOLD,
        validationIoU: MODEL_INFO.validationIoU,
        inferenceMs: Math.round(performance.now() - started),
        parserMs: Math.round(parserMs),
        wrinkleMs: Math.round(wrinkleMs),
        ...summary,
        overlayUrl: makeOverlay(canvas, probabilities, faceMask),
        note: 'Исследовательская модель сегментирует пиксели, похожие на морщины, внутри маски лица. Процент — доля пикселей маски в прямоугольной зоне, а не количество или глубина морщин. Модель не классифицирует тип морщины и не является медицинским измерением.'
      };
      await releaseCurrent();
      return result;
    } finally {
      await releaseCurrent();
      inferenceLock = false;
    }
  }

  global.SkinAI = Object.freeze({ getStatus, getCapabilities, importModel, removeModels, analyse, modelInfo: MODEL_INFO });
})(window);
