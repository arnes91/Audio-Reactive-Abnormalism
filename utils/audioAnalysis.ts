export interface OfflineAudioBands {
  bass: number;
  mid: number;
  high: number;
  volume: number;
  bins: Uint8Array;
}

const TARGET_SAMPLE_RATE = 48000;
const FFT_SIZE = 1024;
const BIN_COUNT = FFT_SIZE / 2;
const MIN_DECIBELS = -100;
const MAX_DECIBELS = -30;
const SMOOTHING = 0.85;

/**
 * Decodes an uploaded audio file and resamples it to 48kHz stereo PCM
 * so both AAC (MP4) and Opus (WebM) encoders accept it consistently.
 */
export async function decodeAndPrepareAudio(
  file: File,
  onProgress?: (status: string) => void
): Promise<AudioBuffer> {
  onProgress?.('Reading audio file...');
  const arrayBuffer = await file.arrayBuffer();

  onProgress?.('Decoding audio waveform...');
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const tempCtx = new AudioCtx();
  let decoded: AudioBuffer;
  try {
    decoded = await tempCtx.decodeAudioData(arrayBuffer);
  } finally {
    await tempCtx.close().catch(() => undefined);
  }

  // Already 48kHz stereo — reuse directly to save memory/time
  if (decoded.sampleRate === TARGET_SAMPLE_RATE && decoded.numberOfChannels === 2) {
    return decoded;
  }

  onProgress?.('Resampling to 48kHz stereo...');
  const totalFrames = Math.max(1, Math.ceil(decoded.duration * TARGET_SAMPLE_RATE));
  const offlineCtx = new OfflineAudioContext(2, totalFrames, TARGET_SAMPLE_RATE);
  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start(0);
  return offlineCtx.startRendering();
}

/**
 * Pure TypeScript radix-2 Cooley-Tukey FFT matching the browser's AnalyserNode
 * (fftSize = 1024, Hann window, smoothingTimeConstant = 0.85, -100dB..-30dB).
 */
export class OfflineFFTAnalyzer {
  private readonly real = new Float32Array(FFT_SIZE);
  private readonly imag = new Float32Array(FFT_SIZE);
  private readonly hann = new Float32Array(FFT_SIZE);
  private readonly prevSmooth = new Float32Array(BIN_COUNT);
  private readonly bitRev = new Uint16Array(FFT_SIZE);
  private readonly cosTable = new Float32Array(FFT_SIZE / 2);
  private readonly sinTable = new Float32Array(FFT_SIZE / 2);
  private readonly mono: Float32Array;
  private readonly sampleRate: number;
  private readonly bins = new Uint8Array(BIN_COUNT);

  constructor(audioBuffer: AudioBuffer) {
    this.sampleRate = audioBuffer.sampleRate;

    // Mix channels to mono once for fast frame-by-frame slicing
    const length = audioBuffer.length;
    this.mono = new Float32Array(length);
    const left = audioBuffer.getChannelData(0);
    const right = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;
    if (right) {
      for (let i = 0; i < length; i++) {
        this.mono[i] = (left[i] + right[i]) * 0.5;
      }
    } else {
      this.mono.set(left);
    }

    // Precompute Hann window
    for (let i = 0; i < FFT_SIZE; i++) {
      this.hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
    }

    // Precompute bit-reversal table
    const bits = Math.log2(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i++) {
      let rev = 0;
      let val = i;
      for (let b = 0; b < bits; b++) {
        rev = (rev << 1) | (val & 1);
        val >>= 1;
      }
      this.bitRev[i] = rev;
    }

    // Precompute twiddle factors
    for (let i = 0; i < FFT_SIZE / 2; i++) {
      const angle = (-2 * Math.PI * i) / FFT_SIZE;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }
  }

  public reset(): void {
    this.prevSmooth.fill(0);
    this.bins.fill(0);
  }

  public analyzeAtTime(
    timeSec: number,
    bassSensitivity: number,
    midSensitivity: number,
    highSensitivity: number
  ): OfflineAudioBands {
    const centerSample = Math.floor(timeSec * this.sampleRate);
    const startSample = centerSample - FFT_SIZE / 2;

    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = startSample + i;
      const sample = idx >= 0 && idx < this.mono.length ? this.mono[idx] : 0;
      const revIdx = this.bitRev[i];
      this.real[revIdx] = sample * this.hann[i];
      this.imag[revIdx] = 0;
    }

    // Iterative radix-2 FFT
    for (let size = 2; size <= FFT_SIZE; size <<= 1) {
      const half = size >> 1;
      const step = FFT_SIZE / size;
      for (let i = 0; i < FFT_SIZE; i += size) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const cos = this.cosTable[k];
          const sin = this.sinTable[k];
          const oddIdx = i + j + half;
          const evenIdx = i + j;

          const tr = cos * this.real[oddIdx] - sin * this.imag[oddIdx];
          const ti = sin * this.real[oddIdx] + cos * this.imag[oddIdx];

          this.real[oddIdx] = this.real[evenIdx] - tr;
          this.imag[oddIdx] = this.imag[evenIdx] - ti;
          this.real[evenIdx] += tr;
          this.imag[evenIdx] += ti;
        }
      }
    }

    // Convert complex bins to smoothed byte spectrum (0..255)
    const invN = 1 / FFT_SIZE;
    const rangeDb = MAX_DECIBELS - MIN_DECIBELS;
    for (let i = 0; i < BIN_COUNT; i++) {
      const re = this.real[i];
      const im = this.imag[i];
      const mag = Math.sqrt(re * re + im * im) * invN;
      const smoothed = SMOOTHING * this.prevSmooth[i] + (1 - SMOOTHING) * mag;
      this.prevSmooth[i] = smoothed;

      const db = smoothed > 1e-12 ? 20 * Math.log10(smoothed) : MIN_DECIBELS;
      const scaled = (db - MIN_DECIBELS) / rangeDb;
      this.bins[i] = Math.max(0, Math.min(255, Math.round(scaled * 255)));
    }

    // Compute bass / mid / high / volume using the exact same split as live mode
    const bassEnd = Math.floor(BIN_COUNT * 0.05);
    const midEnd = Math.floor(BIN_COUNT * 0.25);

    let bassSum = 0;
    let midSum = 0;
    let highSum = 0;

    for (let i = 0; i < BIN_COUNT; i++) {
      if (i < bassEnd) bassSum += this.bins[i];
      else if (i < midEnd) midSum += this.bins[i];
      else highSum += this.bins[i];
    }

    const bass = (bassSum / bassEnd || 0) * bassSensitivity;
    const mid = (midSum / (midEnd - bassEnd) || 0) * midSensitivity;
    const high = (highSum / (BIN_COUNT - midEnd) || 0) * highSensitivity;
    const volume = (bass + mid + high) / 3;

    return { bass, mid, high, volume, bins: this.bins };
  }
}

/**
 * Generates a clean YouTube-safe title from an uploaded audio filename.
 */
export function extractCleanTitle(fileName: string): string {
  return fileName
    .replace(/\.[^/.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase() || 'UNTITLED TRACK';
}

/**
 * Generates a clean download filename compatible with YouTube & desktop OSes.
 */
export function buildDownloadFileName(
  title: string,
  width: number,
  height: number,
  fps: number,
  extension: 'mp4' | 'webm'
): string {
  const safeSlug = title
    .replace(/[^a-zA-Z0-9\-_ ]+/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 48) || 'BRZI_ARZI_VISUAL';
  const resTag = height > width ? `${width}x${height}` : `${height}p`;
  return `${safeSlug}_${resTag}_${fps}fps_YouTube.${extension}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
