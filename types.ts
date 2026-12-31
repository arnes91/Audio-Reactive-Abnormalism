export interface AudioData {
  bass: number;
  mid: number;
  high: number;
  volume: number;
  dataArray: Uint8Array;
}

export interface AudioSettings {
  bassSensitivity: number;
  midSensitivity: number;
  highSensitivity: number;
  masterVolume: number;
}

export enum ThemeType {
  GLITCH_ART = 0,
  ORGANIC_FLUID = 1,
  GEOMETRIC_FRACTAL = 2
}
export enum AudioSourceType {
  MICROPHONE = 'MICROPHONE',
  FILE = 'FILE',
  BROWSER_TAB = 'BROWSER_TAB'
}

export interface RecorderSettings {
  mimeType: string;
  videoBitsPerSecond: number;
  fps: number;
}

export type YouTubeResolutionPreset = '720p' | '1080p' | '4k' | 'shorts';
export type YouTubeQualityTier = 'standard' | 'high' | 'ultra';

export interface YouTubeResolutionConfig {
  id: YouTubeResolutionPreset;
  label: string;
  subtitle: string;
  width: number;
  height: number;
  aspectLabel: string;
}

export const YOUTUBE_RESOLUTIONS: Record<YouTubeResolutionPreset, YouTubeResolutionConfig> = {
  '1080p': {
    id: '1080p',
    label: '1080p HD',
    subtitle: 'Standard YouTube',
    width: 1920,
    height: 1080,
    aspectLabel: '16:9',
  },
  '720p': {
    id: '720p',
    label: '720p Fast',
    subtitle: 'Quick render',
    width: 1280,
    height: 720,
    aspectLabel: '16:9',
  },
  '4k': {
    id: '4k',
    label: '4K UHD',
    subtitle: 'Max crispness',
    width: 3840,
    height: 2160,
    aspectLabel: '16:9',
  },
  shorts: {
    id: 'shorts',
    label: 'Shorts 9:16',
    subtitle: 'Vertical HD',
    width: 1080,
    height: 1920,
    aspectLabel: '9:16',
  },
};

export interface YouTubeExportOptions {
  resolution: YouTubeResolutionPreset;
  fps: 30 | 60;
  quality: YouTubeQualityTier;
  theme: ThemeType;
  bassSensitivity: number;
  midSensitivity: number;
  highSensitivity: number;
  title: string;
  artist: string;
  showTitle: boolean;
  showSpectrum: boolean;
  showProgressBar: boolean;
  showWatermark: boolean;
  showScanlines: boolean;
  startTime: number;
  endTime: number;
}

export interface EncoderCapability {
  mode: 'webcodecs-mp4' | 'webcodecs-webm' | 'mediarecorder';
  container: 'mp4' | 'webm';
  extension: 'mp4' | 'webm';
  mimeType: string;
  videoCodec: string;
  audioCodec: string;
  hardwareAcceleration: HardwareAcceleration;
  audioBitrate: number;
  label: string;
  youtubeCompatible: boolean;
  isOfflineFastRender: boolean;
}

export interface RenderProgress {
  phase: 'decoding' | 'preparing' | 'encoding-audio' | 'rendering-video' | 'finalizing';
  progress: number; // 0 to 1
  currentFrame: number;
  totalFrames: number;
  currentTimeSec: number;
  totalDurationSec: number;
  elapsedSec: number;
  etaSec: number | null;
  speedMultiplier: number;
  statusText: string;
}

export interface RenderResult {
  blob: Blob;
  url: string;
  fileName: string;
  extension: 'mp4' | 'webm';
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  encoderLabel: string;
  renderElapsedSec: number;
}

