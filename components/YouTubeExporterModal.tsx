import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  X,
  Upload,
  Film,
  Download,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  SlidersHorizontal,
  Sparkles,
  RotateCcw,
  Square,
  Music2,
  MonitorPlay,
  Smartphone,
  Zap,
} from 'lucide-react';
import {
  AudioSettings,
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
  decodeAndPrepareAudio,
  extractCleanTitle,
  formatBytes,
  formatDuration,
} from '../utils/audioAnalysis';
import {
  detectBestYouTubeEncoder,
  estimateFileSizeBytes,
  getRecommendedBitrate,
  renderPreviewFrame,
  renderYouTubeVideo,
  triggerVideoDownload,
} from '../utils/youtubeRenderer';
import GlitchText from './GlitchText';

interface YouTubeExporterModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialFile: File | null;
  initialTheme: ThemeType;
  initialAudioSettings: AudioSettings;
  onFileSelected?: (file: File) => void;
}

const THEME_OPTIONS: { id: ThemeType; label: string; desc: string }[] = [
  { id: ThemeType.GLITCH_ART, label: 'GLITCH ART', desc: 'Neon fractal vortex' },
  { id: ThemeType.ORGANIC_FLUID, label: 'ORGANIC FLUID', desc: 'Bioluminescent flow' },
  { id: ThemeType.GEOMETRIC_FRACTAL, label: 'GEOMETRIC', desc: 'Gold sharp lattice' },
];

const RESOLUTION_ORDER: YouTubeResolutionPreset[] = ['1080p', '720p', '4k', 'shorts'];

const QUALITY_OPTIONS: { id: YouTubeQualityTier; label: string }[] = [
  { id: 'standard', label: 'STANDARD' },
  { id: 'high', label: 'YT REC.' },
  { id: 'ultra', label: 'ULTRA' },
];

