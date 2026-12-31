import * as THREE from 'three';
import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4ArrayBufferTarget } from 'mp4-muxer';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmArrayBufferTarget } from 'webm-muxer';
import { vertexShader, fragmentShader } from '../shaders';
import {
  EncoderCapability,
  RenderProgress,
  RenderResult,
  ThemeType,
  YOUTUBE_RESOLUTIONS,
  YouTubeExportOptions,
  YouTubeQualityTier,
  YouTubeResolutionPreset,
} from '../types';
import {
  OfflineAudioBands,
  OfflineFFTAnalyzer,
  buildDownloadFileName,
} from './audioAnalysis';

const AUDIO_CHUNK_FRAMES = 4096;
const TARGET_SAMPLE_RATE = 48000;

/**
 * Returns YouTube-recommended video bitrate (bps) for resolution/fps/quality.
 */
export function getRecommendedBitrate(
  resolution: YouTubeResolutionPreset,
  fps: 30 | 60,
  quality: YouTubeQualityTier
): number {
  const baseTable: Record<YouTubeResolutionPreset, Record<30 | 60, number>> = {
    '720p': { 30: 5_000_000, 60: 7_500_000 },
    '1080p': { 30: 8_000_000, 60: 12_000_000 },
    shorts: { 30: 8_000_000, 60: 12_000_000 },
    '4k': { 30: 35_000_000, 60: 50_000_000 },
  };

  const multiplier: Record<YouTubeQualityTier, number> = {
    standard: 0.7,
    high: 1.0,
    ultra: 1.45,
  };

  return Math.round(baseTable[resolution][fps] * multiplier[quality]);
}

/**
 * Estimates output file size in bytes (video + 192kbps audio + ~2% container overhead).
 */
export function estimateFileSizeBytes(
  durationSec: number,
  resolution: YouTubeResolutionPreset,
  fps: 30 | 60,
  quality: YouTubeQualityTier
): number {
  const videoBps = getRecommendedBitrate(resolution, fps, quality);
  const audioBps = 192_000;
  return Math.round(((videoBps + audioBps) / 8) * Math.max(0, durationSec) * 1.02);
}

function getAvcCandidates(width: number, height: number, fps: 30 | 60): string[] {
  const maxDim = Math.max(width, height);
  if (maxDim >= 3840) {
    return fps === 60
      ? ['avc1.640034', 'avc1.640033', 'avc1.4d0034', 'avc1.4d0033']
      : ['avc1.640033', 'avc1.640032', 'avc1.4d0033', 'avc1.42e033'];
  }
  if (maxDim >= 1920) {
    return fps === 60
      ? ['avc1.64002a', 'avc1.640032', 'avc1.4d002a', 'avc1.42e02a']
      : ['avc1.640028', 'avc1.64002a', 'avc1.4d0028', 'avc1.42e028'];
  }
  return fps === 60
    ? ['avc1.640020', 'avc1.640028', 'avc1.4d0020', 'avc1.420020']
    : ['avc1.64001f', 'avc1.640020', 'avc1.4d001f', 'avc1.42001f'];
}

/**
 * Probes the current browser for the best YouTube-compatible encoding pipeline.
 * Prefers WebCodecs MP4 (H.264 + AAC), falls back to WebCodecs WebM (VP9/VP8 + Opus),
 * and finally falls back to real-time MediaRecorder.
 */