const YouTubeExporterModal: React.FC<YouTubeExporterModalProps> = ({
  isOpen,
  onClose,
  initialFile,
  initialTheme,
  initialAudioSettings,
  onFileSelected,
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(initialFile);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [isDecoding, setIsDecoding] = useState(false);
  const [decodeStatus, setDecodeStatus] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [options, setOptions] = useState<YouTubeExportOptions>({
    resolution: '1080p',
    fps: 30,
    quality: 'high',
    theme: initialTheme,
    bassSensitivity: initialAudioSettings.bassSensitivity,
    midSensitivity: initialAudioSettings.midSensitivity,
    highSensitivity: initialAudioSettings.highSensitivity,
    title: initialFile ? extractCleanTitle(initialFile.name) : '',
    artist: 'BRZI ARZI',
    showTitle: true,
    showSpectrum: true,
    showProgressBar: true,
    showWatermark: true,
    showScanlines: true,
    startTime: 0,
    endTime: 0,
  });

  const [previewTime, setPreviewTime] = useState(0);
  const [encoderCap, setEncoderCap] = useState<EncoderCapability | null>(null);
  const [isProbingEncoder, setIsProbingEncoder] = useState(false);

  const [isRendering, setIsRendering] = useState(false);
  const [renderProgress, setRenderProgress] = useState<RenderProgress | null>(null);
  const [renderResult, setRenderResult] = useState<RenderResult | null>(null);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastLoadedFileRef = useRef<File | null>(null);
  const prevResultUrlRef = useRef<string | null>(null);

  // Sync incoming initial file & theme whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    setOptions((prev) => ({
      ...prev,
      theme: initialTheme,
      bassSensitivity: initialAudioSettings.bassSensitivity,
      midSensitivity: initialAudioSettings.midSensitivity,
      highSensitivity: initialAudioSettings.highSensitivity,
    }));
    if (initialFile && initialFile !== lastLoadedFileRef.current) {
      setSelectedFile(initialFile);
    }
  }, [isOpen, initialFile, initialTheme, initialAudioSettings]);

  // Decode audio whenever selectedFile changes
  useEffect(() => {
    if (!isOpen || !selectedFile) return;
    if (selectedFile === lastLoadedFileRef.current && audioBuffer) return;

    let cancelled = false;
    lastLoadedFileRef.current = selectedFile;
    setErrorMessage(null);
    setRenderResult(null);
    setIsDecoding(true);
    setDecodeStatus('Reading audio file...');

    decodeAndPrepareAudio(selectedFile, (status) => {
      if (!cancelled) setDecodeStatus(status);
    })
      .then((buffer) => {
        if (cancelled) return;
        setAudioBuffer(buffer);
        setOptions((prev) => ({
          ...prev,
          title: extractCleanTitle(selectedFile.name),
          startTime: 0,
          endTime: buffer.duration,
        }));
        setPreviewTime(Math.min(buffer.duration * 0.25, Math.max(0, buffer.duration - 0.5)));
        setIsDecoding(false);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Audio decode error:', err);
        setAudioBuffer(null);
        setIsDecoding(false);
        setErrorMessage(
          'Could not decode this audio file. Please upload a valid MP3, WAV, FLAC, M4A, or OGG file.'
        );
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, selectedFile, audioBuffer]);

  // Probe best YouTube encoder whenever resolution/fps/quality changes
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const res = YOUTUBE_RESOLUTIONS[options.resolution];
    const bitrate = getRecommendedBitrate(options.resolution, options.fps, options.quality);
    setIsProbingEncoder(true);

    detectBestYouTubeEncoder(res.width, res.height, options.fps, bitrate)
      .then((cap) => {
        if (!cancelled) {
          setEncoderCap(cap);
          setIsProbingEncoder(false);
        }
      })
      .catch(() => {
        if (!cancelled) setIsProbingEncoder(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, options.resolution, options.fps, options.quality]);

  // Render live shader preview frame when configuration changes (and not actively rendering)
  useEffect(() => {
    if (!isOpen || isRendering || renderResult || !previewCanvasRef.current) return;
    const timer = window.setTimeout(() => {
      if (!previewCanvasRef.current) return;
      try {
        renderPreviewFrame(previewCanvasRef.current, audioBuffer, options, previewTime);
      } catch (err) {
        console.warn('Preview render warning:', err);
      }
    }, 40);
    return () => window.clearTimeout(timer);
  }, [isOpen, isRendering, renderResult, audioBuffer, options, previewTime]);

  // Track & revoke old result object URLs on unmount or replacement
  useEffect(() => {
    const oldUrl = prevResultUrlRef.current;
    prevResultUrlRef.current = renderResult?.url ?? null;
    if (oldUrl && oldUrl !== renderResult?.url) {
      URL.revokeObjectURL(oldUrl);
    }
  }, [renderResult]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      if (prevResultUrlRef.current) {
        URL.revokeObjectURL(prevResultUrlRef.current);
      }
    };
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    lastLoadedFileRef.current = null;
    setSelectedFile(file);
    setAudioBuffer(null);
    setRenderResult(null);
    setErrorMessage(null);
    onFileSelected?.(file);
    e.target.value = '';
  };

  const trimmedDuration = useMemo(() => {
    if (!audioBuffer) return 0;
    return Math.max(0.1, Math.min(options.endTime, audioBuffer.duration) - Math.max(0, options.startTime));
  }, [audioBuffer, options.startTime, options.endTime]);

  const estimatedBytes = useMemo(
    () => estimateFileSizeBytes(trimmedDuration, options.resolution, options.fps, options.quality),
    [trimmedDuration, options.resolution, options.fps, options.quality]
  );

  const handleStartRender = useCallback(async () => {
    if (!audioBuffer || !encoderCap || isRendering) return;

    setErrorMessage(null);
    setRenderResult(null);
    setIsRendering(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const result = await renderYouTubeVideo(
        audioBuffer,
        options,
        encoderCap,
        controller.signal,
        (progress) => setRenderProgress(progress),
        previewCanvasRef.current
      );
      setRenderResult(result);
      setIsRendering(false);
      setRenderProgress(null);

      // Automatically start downloading the YouTube-ready file when finished
      triggerVideoDownload(result.url, result.fileName);
    } catch (err: unknown) {
      setIsRendering(false);
      setRenderProgress(null);
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      console.error('YouTube render failed:', err);
      const message =
        err instanceof Error
          ? err.message
          : 'Rendering failed. Try lowering resolution to 720p or 1080p at 30 FPS.';
      setErrorMessage(message);
    } finally {
      abortControllerRef.current = null;
    }
  }, [audioBuffer, encoderCap, isRendering, options]);

  const handleCancelRender = () => {
    abortControllerRef.current?.abort();
  };

  const handleClose = () => {
    if (isRendering) {
      abortControllerRef.current?.abort();
    }
    onClose();
  };

  const applyQuickRange = (mode: 'full' | 'test15') => {
    if (!audioBuffer) return;
    if (mode === 'full') {
      setOptions((prev) => ({ ...prev, startTime: 0, endTime: audioBuffer.duration }));
      setPreviewTime(Math.min(audioBuffer.duration * 0.25, Math.max(0, audioBuffer.duration - 0.5)));
    } else {
      const start = Math.min(options.startTime, Math.max(0, audioBuffer.duration - 1));
      const end = Math.min(audioBuffer.duration, start + 15);
      setOptions((prev) => ({ ...prev, startTime: start, endTime: end }));
      setPreviewTime(Math.min(end, start + 3));
    }
  };

  if (!isOpen) return null;

  const activeRes = YOUTUBE_RESOLUTIONS[options.resolution];
  const isPortrait = activeRes.height > activeRes.width;
  const pct = renderProgress ? Math.round(renderProgress.progress * 100) : 0;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[#050508]/92 backdrop-blur-md p-2 sm:p-4 pointer-events-auto overflow-y-auto">
      <div className="relative w-full max-w-5xl max-h-[95vh] flex flex-col bg-[#050508] border-2 border-cyan-400/90 shadow-[0_0_50px_rgba(0,255,255,0.22),0_0_120px_rgba(255,0,255,0.08)] overflow-hidden">
        {/* Header Bar */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-cyan-900/70 bg-black/80 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 border border-fuchsia-500/80 bg-fuchsia-950/40 text-fuchsia-300 shadow-[0_0_12px_rgba(255,0,255,0.3)] shrink-0">
              <Film className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <GlitchText
                text="YOUTUBE_RENDER_STUDIO //"
                as="h2"
                className="text-lg sm:text-2xl font-black tracking-tight text-white truncate"
              />
              <div className="text-[10px] sm:text-xs text-cyan-400/85 uppercase tracking-widest flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>OFFLINE AUDIO-TO-VIDEO EXPORTER</span>
                <span className="text-fuchsia-400">•</span>
                <span>{isProbingEncoder ? 'PROBING CODEC...' : encoderCap?.label || 'READY'}</span>
              </div>
            </div>
          </div>
          <button
            onClick={handleClose}
            className="p-2 text-gray-400 hover:text-white border border-gray-800 hover:border-red-500 hover:bg-red-950/40 transition-colors shrink-0"
            title="Close Studio"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Main Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {/* Error Banner */}
          {errorMessage && (
            <div className="mb-4 p-3.5 border border-red-500 bg-red-950/40 text-red-200 text-xs flex items-start gap-3">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <div className="flex-1">{errorMessage}</div>
              <button
                onClick={() => setErrorMessage(null)}
                className="text-red-400 hover:text-white font-bold px-1"
              >
                ✕
              </button>
            </div>
          )}

          {/* COMPLETED RESULT VIEW */}
          {renderResult ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-7 flex flex-col gap-3">
                <div className="border border-green-500/80 bg-black p-2 shadow-[0_0_25px_rgba(0,255,0,0.18)]">
                  <video
                    src={renderResult.url}
                    controls
                    playsInline
                    className={`w-full bg-black ${
                      renderResult.height > renderResult.width ? 'max-h-[460px] object-contain mx-auto' : 'aspect-video'
                    }`}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-green-400/90 px-1">
                  <span className="truncate font-bold">{renderResult.fileName}</span>
                  <span className="shrink-0 ml-2">READY FOR YOUTUBE STUDIO</span>
                </div>
              </div>

              <div className="lg:col-span-5 flex flex-col gap-4">
                <div className="border border-green-500 bg-green-950/25 p-5">
                  <div className="flex items-center gap-2.5 text-green-400 mb-2">
                    <CheckCircle2 className="w-6 h-6 shrink-0" />
                    <h3 className="text-lg font-black text-white tracking-wider">RENDER COMPLETE</h3>
                  </div>
                  <p className="text-xs text-gray-300 leading-relaxed">
                    Your video file has been rendered with synchronized audio and automatically queued for download. You can upload it directly to YouTube Studio.
                  </p>

                  <div className="grid grid-cols-2 gap-2.5 mt-4 text-xs">
                    <div className="border border-green-900 bg-black/70 p-2.5">
                      <div className="text-[10px] text-gray-500 uppercase">Resolution</div>
                      <div className="text-white font-bold">
                        {renderResult.width}×{renderResult.height}
                      </div>
                    </div>
                    <div className="border border-green-900 bg-black/70 p-2.5">
                      <div className="text-[10px] text-gray-500 uppercase">Format</div>
                      <div className="text-cyan-300 font-bold uppercase">
                        {renderResult.extension} ({renderResult.fps}fps)
                      </div>
                    </div>
                    <div className="border border-green-900 bg-black/70 p-2.5">
                      <div className="text-[10px] text-gray-500 uppercase">File Size</div>
                      <div className="text-white font-bold">{formatBytes(renderResult.sizeBytes)}</div>
                    </div>
                    <div className="border border-green-900 bg-black/70 p-2.5">
                      <div className="text-[10px] text-gray-500 uppercase">Duration</div>
                      <div className="text-white font-bold">{formatDuration(renderResult.durationSec)}</div>
                    </div>
                  </div>

                  <div className="mt-3 text-[10px] text-gray-400 flex justify-between">
                    <span>Encoder: {renderResult.encoderLabel}</span>
                    <span>Render time: {renderResult.renderElapsedSec.toFixed(1)}s</span>
                  </div>
                </div>

                <button
                  onClick={() => triggerVideoDownload(renderResult.url, renderResult.fileName)}
                  className="w-full py-4 px-5 bg-cyan-400 hover:bg-cyan-300 text-black font-black text-sm uppercase tracking-wider flex items-center justify-center gap-2.5 shadow-[0_0_25px_rgba(0,255,255,0.45)] transition-all hover:scale-[1.01] active:scale-95"
                >
                  <Download className="w-5 h-5" />
                  <span>DOWNLOAD .{renderResult.extension.toUpperCase()} FOR YOUTUBE</span>
                </button>

                <div className="flex gap-3">
                  <button
                    onClick={() => setRenderResult(null)}
                    className="flex-1 py-3 border border-cyan-800 hover:border-cyan-400 text-cyan-300 hover:text-white text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Render Again</span>
                  </button>
                  <button
                    onClick={handleClose}
                    className="flex-1 py-3 border border-gray-800 hover:border-gray-500 text-gray-400 hover:text-white text-xs font-bold uppercase tracking-wider transition-colors"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          ) : (
            /* CONFIGURE / PREVIEW / RENDERING VIEW */
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left Column: Live Preview & File Selector */}
              <div className="lg:col-span-6 flex flex-col gap-4">
                {/* Preview Canvas Frame */}
                <div className="border border-cyan-800/80 bg-black p-2 relative overflow-hidden">
                  <div className="flex items-center justify-between text-[10px] text-cyan-400/90 px-1 pb-2">
                    <span className="font-bold tracking-widest flex items-center gap-1.5">
                      <Sparkles className="w-3 h-3 text-fuchsia-400" />
                      {isRendering ? 'LIVE RENDER OUTPUT' : 'YOUTUBE FRAME PREVIEW'}
                    </span>
                    <span className="text-gray-400">
                      {activeRes.width}×{activeRes.height} ({activeRes.aspectLabel})
                    </span>
                  </div>

                  <div className="w-full bg-[#050508] flex items-center justify-center min-h-[210px] max-h-[380px] overflow-hidden border border-gray-900">
                    <canvas
                      ref={previewCanvasRef}
                      className={
                        isPortrait
                          ? 'h-[340px] w-auto object-contain block'
                          : 'w-full h-auto max-h-[360px] object-contain block'
                      }
                    />
                  </div>

                  {/* Preview Time Scrubber (idle only) */}
                  {audioBuffer && !isRendering && (
                    <div className="pt-2.5 px-1 flex items-center gap-3 text-[10px] text-gray-400">
                      <span className="shrink-0">PREVIEW @ {formatDuration(previewTime)}</span>
                      <input
                        type="range"
                        min={options.startTime}
                        max={Math.max(options.startTime + 0.1, options.endTime)}
                        step={0.1}
                        value={Math.min(options.endTime, Math.max(options.startTime, previewTime))}
                        onChange={(e) => setPreviewTime(parseFloat(e.target.value))}
                        className="w-full accent-cyan-400 cursor-pointer"
                      />
                      <span className="shrink-0">{formatDuration(audioBuffer.duration)}</span>
                    </div>
                  )}
                </div>

                {/* Audio File Card / Upload Button */}
                <div className="border border-green-800/80 bg-black/70 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2.5 border border-green-700 bg-green-950/40 text-green-400 shrink-0">
                        {isDecoding ? (
                          <Loader2 className="w-5 h-5 animate-spin text-cyan-400" />
                        ) : (
                          <Music2 className="w-5 h-5" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white truncate">
                          {selectedFile ? selectedFile.name : 'No audio file loaded'}
                        </div>
                        <div className="text-[10px] text-green-400/80 mt-0.5">
                          {isDecoding
                            ? decodeStatus
                            : audioBuffer
                            ? `${formatDuration(audioBuffer.duration)} • ${(audioBuffer.sampleRate / 1000).toFixed(1)}kHz Stereo • ${formatBytes(selectedFile?.size || 0)}`
                            : 'Upload MP3, WAV, FLAC, M4A, or OGG'}
                        </div>
                      </div>
                    </div>

                    {!isRendering && (
                      <label className="px-3 py-2 border border-green-500 bg-green-950/40 hover:bg-green-700/40 text-green-300 hover:text-white text-[11px] font-bold uppercase cursor-pointer transition-colors shrink-0 flex items-center gap-1.5">
                        <Upload className="w-3.5 h-3.5" />
                        <span>{selectedFile ? 'Swap' : 'Choose'}</span>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="audio/*"
                          onChange={handleFileChange}
                          className="hidden"
                        />
                      </label>
                    )}
                  </div>

                  {/* Trim Range Controls */}
                  {audioBuffer && !isRendering && (
                    <div className="mt-4 pt-3 border-t border-green-950 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold text-green-500 uppercase tracking-wider">
                          Export Range: {formatDuration(trimmedDuration)}
                        </span>
                        <div className="flex gap-1.5">
                          <button
                            onClick={() => applyQuickRange('full')}
                            className={`px-2 py-0.5 text-[10px] font-bold border uppercase transition-colors ${
                              options.startTime === 0 && Math.abs(options.endTime - audioBuffer.duration) < 0.2
                                ? 'border-cyan-400 bg-cyan-950/60 text-cyan-200'
                                : 'border-gray-700 text-gray-400 hover:border-cyan-700 hover:text-cyan-300'
                            }`}
                          >
                            Full Song
                          </button>
                          <button
                            onClick={() => applyQuickRange('test15')}
                            className="px-2 py-0.5 text-[10px] font-bold border border-gray-700 text-gray-400 hover:border-fuchsia-500 hover:text-fuchsia-300 uppercase transition-colors"
                          >
                            15s Test
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3 text-[10px]">
                        <label className="block">
                          <div className="flex justify-between text-gray-400 mb-1">
                            <span>START</span>
                            <span className="text-white">{formatDuration(options.startTime)}</span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={Math.max(0, audioBuffer.duration - 1)}
                            step={0.5}
                            value={options.startTime}
                            onChange={(e) => {
                              const nextStart = parseFloat(e.target.value);
                              setOptions((prev) => ({
                                ...prev,
                                startTime: nextStart,
                                endTime: Math.max(nextStart + 1, prev.endTime),
                              }));
                            }}
                            className="w-full accent-green-400 cursor-pointer"
                          />
                        </label>
                        <label className="block">
                          <div className="flex justify-between text-gray-400 mb-1">
                            <span>END</span>
                            <span className="text-white">{formatDuration(options.endTime)}</span>
                          </div>
                          <input
                            type="range"
                            min={Math.min(audioBuffer.duration, options.startTime + 1)}
                            max={audioBuffer.duration}
                            step={0.5}
                            value={options.endTime}
                            onChange={(e) =>
                              setOptions((prev) => ({ ...prev, endTime: parseFloat(e.target.value) }))
                            }
                            className="w-full accent-green-400 cursor-pointer"
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                {/* Rendering Progress Card (shown during active render) */}
                {isRendering && renderProgress && (
                  <div className="border-2 border-fuchsia-500 bg-fuchsia-950/20 p-4 space-y-3 shadow-[0_0_25px_rgba(255,0,255,0.2)]">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-fuchsia-300 text-xs font-black uppercase tracking-wider">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>{renderProgress.phase.replace('-', ' ')}</span>
                      </div>
                      <span className="text-xl font-black text-white">{pct}%</span>
                    </div>

                    <div className="w-full h-3 bg-black border border-fuchsia-800 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-fuchsia-500 via-cyan-400 to-green-400 transition-all duration-100"
                        style={{ width: `${Math.max(2, pct)}%` }}
                      />
                    </div>

                    <div className="text-[11px] text-gray-300 truncate">{renderProgress.statusText}</div>

                    <div className="grid grid-cols-3 gap-2 text-[10px] pt-1 border-t border-fuchsia-900/50">
                      <div>
                        <div className="text-gray-500">ELAPSED</div>
                        <div className="text-white font-bold">{renderProgress.elapsedSec.toFixed(1)}s</div>
                      </div>
                      <div>
                        <div className="text-gray-500">ETA</div>
                        <div className="text-cyan-300 font-bold">
                          {renderProgress.etaSec !== null
                            ? formatDuration(Math.ceil(renderProgress.etaSec))
                            : '--:--'}
                        </div>
                      </div>
                      <div>
                        <div className="text-gray-500">SPEED</div>
                        <div className="text-green-400 font-bold">
                          {renderProgress.speedMultiplier > 0
                            ? `${renderProgress.speedMultiplier.toFixed(2)}x`
                            : '--'}
                        </div>
                      </div>
                    </div>

                    <button
                      onClick={handleCancelRender}
                      className="w-full py-2.5 border border-red-500 bg-red-950/50 hover:bg-red-700/60 text-red-200 hover:text-white text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 transition-colors"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      <span>Cancel Render</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Right Column: Export Settings */}
              <div className={`lg:col-span-6 space-y-5 ${isRendering ? 'opacity-50 pointer-events-none' : ''}`}>
                {/* Resolution Presets */}
                <div>
                  <div className="text-[11px] font-bold text-cyan-400 uppercase tracking-widest mb-2 flex items-center gap-2">
                    <MonitorPlay className="w-3.5 h-3.5" />
                    <span>YouTube Resolution</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {RESOLUTION_ORDER.map((presetId) => {
                      const preset = YOUTUBE_RESOLUTIONS[presetId];
                      const active = options.resolution === presetId;
                      return (
                        <button
                          key={presetId}
                          onClick={() => setOptions((prev) => ({ ...prev, resolution: presetId }))}
                          className={`p-2.5 border text-left transition-all ${
                            active
                              ? 'border-cyan-400 bg-cyan-950/50 text-white shadow-[0_0_12px_rgba(0,255,255,0.28)]'
                              : 'border-gray-800 bg-black/60 text-gray-400 hover:border-cyan-800 hover:text-cyan-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-black">{preset.label}</span>
                            {presetId === 'shorts' && <Smartphone className="w-3 h-3 text-fuchsia-400" />}
                          </div>
                          <div className="text-[10px] opacity-70 mt-0.5">{preset.subtitle}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* FPS & Quality */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <div className="text-[11px] font-bold text-cyan-400 uppercase tracking-widest mb-2">
                      Frame Rate
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {([30, 60] as const).map((fpsVal) => (
                        <button
                          key={fpsVal}
                          onClick={() => setOptions((prev) => ({ ...prev, fps: fpsVal }))}
                          className={`py-2 px-3 border text-xs font-bold transition-all ${
                            options.fps === fpsVal
                              ? 'border-cyan-400 bg-cyan-950/50 text-white'
                              : 'border-gray-800 bg-black/60 text-gray-400 hover:border-cyan-800'
                          }`}
                        >
                          {fpsVal} FPS
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-bold text-cyan-400 uppercase tracking-widest mb-2">
                      Bitrate Quality
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {QUALITY_OPTIONS.map((q) => (
                        <button
                          key={q.id}
                          onClick={() => setOptions((prev) => ({ ...prev, quality: q.id }))}
                          className={`py-2 px-1.5 border text-[10px] font-bold transition-all ${
                            options.quality === q.id
                              ? 'border-cyan-400 bg-cyan-950/50 text-white'
                              : 'border-gray-800 bg-black/60 text-gray-400 hover:border-cyan-800'
                          }`}
                        >
                          {q.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Visual Shader Theme */}
                <div>
                  <div className="text-[11px] font-bold text-fuchsia-400 uppercase tracking-widest mb-2">
                    Visualizer Shader Theme
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {THEME_OPTIONS.map((t) => (
                      <button
                        key={t.id}
                        onClick={() => setOptions((prev) => ({ ...prev, theme: t.id }))}
                        className={`p-2.5 border text-left transition-all ${
                          options.theme === t.id
                            ? 'border-fuchsia-400 bg-fuchsia-950/45 text-white shadow-[0_0_12px_rgba(255,0,255,0.22)]'
                            : 'border-gray-800 bg-black/60 text-gray-400 hover:border-fuchsia-800'
                        }`}
                      >
                        <div className="text-[11px] font-black">{t.label}</div>
                        <div className="text-[9px] opacity-70 mt-0.5">{t.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Track Title & Artist */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] text-gray-400 uppercase mb-1">
                      Video Title Overlay
                    </label>
                    <input
                      type="text"
                      value={options.title}
                      onChange={(e) => setOptions((prev) => ({ ...prev, title: e.target.value }))}
                      placeholder="TRACK TITLE"
                      className="w-full bg-black border border-gray-700 focus:border-cyan-400 text-white text-xs px-3 py-2 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-gray-400 uppercase mb-1">
                      Artist / Subtitle
                    </label>
                    <input
                      type="text"
                      value={options.artist}
                      onChange={(e) => setOptions((prev) => ({ ...prev, artist: e.target.value }))}
                      placeholder="BRZI ARZI"
                      className="w-full bg-black border border-gray-700 focus:border-cyan-400 text-white text-xs px-3 py-2 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Overlay Toggles */}
                <div className="flex flex-wrap gap-2 text-[10px]">
                  {(
                    [
                      { key: 'showTitle', label: 'TITLE' },
                      { key: 'showSpectrum', label: 'SPECTRUM BARS' },
                      { key: 'showProgressBar', label: 'PROGRESS BAR' },
                      { key: 'showWatermark', label: 'WATERMARK' },
                      { key: 'showScanlines', label: 'SCANLINES' },
                    ] as const
                  ).map(({ key, label }) => (
                    <button
                      key={key}
                      onClick={() => setOptions((prev) => ({ ...prev, [key]: !prev[key] }))}
                      className={`px-2.5 py-1.5 border font-bold uppercase tracking-wider transition-all ${
                        options[key]
                          ? 'border-green-500 bg-green-950/40 text-green-300'
                          : 'border-gray-800 bg-black text-gray-500 hover:border-gray-600'
                      }`}
                    >
                      {options[key] ? '✓ ' : '+ '}
                      {label}
                    </button>
                  ))}
                </div>

                {/* Sensitivity Sliders */}
                <div className="border border-gray-800 bg-black/50 p-3">
                  <div className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-2 flex items-center gap-1.5">
                    <SlidersHorizontal className="w-3 h-3" />
                    <span>Audio Reactivity</span>
                  </div>
                  <div className="grid grid-cols-3 gap-3 text-[10px]">
                    <label>
                      <div className="flex justify-between text-gray-400 mb-1">
                        <span>BASS</span>
                        <span className="text-cyan-300">{options.bassSensitivity.toFixed(1)}x</span>
                      </div>
                      <input
                        type="range"
                        min={0.2}
                        max={2.5}
                        step={0.1}
                        value={options.bassSensitivity}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            bassSensitivity: parseFloat(e.target.value),
                          }))
                        }
                        className="w-full accent-cyan-400"
                      />
                    </label>
                    <label>
                      <div className="flex justify-between text-gray-400 mb-1">
                        <span>MID</span>
                        <span className="text-fuchsia-300">{options.midSensitivity.toFixed(1)}x</span>
                      </div>
                      <input
                        type="range"
                        min={0.2}
                        max={2.5}
                        step={0.1}
                        value={options.midSensitivity}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            midSensitivity: parseFloat(e.target.value),
                          }))
                        }
                        className="w-full accent-fuchsia-400"
                      />
                    </label>
                    <label>
                      <div className="flex justify-between text-gray-400 mb-1">
                        <span>HIGH</span>
                        <span className="text-green-300">{options.highSensitivity.toFixed(1)}x</span>
                      </div>
                      <input
                        type="range"
                        min={0.2}
                        max={2.5}
                        step={0.1}
                        value={options.highSensitivity}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            highSensitivity: parseFloat(e.target.value),
                          }))
                        }
                        className="w-full accent-green-400"
                      />
                    </label>
                  </div>
                </div>

                {/* Summary & Primary CTA */}
                <div className="pt-2 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400 border-t border-gray-800 pt-3">
                    <span className="flex items-center gap-1.5 text-cyan-300 font-bold">
                      <Zap className="w-3.5 h-3.5" />
                      {encoderCap?.label || 'Detecting encoder...'}
                    </span>
                    <span>
                      Est. size:{' '}
                      <strong className="text-white">
                        {audioBuffer ? `~${formatBytes(estimatedBytes)}` : '--'}
                      </strong>{' '}
                      • {(getRecommendedBitrate(options.resolution, options.fps, options.quality) / 1_000_000).toFixed(1)} Mbps
                    </span>
                  </div>

                  {!audioBuffer ? (
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isDecoding}
                      className="w-full py-4 px-5 bg-green-600 hover:bg-green-500 disabled:bg-gray-800 disabled:text-gray-500 text-black font-black text-sm uppercase tracking-wider flex items-center justify-center gap-2 transition-all cursor-pointer"
                    >
                      {isDecoding ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>{decodeStatus || 'Decoding Audio...'}</span>
                        </>
                      ) : (
                        <>
                          <Upload className="w-4 h-4" />
                          <span>Select Audio File To Begin</span>
                        </>
                      )}
                    </button>
                  ) : (
                    <button
                      onClick={handleStartRender}
                      disabled={isDecoding || isProbingEncoder || !encoderCap}
                      className="w-full py-4 px-5 bg-gradient-to-r from-fuchsia-500 via-red-500 to-cyan-400 hover:brightness-110 disabled:opacity-40 text-black font-black text-sm uppercase tracking-wider flex items-center justify-center gap-2.5 shadow-[0_0_25px_rgba(255,0,255,0.35)] transition-all hover:scale-[1.01] active:scale-95 cursor-pointer"
                    >
                      <Film className="w-5 h-5" />
                      <span>
                        Render & Download .{encoderCap?.extension.toUpperCase() || 'MP4'} ({activeRes.label})
                      </span>
                    </button>
                  )}

                  {encoderCap && !encoderCap.isOfflineFastRender && (
                    <p className="text-[10px] text-yellow-400/90 text-center">
                      Your browser does not expose WebCodecs offline encoding; export will render in real time at {activeRes.width}×{activeRes.height}.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default YouTubeExporterModal;