export async function detectBestYouTubeEncoder(
  width: number,
  height: number,
  fps: 30 | 60,
  videoBitrate: number
): Promise<EncoderCapability> {
  const hasWebCodecs =
    typeof window !== 'undefined' &&
    typeof window.VideoEncoder === 'function' &&
    typeof window.AudioEncoder === 'function' &&
    typeof window.VideoFrame === 'function' &&
    typeof window.AudioData === 'function';

  if (hasWebCodecs) {
    const accelModes: HardwareAcceleration[] = ['prefer-hardware', 'no-preference', 'prefer-software'];

    // 1. Try MP4 (H.264 + AAC) — YouTube gold standard
    let aacBitrate: number | null = null;
    for (const candidateBitrate of [192_000, 128_000]) {
      try {
        const audioRes = await AudioEncoder.isConfigSupported({
          codec: 'mp4a.40.2',
          sampleRate: TARGET_SAMPLE_RATE,
          numberOfChannels: 2,
          bitrate: candidateBitrate,
        });
        if (audioRes.supported) {
          aacBitrate = candidateBitrate;
          break;
        }
      } catch {
        // Codec unsupported in this runtime
      }
    }

    if (aacBitrate !== null) {
      const avcCandidates = getAvcCandidates(width, height, fps);
      for (const accel of accelModes) {
        for (const codec of avcCandidates) {
          try {
            const vidRes = await VideoEncoder.isConfigSupported({
              codec,
              width,
              height,
              bitrate: videoBitrate,
              framerate: fps,
              hardwareAcceleration: accel,
              avc: { format: 'avc' },
            });
            if (vidRes.supported) {
              return {
                mode: 'webcodecs-mp4',
                container: 'mp4',
                extension: 'mp4',
                mimeType: 'video/mp4',
                videoCodec: codec,
                audioCodec: 'mp4a.40.2',
                hardwareAcceleration: accel,
                audioBitrate: aacBitrate,
                label: 'MP4 · H.264 + AAC',
                youtubeCompatible: true,
                isOfflineFastRender: true,
              };
            }
          } catch {
            // Try next candidate
          }
        }
      }
    }

    // 2. Try WebM (VP9 / VP8 + Opus) — officially accepted by YouTube
    let opusBitrate: number | null = null;
    for (const candidateBitrate of [192_000, 128_000]) {
      try {
        const audioRes = await AudioEncoder.isConfigSupported({
          codec: 'opus',
          sampleRate: TARGET_SAMPLE_RATE,
          numberOfChannels: 2,
          bitrate: candidateBitrate,
        });
        if (audioRes.supported) {
          opusBitrate = candidateBitrate;
          break;
        }
      } catch {
        // Codec unsupported
      }
    }

    if (opusBitrate !== null) {
      const webmCandidates = ['vp09.00.41.08', 'vp09.00.31.08', 'vp09.00.10.08', 'vp8'];
      for (const accel of accelModes) {
        for (const codec of webmCandidates) {
          try {
            const vidRes = await VideoEncoder.isConfigSupported({
              codec,
              width,
              height,
              bitrate: videoBitrate,
              framerate: fps,
              hardwareAcceleration: accel,
            });
            if (vidRes.supported) {
              const shortName = codec.startsWith('vp09') ? 'VP9' : 'VP8';
              return {
                mode: 'webcodecs-webm',
                container: 'webm',
                extension: 'webm',
                mimeType: 'video/webm',
                videoCodec: codec,
                audioCodec: 'opus',
                hardwareAcceleration: accel,
                audioBitrate: opusBitrate,
                label: `WEBM · ${shortName} + Opus`,
                youtubeCompatible: true,
                isOfflineFastRender: true,
              };
            }
          } catch {
            // Try next candidate
          }
        }
      }
    }
  }

  // 3. Fallback: real-time MediaRecorder (still rendered at exact YouTube resolution)
  const fallbackMimeTypes = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const chosenMime =
    fallbackMimeTypes.find((type) => {
      try {
        return typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type);
      } catch {
        return false;
      }
    }) || 'video/webm';

  const isMp4 = chosenMime.includes('mp4');
  return {
    mode: 'mediarecorder',
    container: isMp4 ? 'mp4' : 'webm',
    extension: isMp4 ? 'mp4' : 'webm',
    mimeType: chosenMime,
    videoCodec: isMp4 ? 'avc1' : 'vp9',
    audioCodec: isMp4 ? 'aac' : 'opus',
    hardwareAcceleration: 'no-preference',
    audioBitrate: 192_000,
    label: `${isMp4 ? 'MP4' : 'WEBM'} · Live Recorder Fallback`,
    youtubeCompatible: true,
    isOfflineFastRender: false,
  };
}

interface ShaderEngine {
  canvas: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  material: THREE.ShaderMaterial;
  geometry: THREE.PlaneGeometry;
  renderFrame: (timeSec: number, bands: OfflineAudioBands, theme: ThemeType) => void;
  dispose: () => void;
}

function createOffscreenShaderEngine(width: number, height: number): ShaderEngine {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);

  const uniforms = {
    uTime: { value: 0 },
    uResolution: { value: new THREE.Vector2(width, height) },
    uBass: { value: 0 },
    uMid: { value: 0 },
    uHigh: { value: 0 },
    uVolume: { value: 0 },
    uTheme: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms,
  });

  const geometry = new THREE.PlaneGeometry(2, 2);
  const plane = new THREE.Mesh(geometry, material);
  scene.add(plane);

  return {
    canvas,
    renderer,
    scene,
    camera,
    material,
    geometry,
    renderFrame(timeSec: number, bands: OfflineAudioBands, theme: ThemeType) {
      uniforms.uTime.value = timeSec;
      uniforms.uBass.value = bands.bass / 255.0;
      uniforms.uMid.value = bands.mid / 255.0;
      uniforms.uHigh.value = bands.high / 255.0;
      uniforms.uVolume.value = bands.volume / 255.0;
      uniforms.uTheme.value = theme;
      renderer.render(scene, camera);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      renderer.dispose();
    },
  };
}

function getThemeAccentHex(theme: ThemeType): { primary: string; secondary: string; glow: string } {
  if (theme === ThemeType.ORGANIC_FLUID) {
    return { primary: '#00ffd5', secondary: '#3b82f6', glow: 'rgba(0, 255, 213, 0.7)' };
  }
  if (theme === ThemeType.GEOMETRIC_FRACTAL) {
    return { primary: '#ffd24d', secondary: '#ff7b00', glow: 'rgba(255, 210, 77, 0.7)' };
  }
  return { primary: '#00ffff', secondary: '#ff00ff', glow: 'rgba(0, 255, 255, 0.75)' };
}

/**
 * Composites the WebGL shader output and optional YouTube-ready HUD overlays
 * onto the 2D target canvas.
 */
function compositeFrameTo2D(
  ctx: CanvasRenderingContext2D,
  webglCanvas: HTMLCanvasElement,
  width: number,
  height: number,
  bands: OfflineAudioBands,
  options: YouTubeExportOptions,
  progressRatio: number
): void {
  const s = Math.min(width, height) / 1080;
  const accent = getThemeAccentHex(options.theme);
  const normBass = Math.min(1.5, bands.bass / 255);
  const normVol = Math.min(1.5, bands.volume / 255);

  ctx.save();
  ctx.clearRect(0, 0, width, height);

  // Subtle bass zoom-punch on heavy hits
  const punchScale = 1 + Math.max(0, normBass - 0.55) * 0.035;
  if (punchScale > 1.001) {
    ctx.translate(width / 2, height / 2);
    ctx.scale(punchScale, punchScale);
    ctx.drawImage(webglCanvas, -width / 2, -height / 2, width, height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  } else {
    ctx.drawImage(webglCanvas, 0, 0, width, height);
  }

  // Soft cinematic radial vignette so foreground text & spectrum pop cleanly
  const grad = ctx.createRadialGradient(
    width / 2,
    height / 2,
    Math.min(width, height) * 0.25,
    width / 2,
    height / 2,
    Math.max(width, height) * 0.72
  );
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.62)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle scanline overlay (light alpha so H.264/VP9 compression stays sharp)
  if (options.showScanlines) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
    const step = Math.max(2, Math.round(4 * s));
    const lineH = Math.max(1, Math.round(1.5 * s));
    for (let y = 0; y < height; y += step) {
      ctx.fillRect(0, y, width, lineH);
    }
  }

  // Heavy bass flash (tasteful, never full whiteout)
  if (normBass > 0.85) {
    const flashAlpha = Math.min(0.18, (normBass - 0.85) * 0.28);
    ctx.fillStyle = `rgba(255, 255, 255, ${flashAlpha.toFixed(3)})`;
    ctx.fillRect(0, 0, width, height);
  }

  // Watermark top-right
  if (options.showWatermark) {
    ctx.save();
    ctx.font = `700 ${Math.round(24 * s)}px "Share Tech Mono", monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
    ctx.shadowColor = accent.glow;
    ctx.shadowBlur = 10 * s;
    ctx.fillText('BRZI ARZI //', width - 48 * s, 40 * s);
    ctx.restore();
  }

  // Reactive Frequency Spectrum Bar Overlay
  if (options.showSpectrum) {
    const isPortrait = height > width;
    const barCount = isPortrait ? 44 : 64;
    const marginX = isPortrait ? width * 0.08 : width * 0.06;
    const usableW = width - marginX * 2;
    const barSlot = usableW / barCount;
    const barW = Math.max(2, barSlot * 0.66);
    const maxBarH = (isPortrait ? 200 : 190) * s;
    const baseY = height - (options.showProgressBar ? 42 * s : 28 * s);

    // Use first ~60% of FFT bins (where musical energy lives)
    const usableBins = Math.floor(bands.bins.length * 0.6);

    const barGrad = ctx.createLinearGradient(0, baseY - maxBarH, 0, baseY);
    barGrad.addColorStop(0, accent.secondary);
    barGrad.addColorStop(0.55, accent.primary);
    barGrad.addColorStop(1, 'rgba(255,255,255,0.9)');

    ctx.save();
    ctx.fillStyle = barGrad;
    ctx.shadowColor = accent.glow;
    ctx.shadowBlur = 8 * s;

    for (let i = 0; i < barCount; i++) {
      // Symmetrical center-out distribution for balanced YouTube visualizer look
      const distFromCenter = Math.abs(i - (barCount - 1) / 2) / ((barCount - 1) / 2);
      const binIndex = Math.min(
        usableBins - 1,
        Math.floor(Math.pow(distFromCenter, 1.35) * (usableBins - 1))
      );
      const rawVal = bands.bins[binIndex] / 255;
      const barH = Math.max(4 * s, Math.pow(rawVal, 1.15) * maxBarH * (0.85 + normVol * 0.25));
      const x = marginX + i * barSlot + (barSlot - barW) / 2;
      ctx.fillRect(x, baseY - barH, barW, barH);
    }
    ctx.restore();
  }

  // Track Title & Artist with chromatic glitch jitter on bass hits
  if (options.showTitle && (options.title.trim() || options.artist.trim())) {
    const isPortrait = height > width;
    const titleText = options.title.trim().toUpperCase();
    const artistText = options.artist.trim().toUpperCase();
    const centerX = width / 2;
    const baseY = options.showSpectrum
      ? height - (isPortrait ? 310 : 280) * s
      : height - (isPortrait ? 180 : 140) * s;

    const titleSize = Math.round((isPortrait ? 58 : 74) * s);
    const artistSize = Math.round((isPortrait ? 26 : 30) * s);
    const glitchOffset = normBass > 0.72 ? (normBass - 0.72) * 14 * s : 1.5 * s;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    if (titleText) {
      ctx.font = `900 ${titleSize}px "Share Tech Mono", monospace`;
      const maxWidth = width * 0.86;

      // Chromatic aberration layers
      ctx.fillStyle = 'rgba(255, 0, 80, 0.65)';
      ctx.fillText(titleText, centerX - glitchOffset, baseY, maxWidth);
      ctx.fillStyle = 'rgba(0, 255, 255, 0.65)';
      ctx.fillText(titleText, centerX + glitchOffset, baseY, maxWidth);

      // Core white crisp text
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = 18 * s;
      ctx.fillText(titleText, centerX, baseY, maxWidth);
    }

    if (artistText) {
      ctx.font = `700 ${artistSize}px "Share Tech Mono", monospace`;
      ctx.fillStyle = accent.primary;
      ctx.shadowColor = accent.glow;
      ctx.shadowBlur = 12 * s;
      ctx.fillText(artistText, centerX, baseY + artistSize * 1.45, width * 0.84);
    }
    ctx.restore();
  }

  // Bottom glowing progress bar
  if (options.showProgressBar) {
    const barH = Math.max(4, Math.round(6 * s));
    const y = height - barH;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.fillRect(0, y, width, barH);

    const pGrad = ctx.createLinearGradient(0, y, width * Math.max(0.01, progressRatio), y);
    pGrad.addColorStop(0, accent.secondary);
    pGrad.addColorStop(1, accent.primary);
    ctx.fillStyle = pGrad;
    ctx.fillRect(0, y, width * Math.max(0, Math.min(1, progressRatio)), barH);
  }

  ctx.restore();
}

/**
 * Renders a single live preview frame onto a target preview canvas element
 * using the exact same shader and overlay compositor used for final export.
 */
export function renderPreviewFrame(
  previewCanvas: HTMLCanvasElement,
  audioBuffer: AudioBuffer | null,
  options: YouTubeExportOptions,
  sampleTimeSec: number
): void {
  const res = YOUTUBE_RESOLUTIONS[options.resolution];
  // Use scaled preview dimensions (max 640px wide/tall) for instant UI responsiveness
  const scaleFactor = Math.min(1, 640 / Math.max(res.width, res.height));
  const w = Math.max(2, Math.round((res.width * scaleFactor) / 2) * 2);
  const h = Math.max(2, Math.round((res.height * scaleFactor) / 2) * 2);

  if (previewCanvas.width !== w || previewCanvas.height !== h) {
    previewCanvas.width = w;
    previewCanvas.height = h;
  }

  const ctx = previewCanvas.getContext('2d');
  if (!ctx) return;

  const engine = createOffscreenShaderEngine(w, h);
  try {
    let bands: OfflineAudioBands;
    if (audioBuffer) {
      const analyzer = new OfflineFFTAnalyzer(audioBuffer);
      // Warm up a few frames so smoothing matches live playback feel
      const warmStep = 1 / 60;
      const startWarm = Math.max(0, sampleTimeSec - 0.15);
      bands = analyzer.analyzeAtTime(
        startWarm,
        options.bassSensitivity,
        options.midSensitivity,
        options.highSensitivity
      );
      for (let t = startWarm + warmStep; t <= sampleTimeSec; t += warmStep) {
        bands = analyzer.analyzeAtTime(
          t,
          options.bassSensitivity,
          options.midSensitivity,
          options.highSensitivity
        );
      }
    } else {
      const fakeBins = new Uint8Array(512);
      for (let i = 0; i < 512; i++) {
        fakeBins[i] = Math.round(90 + 110 * Math.sin(i * 0.1 + sampleTimeSec * 2) * Math.exp(-i / 220));
      }
      bands = { bass: 150, mid: 120, high: 95, volume: 122, bins: fakeBins };
    }

    const totalDur = Math.max(0.1, options.endTime - options.startTime);
    const ratio = Math.max(0, Math.min(1, (sampleTimeSec - options.startTime) / totalDur));

    engine.renderFrame(sampleTimeSec, bands, options.theme);
    compositeFrameTo2D(ctx, engine.canvas, w, h, bands, options, ratio);
  } finally {
    engine.dispose();
  }
}

function waitForQueueRoom(encoder: VideoEncoder | AudioEncoder, maxQueueSize: number): Promise<void> {
  if (encoder.encodeQueueSize <= maxQueueSize) return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => {
      if (encoder.state === 'closed' || encoder.encodeQueueSize <= Math.floor(maxQueueSize / 2)) {
        resolve();
        return;
      }
      setTimeout(check, 4);
    };
    setTimeout(check, 4);
  });
}

function yieldToUI(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new DOMException('Render cancelled by user.', 'AbortError');
  }
}

/**
 * Full offline YouTube video renderer.
 * Decodes audio → runs deterministic FFT → renders Three.js GLSL shader + overlays →
 * encodes H.264/AAC MP4 (or VP9/Opus WebM) → returns downloadable Blob + metadata.
 */
export async function renderYouTubeVideo(
  audioBuffer: AudioBuffer,
  options: YouTubeExportOptions,
  encoderCap: EncoderCapability,
  signal: AbortSignal,
  onProgress: (progress: RenderProgress) => void,
  previewCanvas?: HTMLCanvasElement | null
): Promise<RenderResult> {
  const res = YOUTUBE_RESOLUTIONS[options.resolution];
  const width = res.width;
  const height = res.height;
  const fps = options.fps;
  const videoBitrate = getRecommendedBitrate(options.resolution, fps, options.quality);

  const startSec = Math.max(0, Math.min(options.startTime, audioBuffer.duration - 0.1));
  const endSec = Math.max(startSec + 0.1, Math.min(options.endTime, audioBuffer.duration));
  const durationSec = endSec - startSec;
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));

  const renderStartWall = performance.now();

  if (encoderCap.mode === 'mediarecorder') {
    return renderWithMediaRecorderFallback(
      audioBuffer,
      options,
      encoderCap,
      startSec,
      durationSec,
      width,
      height,
      fps,
      videoBitrate,
      renderStartWall,
      signal,
      onProgress,
      previewCanvas
    );
  }

  onProgress({
    phase: 'preparing',
    progress: 0.02,
    currentFrame: 0,
    totalFrames,
    currentTimeSec: 0,
    totalDurationSec: durationSec,
    elapsedSec: 0,
    etaSec: null,
    speedMultiplier: 0,
    statusText: `Initializing ${encoderCap.label} encoder (${width}×${height} @ ${fps}fps)...`,
  });

  // Create WebGL shader engine & 2D compositor canvas at exact target YouTube resolution
  const shaderEngine = createOffscreenShaderEngine(width, height);
  const compCanvas = document.createElement('canvas');
  compCanvas.width = width;
  compCanvas.height = height;
  const compCtx = compCanvas.getContext('2d', { alpha: false });
  if (!compCtx) {
    shaderEngine.dispose();
    throw new Error('Could not initialize 2D compositing canvas.');
  }

  const analyzer = new OfflineFFTAnalyzer(audioBuffer);
  const isMp4 = encoderCap.mode === 'webcodecs-mp4';

  const mp4Target = isMp4 ? new Mp4ArrayBufferTarget() : null;
  const webmTarget = !isMp4 ? new WebmArrayBufferTarget() : null;

  const mp4Muxer = isMp4
    ? new Mp4Muxer({
        target: mp4Target!,
        video: { codec: 'avc', width, height },
        audio: { codec: 'aac', numberOfChannels: 2, sampleRate: TARGET_SAMPLE_RATE },
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset',
      })
    : null;

  const webmMuxer = !isMp4
    ? new WebmMuxer({
        target: webmTarget!,
        video: {
          codec: encoderCap.videoCodec.startsWith('vp09') ? 'V_VP9' : 'V_VP8',
          width,
          height,
          frameRate: fps,
        },
        audio: { codec: 'A_OPUS', numberOfChannels: 2, sampleRate: TARGET_SAMPLE_RATE },
        firstTimestampBehavior: 'offset',
      })
    : null;

  let encoderError: Error | null = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (mp4Muxer) mp4Muxer.addVideoChunk(chunk, meta);
      else if (webmMuxer) webmMuxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => {
      if (mp4Muxer) mp4Muxer.addAudioChunk(chunk, meta);
      else if (webmMuxer) webmMuxer.addAudioChunk(chunk, meta);
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  try {
    const videoConfig: VideoEncoderConfig = {
      codec: encoderCap.videoCodec,
      width,
      height,
      bitrate: videoBitrate,
      framerate: fps,
      hardwareAcceleration: encoderCap.hardwareAcceleration,
      ...(isMp4 ? { avc: { format: 'avc' as const } } : {}),
    };
    videoEncoder.configure(videoConfig);

    audioEncoder.configure({
      codec: encoderCap.audioCodec,
      sampleRate: TARGET_SAMPLE_RATE,
      numberOfChannels: 2,
      bitrate: encoderCap.audioBitrate,
    });

    // STEP 1: Encode audio track offline (super fast — usually < 1 second)
    const startSample = Math.floor(startSec * TARGET_SAMPLE_RATE);
    const endSample = Math.min(audioBuffer.length, Math.floor(endSec * TARGET_SAMPLE_RATE));
    const totalAudioSamples = Math.max(1, endSample - startSample);
    const leftChannel = audioBuffer.getChannelData(0);
    const rightChannel =
      audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : leftChannel;

    let audioOffset = 0;
    while (audioOffset < totalAudioSamples) {
      throwIfAborted(signal);
      if (encoderError) throw encoderError;

      const chunkLen = Math.min(AUDIO_CHUNK_FRAMES, totalAudioSamples - audioOffset);
      const planar = new Float32Array(chunkLen * 2);
      planar.set(leftChannel.subarray(startSample + audioOffset, startSample + audioOffset + chunkLen), 0);
      planar.set(
        rightChannel.subarray(startSample + audioOffset, startSample + audioOffset + chunkLen),
        chunkLen
      );

      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: TARGET_SAMPLE_RATE,
        numberOfFrames: chunkLen,
        numberOfChannels: 2,
        timestamp: Math.round((audioOffset / TARGET_SAMPLE_RATE) * 1_000_000),
        data: planar,
      });

      audioEncoder.encode(audioData);
      audioData.close();

      audioOffset += chunkLen;
      if (audioEncoder.encodeQueueSize > 16) {
        await waitForQueueRoom(audioEncoder, 16);
      }

      if (audioOffset % (AUDIO_CHUNK_FRAMES * 12) === 0 || audioOffset >= totalAudioSamples) {
        const audioPct = audioOffset / totalAudioSamples;
        onProgress({
          phase: 'encoding-audio',
          progress: 0.03 + audioPct * 0.1,
          currentFrame: 0,
          totalFrames,
          currentTimeSec: 0,
          totalDurationSec: durationSec,
          elapsedSec: (performance.now() - renderStartWall) / 1000,
          etaSec: null,
          speedMultiplier: 0,
          statusText: `Encoding stereo audio (${Math.round(audioPct * 100)}%)...`,
        });
        await yieldToUI();
      }
    }

    await audioEncoder.flush();
    if (encoderError) throw encoderError;

    // STEP 2: Render & encode video frames deterministically
    const previewCtx = previewCanvas?.getContext('2d') || null;
    const frameDurationUs = Math.round(1_000_000 / fps);
    const keyFrameInterval = fps * 2; // YouTube recommended 2s GOP
    let lastUiUpdate = performance.now();
    let lastPreviewUpdate = 0;
    const videoStartWall = performance.now();

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      throwIfAborted(signal);
      if (encoderError) throw encoderError;

      const relTimeSec = frameIdx / fps;
      const absTimeSec = startSec + relTimeSec;
      const progressRatio = frameIdx / Math.max(1, totalFrames - 1);

      // Compute exact FFT spectrum for this timestamp
      const bands = analyzer.analyzeAtTime(
        absTimeSec,
        options.bassSensitivity,
        options.midSensitivity,
        options.highSensitivity
      );

      // Render WebGL shader frame & composite overlays
      shaderEngine.renderFrame(absTimeSec, bands, options.theme);
      compositeFrameTo2D(compCtx, shaderEngine.canvas, width, height, bands, options, progressRatio);

      // Update live preview canvas smoothly (~10fps to keep encoding ultra fast)
      const now = performance.now();
      if (previewCanvas && previewCtx && now - lastPreviewUpdate >= 100) {
        const pScale = Math.min(1, 640 / Math.max(width, height));
        const targetPreviewW = Math.max(2, Math.round((width * pScale) / 2) * 2);
        const targetPreviewH = Math.max(2, Math.round((height * pScale) / 2) * 2);
        if (previewCanvas.width !== targetPreviewW || previewCanvas.height !== targetPreviewH) {
          previewCanvas.width = targetPreviewW;
          previewCanvas.height = targetPreviewH;
        }
        previewCtx.drawImage(compCanvas, 0, 0, targetPreviewW, targetPreviewH);
        lastPreviewUpdate = now;
      }

      // Push VideoFrame into WebCodecs VideoEncoder
      const videoFrame = new VideoFrame(compCanvas, {
        timestamp: Math.round(relTimeSec * 1_000_000),
        duration: frameDurationUs,
      });

      const isKeyFrame = frameIdx % keyFrameInterval === 0;
      videoEncoder.encode(videoFrame, { keyFrame: isKeyFrame });
      videoFrame.close();

      // Backpressure + keep UI responsive
      if (videoEncoder.encodeQueueSize > 8) {
        await waitForQueueRoom(videoEncoder, 8);
      }

      if (now - lastUiUpdate >= 60 || frameIdx === totalFrames - 1) {
        const videoElapsed = Math.max(0.05, (now - videoStartWall) / 1000);
        const totalElapsed = (now - renderStartWall) / 1000;
        const doneRatio = (frameIdx + 1) / totalFrames;
        const speedMultiplier = (relTimeSec + 1 / fps) / videoElapsed;
        const etaSec = doneRatio > 0.01 ? (videoElapsed / doneRatio) * (1 - doneRatio) : null;

        onProgress({
          phase: 'rendering-video',
          progress: 0.13 + doneRatio * 0.82,
          currentFrame: frameIdx + 1,
          totalFrames,
          currentTimeSec: relTimeSec,
          totalDurationSec: durationSec,
          elapsedSec: totalElapsed,
          etaSec,
          speedMultiplier,
          statusText: `Rendering frame ${frameIdx + 1} / ${totalFrames} (${width}×${height})`,
        });

        lastUiUpdate = now;
        await yieldToUI();
      }
    }

    // STEP 3: Flush & Finalize container
    onProgress({
      phase: 'finalizing',
      progress: 0.96,
      currentFrame: totalFrames,
      totalFrames,
      currentTimeSec: durationSec,
      totalDurationSec: durationSec,
      elapsedSec: (performance.now() - renderStartWall) / 1000,
      etaSec: 1,
      speedMultiplier: 0,
      statusText: `Finalizing YouTube-ready ${encoderCap.extension.toUpperCase()} container...`,
    });

    await videoEncoder.flush();
    if (encoderError) throw encoderError;

    let finalBuffer: ArrayBuffer;
    if (mp4Muxer && mp4Target) {
      mp4Muxer.finalize();
      finalBuffer = mp4Target.buffer;
    } else if (webmMuxer && webmTarget) {
      webmMuxer.finalize();
      finalBuffer = webmTarget.buffer;
    } else {
      throw new Error('Muxer was not initialized.');
    }

    const blob = new Blob([finalBuffer], { type: encoderCap.mimeType });
    const url = URL.createObjectURL(blob);
    const fileName = buildDownloadFileName(options.title, width, height, fps, encoderCap.extension);

    return {
      blob,
      url,
      fileName,
      extension: encoderCap.extension,
      mimeType: encoderCap.mimeType,
      sizeBytes: blob.size,
      width,
      height,
      fps,
      durationSec,
      encoderLabel: encoderCap.label,
      renderElapsedSec: (performance.now() - renderStartWall) / 1000,
    };
  } finally {
    if (videoEncoder.state !== 'closed') videoEncoder.close();
    if (audioEncoder.state !== 'closed') audioEncoder.close();
    shaderEngine.dispose();
  }
}

/**
 * Fallback real-time MediaRecorder exporter if WebCodecs is unavailable in a browser.
 */
async function renderWithMediaRecorderFallback(
  audioBuffer: AudioBuffer,
  options: YouTubeExportOptions,
  encoderCap: EncoderCapability,
  startSec: number,
  durationSec: number,
  width: number,
  height: number,
  fps: 30 | 60,
  videoBitrate: number,
  renderStartWall: number,
  signal: AbortSignal,
  onProgress: (progress: RenderProgress) => void,
  previewCanvas?: HTMLCanvasElement | null
): Promise<RenderResult> {
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));
  const shaderEngine = createOffscreenShaderEngine(width, height);
  const compCanvas = document.createElement('canvas');
  compCanvas.width = width;
  compCanvas.height = height;
  const compCtx = compCanvas.getContext('2d', { alpha: false });
  if (!compCtx) {
    shaderEngine.dispose();
    throw new Error('Could not initialize 2D canvas for fallback renderer.');
  }

  const analyzer = new OfflineFFTAnalyzer(audioBuffer);
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
  const dest = ctx.createMediaStreamDestination();
  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(dest);

  const canvasStream = compCanvas.captureStream(fps);
  const combined = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(combined, {
    mimeType: encoderCap.mimeType,
    videoBitsPerSecond: videoBitrate,
    audioBitsPerSecond: encoderCap.audioBitrate,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  const previewCtx = previewCanvas?.getContext('2d') || null;
  let rafId = 0;

  return new Promise<RenderResult>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      cancelAnimationFrame(rafId);
      try {
        source.stop();
      } catch {
        // already stopped
      }
      ctx.close().catch(() => undefined);
      canvasStream.getTracks().forEach((t) => t.stop());
      shaderEngine.dispose();
    };

    const abortHandler = () => {
      if (settled) return;
      settled = true;
      if (recorder.state !== 'inactive') recorder.stop();
      cleanup();
      reject(new DOMException('Render cancelled by user.', 'AbortError'));
    };

    signal.addEventListener('abort', abortHandler, { once: true });

    recorder.onstop = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abortHandler);
      cleanup();

      const blob = new Blob(chunks, { type: encoderCap.mimeType });
      const url = URL.createObjectURL(blob);
      const fileName = buildDownloadFileName(options.title, width, height, fps, encoderCap.extension);

      resolve({
        blob,
        url,
        fileName,
        extension: encoderCap.extension,
        mimeType: encoderCap.mimeType,
        sizeBytes: blob.size,
        width,
        height,
        fps,
        durationSec,
        encoderLabel: encoderCap.label,
        renderElapsedSec: (performance.now() - renderStartWall) / 1000,
      });
    };

    recorder.onerror = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abortHandler);
      cleanup();
      reject(new Error('MediaRecorder encountered an encoding error.'));
    };

    recorder.start(250);
    const startCtxTime = ctx.currentTime;
    source.start(startCtxTime, startSec, durationSec);

    const drawLoop = () => {
      if (settled) return;
      const elapsed = ctx.currentTime - startCtxTime;
      if (elapsed >= durationSec) {
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }

      const absTime = startSec + elapsed;
      const ratio = elapsed / durationSec;
      const bands = analyzer.analyzeAtTime(
        absTime,
        options.bassSensitivity,
        options.midSensitivity,
        options.highSensitivity
      );

      shaderEngine.renderFrame(absTime, bands, options.theme);
      compositeFrameTo2D(compCtx, shaderEngine.canvas, width, height, bands, options, ratio);

      if (previewCanvas && previewCtx) {
        previewCtx.drawImage(compCanvas, 0, 0, previewCanvas.width, previewCanvas.height);
      }

      onProgress({
        phase: 'rendering-video',
        progress: Math.min(0.99, ratio),
        currentFrame: Math.min(totalFrames, Math.floor(elapsed * fps)),
        totalFrames,
        currentTimeSec: elapsed,
        totalDurationSec: durationSec,
        elapsedSec: (performance.now() - renderStartWall) / 1000,
        etaSec: Math.max(0, durationSec - elapsed),
        speedMultiplier: 1,
        statusText: 'Rendering in real time (browser fallback mode)...',
      });

      rafId = requestAnimationFrame(drawLoop);
    };

    rafId = requestAnimationFrame(drawLoop);
  });
}

/**
 * Triggers a clean browser download for a rendered video Blob URL.
 */
export function triggerVideoDownload(url: string, fileName: string): void {
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
  }, 150);
}
