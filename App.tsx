import React, { useState, useEffect, useRef, useCallback } from 'react';
import Visualizer from './components/Visualizer';
import GlitchText from './components/GlitchText';
import RecorderPanel from './components/RecorderPanel';
import YouTubeExporterModal from './components/YouTubeExporterModal';
import { AudioData, AudioSourceType, RecorderSettings, AudioSettings, ThemeType } from './types';
import { Mic, Upload, Square, AlertTriangle, Download, Settings2, Loader2, Radio, Volume2, VolumeX, ExternalLink, Film } from 'lucide-react';

const INITIAL_AUDIO_DATA: AudioData = {
  bass: 0,
  mid: 0,
  high: 0,
  volume: 0,
  dataArray: new Uint8Array(0),
};

const INITIAL_AUDIO_SETTINGS: AudioSettings = {
  bassSensitivity: 1.0,
  midSensitivity: 1.0,
  highSensitivity: 1.0,
  masterVolume: 1.0,
};

const LYRICS_LOG = [
  "SYSTEM INIT...",
  "LOADING CORE...",
  "BRZI ARZI ONLINE",
  "Jesi li ti...",
  "...tihi dirigent?",
  "Adine-ne-ne-ne sine (re-set)",
  "Babo is hacking the mainframe",
  "Kapi-bara switch, glitch in the matrix",
  "Gdje je ona? (System purge!)",
  "Kopam baze (digging)",
  "Sovereignty loading... 99%...",
  "ERROR.",
  "JESI LUD?!",
  "WHIMSY++ BREAK THE FRAME!",
  "Dancing on the edge of a knife...",
  "Samo da znaš, sine.",
  "Everything is for you.",
  "sudo make install reality.exe",
];

const App: React.FC = () => {
  const [audioData, setAudioData] = useState<AudioData>(INITIAL_AUDIO_DATA);
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(INITIAL_AUDIO_SETTINGS);
  const [theme, setTheme] = useState<ThemeType>(ThemeType.GLITCH_ART);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [sourceType, setSourceType] = useState<AudioSourceType | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [monitorAudio, setMonitorAudio] = useState(false);
  const [showIframeModal, setShowIframeModal] = useState(false);
  const [showYouTubeModal, setShowYouTubeModal] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [systemNotification, setSystemNotification] = useState<{ title: string; message: string } | null>(null);
  
  // Helper to detect if display-capture is allowed or blocked by iframe permissions policy
  const isDisplayCapturePermitted = useCallback(() => {
    if (typeof window === 'undefined') return true;
    if (window.self !== window.top) {
      // In an iframe (like AI Studio preview)
      const pp = (document as any).permissionsPolicy || (document as any).featurePolicy;
      if (pp && typeof pp.allowsFeature === 'function') {
        try {
          return pp.allowsFeature('display-capture');
        } catch {
          return false;
        }
      }
      return false; // Embedded iframe without allow="display-capture"
    }
    return true; // Full standalone tab
  }, []);
  
  // Audio Nodes
  const [audioContext, setAudioContext] = useState<AudioContext | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [mediaStreamDest, setMediaStreamDest] = useState<MediaStreamAudioDestinationNode | null>(null);
  const monitorGainRef = useRef<GainNode | null>(null);
  const activeStreamRef = useRef<MediaStream | null>(null);

  // Recording State
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<number>();

  const [logLines, setLogLines] = useState<string[]>(LYRICS_LOG.slice(0, 3));
  const [manualLyric, setManualLyric] = useState("");
  
  // Refs
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const youtubeFileInputRef = useRef<HTMLInputElement>(null);

  // Audio Processing Loop
  const updateAudioData = useCallback(() => {
    if (!analyser) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    analyser.getByteFrequencyData(dataArray);

    // Calculate bands (Approximation for standard 1024 FFT size)
    const bassEnd = Math.floor(bufferLength * 0.05); 
    const midEnd = Math.floor(bufferLength * 0.25);
    
    let bassSum = 0;
    let midSum = 0;
    let highSum = 0;

    for (let i = 0; i < bufferLength; i++) {
      if (i < bassEnd) bassSum += dataArray[i];
      else if (i < midEnd) midSum += dataArray[i];
      else highSum += dataArray[i];
    }

    const bass = (bassSum / bassEnd || 0) * audioSettings.bassSensitivity;
    const mid = (midSum / (midEnd - bassEnd) || 0) * audioSettings.midSensitivity;
    const high = (highSum / (bufferLength - midEnd) || 0) * audioSettings.highSensitivity;
    const volume = ((bass + mid + high) / 3) * audioSettings.masterVolume;

    setAudioData({ bass, mid, high, volume, dataArray });
    rafRef.current = requestAnimationFrame(updateAudioData);
    
    // Randomly add logs on heavy bass hits
    if (bass > 200 && Math.random() > 0.95) {
       addRandomLog();
    }

  }, [analyser, audioSettings]);

  useEffect(() => {
    if (isPlaying && analyser) {
      updateAudioData();
    } else {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    }
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, analyser, updateAudioData]);

  // Sync monitor gain with settings and active audio source
  useEffect(() => {
    if (monitorGainRef.current) {
      if (sourceType === AudioSourceType.FILE) {
        monitorGainRef.current.gain.value = audioSettings.masterVolume;
      } else {
        monitorGainRef.current.gain.value = monitorAudio ? audioSettings.masterVolume : 0;
      }
    }
  }, [monitorAudio, audioSettings.masterVolume, sourceType]);

  // Clean up any active media stream on unmount
  useEffect(() => {
    return () => {
      if (activeStreamRef.current) {
        activeStreamRef.current.getTracks().forEach(t => t.stop());
      }
    };
  }, []);

  // Init Audio Context & Stream Destination (For recording & monitoring)
  const initAudioContext = () => {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const anal = ctx.createAnalyser();
    const dest = ctx.createMediaStreamDestination(); // For recording mixing
    const monitorGain = ctx.createGain();

    anal.fftSize = 1024;
    anal.smoothingTimeConstant = 0.85;

    // Connect to recorder stream destination
    anal.connect(dest);

    // Connect to speakers via monitor gain (for volume & passthrough control)
    anal.connect(monitorGain);
    monitorGain.connect(ctx.destination);

    setAudioContext(ctx);
    setAnalyser(anal);
    setMediaStreamDest(dest);
    monitorGainRef.current = monitorGain;

    return { ctx, anal, dest, monitorGain };
  };

  const handleMicInput = async () => {
    try {
      setIsLoading(true);
      const { ctx, anal, monitorGain } = initAudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      // Mic defaults to muted through speakers to prevent feedback howling
      monitorGain.gain.value = monitorAudio ? audioSettings.masterVolume : 0;

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (activeStreamRef.current) {
        activeStreamRef.current.getTracks().forEach(t => t.stop());
      }
      activeStreamRef.current = stream;

      const source = ctx.createMediaStreamSource(stream);
      source.connect(anal);

      stream.getTracks().forEach(track => {
        track.onended = () => {
          stopAudio();
        };
      });
      
      setSourceType(AudioSourceType.MICROPHONE);
      setIsPlaying(true);
      setIsLoading(false);
      setLogLines(prev => [
        ...prev.slice(-7),
        `[${new Date().toLocaleTimeString().split(' ')[0]}] MIC_ONLINE: READY`
      ]);
    } catch (err: any) {
      console.error("Mic access error:", err);
      setIsLoading(false);
      if (err.name !== 'NotAllowedError') {
        setSystemNotification({
          title: "MIC_ACCESS_DENIED",
          message: "Pristup mikrofonu je odbijen ili uređaj nije pronađen."
        });
      }
    }
  };

  const handleTabAudioInput = async () => {
    // Check if running inside iframe where display-capture is blocked by permissions policy
    if (!isDisplayCapturePermitted()) {
      setShowIframeModal(true);
      return;
    }

    try {
      setIsLoading(true);
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        setSystemNotification({
          title: "BROWSER_UNSUPPORTED",
          message: "Tvoj browser ne podržava getDisplayMedia (Tab Audio Capture). Pokušaj u Chrome, Edge ili Brave."
        });
        setIsLoading(false);
        return;
      }

      // Prompt user to select a browser tab with audio
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          displaySurface: 'browser',
        },
        audio: {
          suppressLocalAudioPlayback: false, // Ensure source tab continues playing audio
        },
        systemAudio: 'include',
        surfaceSwitching: 'include',
      } as any);

      const audioTracks = stream.getAudioTracks();
      if (!audioTracks || audioTracks.length === 0) {
        // User picked a window or forgot to check 'Share tab audio'
        stream.getTracks().forEach(t => t.stop());
        setIsLoading(false);
        setSystemNotification({
          title: "NO_AUDIO_TRACK_FOUND",
          message: "U browser popup prozoru OBAVEZNO označi kvačicu 'Share tab audio' / 'Also share tab audio' dole lijevo kada biraš tab!"
        });
        return;
      }

      // Stop any prior active streams
      if (activeStreamRef.current) {
        activeStreamRef.current.getTracks().forEach(t => t.stop());
      }
      activeStreamRef.current = stream;

      const { ctx, anal, monitorGain } = initAudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      // Muted through visualizer by default so Arnes doesn't hear a delayed double-echo
      // (The source tab is already playing through system speakers)
      monitorGain.gain.value = monitorAudio ? audioSettings.masterVolume : 0;

      const source = ctx.createMediaStreamSource(stream);
      source.connect(anal);

      // Auto-stop when user stops sharing via browser bar or closes tab
      stream.getTracks().forEach(track => {
        track.onended = () => {
          stopAudio();
        };
      });

      setSourceType(AudioSourceType.BROWSER_TAB);
      setIsPlaying(true);
      setIsLoading(false);

      const trackName = audioTracks[0].label || 'TAB_AUDIO_STREAM';
      setLogLines(prev => [
        ...prev.slice(-7),
        `[${new Date().toLocaleTimeString().split(' ')[0]}] TAB_CAPTURED: ${trackName.slice(0, 24)}`
      ]);
    } catch (err: any) {
      setIsLoading(false);
      // Catch permissions policy error gracefully without breaking execution
      const isPolicyError = 
        err.name === 'SecurityError' || 
        err.message?.includes('permissions policy') || 
        err.message?.includes('disallowed') ||
        err.message?.includes('permission');

      if (isPolicyError) {
        setShowIframeModal(true);
        return;
      }

      if (err.name === 'NotAllowedError' || err.name === 'AbortError') {
        // User cancelled popup dialog
        return;
      }

      setSystemNotification({
        title: "CAPTURE_ERROR",
        message: err.message || "Greška pri hvatanju zvuka sa taba."
      });
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadedFile(file);
    setIsLoading(true);
    if (activeStreamRef.current) {
      activeStreamRef.current.getTracks().forEach(t => t.stop());
      activeStreamRef.current = null;
    }

    const { ctx, anal, monitorGain } = initAudioContext();
    if (ctx.state === 'suspended') {
      ctx.resume();
    }
    // File audio must play through speakers
    monitorGain.gain.value = audioSettings.masterVolume;

    const url = URL.createObjectURL(file);
    
    if (audioRef.current) {
        audioRef.current.src = url;
        audioRef.current.load();
        
        const source = ctx.createMediaElementSource(audioRef.current);
        source.connect(anal);
        
        audioRef.current.play().then(() => {
            setIsPlaying(true);
            setIsLoading(false);
            setLogLines(prev => [
              ...prev.slice(-7),
              `[${new Date().toLocaleTimeString().split(' ')[0]}] FILE_LOADED: ${file.name.slice(0, 20)}`
            ]);
        }).catch(err => {
            console.error("Audio playback failed:", err);
            setIsLoading(false);
            setSystemNotification({
              title: "PLAYBACK_FAILED",
              message: "Audio playback failed. Please check audio format."
            });
        });
        setSourceType(AudioSourceType.FILE);
    } else {
        setIsLoading(false);
    }
    e.target.value = '';
  };

  const openYouTubeExporter = (fileOverride?: File) => {
    if (fileOverride) {
      setUploadedFile(fileOverride);
    }
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
    setShowYouTubeModal(true);
  };

  const handleYouTubeFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    openYouTubeExporter(file);
    setLogLines(prev => [
      ...prev.slice(-7),
      `[${new Date().toLocaleTimeString().split(' ')[0]}] YT_STUDIO: ${file.name.slice(0, 22)}`
    ]);
    e.target.value = '';
  };

  const stopAudio = () => {
    setIsPlaying(false);
    setSourceType(null);
    if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
    }
    if (activeStreamRef.current) {
        activeStreamRef.current.getTracks().forEach(t => t.stop());
        activeStreamRef.current = null;
    }
    if (isRecording) {
      stopRecording();
    }
  };

  const addRandomLog = () => {
      const randomLine = LYRICS_LOG[Math.floor(Math.random() * LYRICS_LOG.length)];
      setLogLines(prev => {
          const newLogs = [...prev, `[${new Date().toLocaleTimeString().split(' ')[0]}] ${randomLine}`];
          return newLogs.slice(-8); 
      });
  };

  // Recording Logic
  const startRecording = (settings: RecorderSettings) => {
    if (!canvasRef.current || !mediaStreamDest) {
      setSystemNotification({
        title: "CAPTURE_NOT_READY",
        message: "Vizualizator ili audio stream još nisu spremni za snimanje."
      });
      return;
    }

    try {
      // 1. Capture Video Stream from Canvas
      const videoStream = canvasRef.current.captureStream(settings.fps);
      const videoTrack = videoStream.getVideoTracks()[0];

      // 2. Capture Audio Stream from Node
      const audioTrack = mediaStreamDest.stream.getAudioTracks()[0];

      // 3. Combine
      const combinedStream = new MediaStream([videoTrack]);
      if (audioTrack) combinedStream.addTrack(audioTrack);

      // 4. Initialize Recorder
      const recorder = new MediaRecorder(combinedStream, {
        mimeType: settings.mimeType,
        videoBitsPerSecond: settings.videoBitsPerSecond,
      });

      recordingChunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          recordingChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = () => {
        const blob = new Blob(recordingChunksRef.current, { type: settings.mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = url;
        const fileExt = settings.mimeType.includes('mp4') ? 'mp4' : 'webm';
        a.download = `BRZI_ARZI_CAPTURE_${Date.now()}.${fileExt}`;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          document.body.removeChild(a);
          window.URL.revokeObjectURL(url);
        }, 100);
      };

      recorder.start(100); // Collect 100ms chunks
      mediaRecorderRef.current = recorder;
      setIsRecording(true);
      
      // Timer
      const startTime = Date.now();
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingTime(Date.now() - startTime);
      }, 50);

    } catch (e) {
      console.error("Recording failed", e);
      setSystemNotification({
        title: "RECORDING_FAILED",
        message: "Nije moguće pokrenuti snimanje. Provjeri izabrani kodek ili browser dozvole."
      });
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
    }
    setIsRecording(false);
    setRecordingTime(0);
  };

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-black text-green-500 font-mono select-none">
      {/* Hidden Audio Element for File Playback */}
      <audio ref={audioRef} loop crossOrigin="anonymous" className="hidden" />

      {/* 3D Visualizer Background */}
      <Visualizer ref={canvasRef} audioData={audioData} isPlaying={isPlaying} theme={theme} />

      {/* Scanline Overlay (Not recorded) */}
      <div className="absolute inset-0 z-10 pointer-events-none scanline opacity-30"></div>
      
      {/* Vignette (Not recorded) */}
      <div className="absolute inset-0 z-10 pointer-events-none bg-[radial-gradient(circle,transparent_60%,rgba(0,0,0,0.9)_100%)]"></div>

      {/* Recording Overlay UI - Only visible when NOT recording or specifically designed to NOT obstruct visuals too much */}
      <RecorderPanel 
        isRecording={isRecording}
        onStartRecording={startRecording}
        onStopRecording={stopRecording}
        recordingTime={recordingTime}
      />

      {/* UI Overlay */}
      <div className={`absolute inset-0 z-20 flex flex-col justify-between p-8 pointer-events-none transition-opacity duration-300 ${isRecording ? 'opacity-40' : 'opacity-100'}`}>
        
        {/* Header */}
        <div className="flex justify-between items-start">
            <div>
                <GlitchText text="BRZI ARZI //" as="h1" className="text-5xl font-black tracking-tighter text-white drop-shadow-[0_0_10px_rgba(0,255,0,0.8)]" />
                <div className="text-sm mt-1 text-green-400 opacity-80 animate-pulse flex items-center gap-2">
                    <span>PROTOCOL: GLITCHCORE_V1</span>
                    {sourceType && (
                        <span className="text-[10px] px-2 py-0.5 border border-cyan-500 bg-cyan-950/80 text-cyan-300 font-bold uppercase tracking-widest shadow-[0_0_8px_rgba(0,255,255,0.4)]">
                            SRC: {sourceType === AudioSourceType.BROWSER_TAB ? 'BROWSER_TAB_STREAM' : sourceType}
                        </span>
                    )}
                </div>
            </div>
            <div className="text-right hidden md:flex items-center gap-3">
                <button
                    onClick={() => openYouTubeExporter()}
                    title="Upload an audio file and render a YouTube-ready MP4/WebM video"
                    className="flex items-center gap-1.5 px-2.5 py-1.5 pointer-events-auto border border-fuchsia-500/80 bg-fuchsia-950/40 hover:bg-fuchsia-900/60 text-fuchsia-300 hover:text-white rounded text-xs font-bold transition-all shadow-[0_0_12px_rgba(255,0,255,0.28)] hover:scale-105 cursor-pointer"
                >
                    <Film className="w-3.5 h-3.5" />
                    <span>YOUTUBE_EXPORT</span>
                </button>
                <a 
                    href={typeof window !== 'undefined' ? window.location.href : '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="FULL STANDALONE TAB: Otvori u punom tabu (zaobilazi iframe restrikcije za Tab Capture & max FPS)"
                    className="flex items-center gap-1.5 px-2.5 py-1.5 pointer-events-auto border border-cyan-500/70 bg-cyan-950/40 hover:bg-cyan-900/70 text-cyan-300 hover:text-white rounded text-xs font-bold transition-all shadow-[0_0_12px_rgba(0,255,255,0.3)] hover:scale-105"
                >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>FULL_TAB_MODE</span>
                </a>
                <div>
                    <div className="text-xs text-green-600">FPS: 60.0</div>
                    <div className="text-xs text-green-600">DSP: ACTIVE</div>
                    {isRecording && <div className="text-xs text-red-500 font-bold animate-pulse">OUTPUT: WRITING...</div>}
                </div>
                {isPlaying && (
                    <button 
                        onClick={() => setShowSettings(!showSettings)}
                        className="p-2 pointer-events-auto border border-green-600 bg-black/50 hover:bg-green-900/30 text-green-500 rounded transition-all shadow-[0_0_10px_rgba(0,255,0,0.2)]"
                        title="TOGGLE SETTINGS"
                    >
                        <Settings2 className="w-4 h-4" />
                    </button>
                )}
            </div>
        </div>

        {/* Settings Panel */}
        {showSettings && isPlaying && (
            <div className="absolute top-24 right-8 w-64 bg-black/80 border border-green-600 p-4 pointer-events-auto backdrop-blur-md z-50 shadow-[0_0_20px_rgba(0,0,0,0.8)]">
                <h3 className="text-sm font-bold mb-4 border-b border-green-800 pb-2 flex justify-between items-center">
                    <span>AUDIO SENSITIVITY</span>
                    <button onClick={() => setShowSettings(false)} className="text-xs text-green-700 hover:text-green-400">✕</button>
                </h3>
                
                <div className="space-y-4 text-xs">
                    <div>
                        <label className="flex justify-between mb-1">
                            <span>BASS</span>
                            <span>{audioSettings.bassSensitivity.toFixed(1)}x</span>
                        </label>
                        <input type="range" min="0" max="3" step="0.1" value={audioSettings.bassSensitivity} onChange={(e) => setAudioSettings({...audioSettings, bassSensitivity: parseFloat(e.target.value)})} className="w-full accent-green-500" />
                    </div>
                    <div>
                        <label className="flex justify-between mb-1">
                            <span>MID</span>
                            <span>{audioSettings.midSensitivity.toFixed(1)}x</span>
                        </label>
                        <input type="range" min="0" max="3" step="0.1" value={audioSettings.midSensitivity} onChange={(e) => setAudioSettings({...audioSettings, midSensitivity: parseFloat(e.target.value)})} className="w-full accent-green-500" />
                    </div>
                    <div>
                        <label className="flex justify-between mb-1">
                            <span>HIGH</span>
                            <span>{audioSettings.highSensitivity.toFixed(1)}x</span>
                        </label>
                        <input type="range" min="0" max="3" step="0.1" value={audioSettings.highSensitivity} onChange={(e) => setAudioSettings({...audioSettings, highSensitivity: parseFloat(e.target.value)})} className="w-full accent-green-500" />
                    </div>
                    <div>
                        <label className="flex justify-between mb-1">
                            <span>MASTER VOL</span>
                            <span>{audioSettings.masterVolume.toFixed(1)}x</span>
                        </label>
                        <input type="range" min="0" max="3" step="0.1" value={audioSettings.masterVolume} onChange={(e) => setAudioSettings({...audioSettings, masterVolume: parseFloat(e.target.value)})} className="w-full accent-green-500" />
                    </div>
                </div>

                {(sourceType === AudioSourceType.BROWSER_TAB || sourceType === AudioSourceType.MICROPHONE) && (
                    <div className="mt-4 pt-3 border-t border-green-800 text-xs">
                        <label className="flex items-center justify-between cursor-pointer">
                            <span className="font-bold">PASSTHROUGH (LISTEN)</span>
                            <input 
                                type="checkbox" 
                                checked={monitorAudio} 
                                onChange={(e) => setMonitorAudio(e.target.checked)}
                                className="accent-green-500 w-4 h-4 cursor-pointer"
                            />
                        </label>
                        <p className="text-[10px] text-green-600 mt-1">
                            {monitorAudio ? 'Playing sound to speakers. (Might cause echo if tab is already audible).' : 'Muted through visualizer to prevent double audio echo.'}
                        </p>
                    </div>
                )}

                <h3 className="text-sm font-bold mt-6 mb-4 border-b border-green-800 pb-2">VISUAL THEME</h3>
                <div className="flex flex-col gap-2 text-xs">
                    <button onClick={() => setTheme(ThemeType.GLITCH_ART)} className={`p-2 border ${theme === ThemeType.GLITCH_ART ? 'bg-green-600 text-black border-green-500' : 'border-green-800 hover:bg-green-900/30'}`}>GLITCH ART</button>
                    <button onClick={() => setTheme(ThemeType.ORGANIC_FLUID)} className={`p-2 border ${theme === ThemeType.ORGANIC_FLUID ? 'bg-green-600 text-black border-green-500' : 'border-green-800 hover:bg-green-900/30'}`}>ORGANIC FLUID</button>
                    <button onClick={() => setTheme(ThemeType.GEOMETRIC_FRACTAL)} className={`p-2 border ${theme === ThemeType.GEOMETRIC_FRACTAL ? 'bg-green-600 text-black border-green-500' : 'border-green-800 hover:bg-green-900/30'}`}>GEOMETRIC FRACTAL</button>
                </div>
            </div>
        )}

        {/* Center Prompt - only if idle */}
        {!isPlaying && (
            <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 text-center pointer-events-auto">
                <div className="border border-green-500 bg-black/85 p-6 backdrop-blur-md max-w-md w-[420px] shadow-[0_0_25px_rgba(0,255,0,0.25)]">
                    {isLoading ? (
                        <div className="flex flex-col items-center justify-center py-8">
                            <Loader2 className="w-12 h-12 text-cyan-400 animate-spin mb-4" />
                            <div className="text-cyan-300 font-bold animate-pulse tracking-wider">HOOKING AUDIO INTERFACE...</div>
                            <div className="text-xs text-gray-400 mt-2">Checking stream routing & frequencies</div>
                        </div>
                    ) : (
                        <>
                            <AlertTriangle className="w-10 h-10 text-yellow-500 mx-auto mb-3 animate-bounce" />
                            <GlitchText text="INITIATE SEQUENCE" as="h2" className="text-2xl mb-5 text-white text-center" />
                            
                            <div className="flex flex-col gap-3">
                                {/* Option 1: Browser Tab Audio Capture */}
                                <button 
                                    onClick={handleTabAudioInput}
                                    className="flex flex-col items-center justify-center py-3.5 px-4 bg-cyan-950/40 hover:bg-cyan-900/60 border-2 border-cyan-400 hover:border-cyan-300 cursor-pointer transition-all hover:scale-[1.02] active:scale-95 text-cyan-300 hover:text-white shadow-[0_0_15px_rgba(0,255,255,0.25)] group"
                                >
                                    <div className="flex items-center gap-2 text-sm font-bold tracking-wider">
                                        <Radio className="w-4 h-4 group-hover:animate-pulse text-cyan-400" />
                                        <span>CAPTURE_TAB_AUDIO</span>
                                        {!isDisplayCapturePermitted() && (
                                            <span className="text-[9px] bg-cyan-400 text-black px-1.5 py-0.5 font-black uppercase tracking-wider flex items-center gap-1">
                                                <ExternalLink className="w-2.5 h-2.5" /> STANDALONE
                                            </span>
                                        )}
                                    </div>
                                    <span className="text-[10px] text-cyan-400/80 uppercase tracking-widest mt-1">
                                        {!isDisplayCapturePermitted() ? 'Iframe restrikcija — klikni za otvaranje u novom tabu' : 'Suno / YouTube / Spotify / SoundCloud Tab'}
                                    </span>
                                </button>

                                <div className="flex items-center gap-2 my-0.5">
                                    <div className="h-[1px] bg-green-900/60 flex-1"></div>
                                    <span className="text-[9px] text-gray-500 font-bold tracking-widest">OR LOCAL INPUTS</span>
                                    <div className="h-[1px] bg-green-900/60 flex-1"></div>
                                </div>

                                {/* Option 2: Direct Upload -> Render & Download for YouTube */}
                                <label className="flex flex-col items-center justify-center py-3 px-4 bg-fuchsia-950/40 hover:bg-fuchsia-900/60 border-2 border-fuchsia-400 hover:border-fuchsia-300 cursor-pointer transition-all hover:scale-[1.02] active:scale-95 text-fuchsia-200 hover:text-white shadow-[0_0_15px_rgba(255,0,255,0.24)] group">
                                    <div className="flex items-center gap-2 text-xs font-black tracking-wider">
                                        <Film className="w-4 h-4 text-fuchsia-400 group-hover:animate-pulse" />
                                        <span>UPLOAD → YOUTUBE VIDEO (.MP4)</span>
                                    </div>
                                    <span className="text-[10px] text-fuchsia-300/80 uppercase tracking-widest mt-0.5">
                                        Render 1080p / 4K / Shorts with audio & download
                                    </span>
                                    <input
                                        type="file"
                                        accept="audio/*"
                                        onChange={handleYouTubeFilePick}
                                        ref={youtubeFileInputRef}
                                        className="hidden"
                                    />
                                </label>

                                {/* Option 3: Upload Audio File (Live Playback) */}
                                <label className="flex items-center justify-center gap-2 px-4 py-2.5 bg-green-900/30 hover:bg-green-700/50 border border-green-600 cursor-pointer transition-all hover:scale-[1.02] active:scale-95 group text-green-400 hover:text-green-200 text-xs font-bold">
                                    <Upload className="w-4 h-4 group-hover:animate-ping" />
                                    <span>UPLOAD_AUDIO_FILE (PLAY LIVE)</span>
                                    <input 
                                        type="file" 
                                        accept="audio/*" 
                                        onChange={handleFileUpload} 
                                        ref={fileInputRef}
                                        className="hidden" 
                                    />
                                </label>

                                {/* Option 3: Microphone */}
                                <button 
                                    onClick={handleMicInput}
                                    className="flex items-center justify-center gap-2 px-4 py-2.5 bg-red-900/20 hover:bg-red-700/40 border border-red-700 cursor-pointer transition-all hover:scale-[1.02] active:scale-95 text-red-400 hover:text-red-200 text-xs font-bold"
                                >
                                    <Mic className="w-4 h-4" />
                                    <span>ACTIVATE_MICROPHONE</span>
                                </button>
                            </div>

                            <div className="mt-4 pt-3 border-t border-green-950 text-[10px] text-green-600/80 text-center leading-relaxed">
                                💡 <span className="text-green-400">Tab Audio Tip:</span> In browser popup, pick <span className="text-white">"Chrome Tab"</span> and check <span className="text-cyan-300">"Share tab audio"</span>!
                            </div>
                        </>
                    )}
                </div>
            </div>
        )}

        {/* Playback Controls (Bottom Right) */}
        {isPlaying && (
             <div className="absolute bottom-8 right-8 pointer-events-auto flex flex-col gap-3 items-end">
                {/* Recorder Panel Button injects itself via fixed positioning in RecorderPanel.tsx */}

                {sourceType === AudioSourceType.FILE && uploadedFile && (
                    <button
                        onClick={() => openYouTubeExporter(uploadedFile)}
                        title="Render this uploaded audio track as a YouTube-ready video file"
                        className="flex items-center gap-2 px-3.5 py-2 border border-fuchsia-400 bg-fuchsia-950/80 hover:bg-fuchsia-800/80 text-fuchsia-200 hover:text-white text-xs font-black uppercase transition-all backdrop-blur-md shadow-[0_0_15px_rgba(255,0,255,0.35)] cursor-pointer"
                    >
                        <Film className="w-3.5 h-3.5" />
                        <span>RENDER FOR YOUTUBE</span>
                    </button>
                )}

                {(sourceType === AudioSourceType.BROWSER_TAB || sourceType === AudioSourceType.MICROPHONE) && (
                    <button 
                        onClick={() => setMonitorAudio(!monitorAudio)}
                        title={monitorAudio ? "Passthrough Active: Click to Mute speakers" : "Passthrough Muted: Click to Listen through speakers"}
                        className={`flex items-center gap-2 px-3 py-1.5 border text-xs font-bold uppercase transition-all backdrop-blur-md ${
                            monitorAudio 
                                ? 'border-yellow-400 bg-yellow-950/80 text-yellow-300 shadow-[0_0_10px_rgba(255,255,0,0.3)]' 
                                : 'border-green-800 bg-black/80 text-green-600 hover:text-green-400 hover:border-green-600'
                        }`}
                    >
                        {monitorAudio ? <Volume2 className="w-3.5 h-3.5 text-yellow-400" /> : <VolumeX className="w-3.5 h-3.5" />}
                        <span>PASSTHROUGH: {monitorAudio ? 'ON' : 'MUTED'}</span>
                    </button>
                )}
                
                <button 
                    onClick={stopAudio}
                    title="STOP AUDIO STREAM"
                    className="p-4 border border-red-500 bg-black hover:bg-red-900/20 text-red-500 rounded-full transition-all hover:scale-110 active:scale-95 shadow-[0_0_15px_rgba(255,0,0,0.4)]"
                >
                    <Square className="w-6 h-6 fill-current" />
                </button>
             </div>
        )}

        {/* Lyrics / Status Log (Bottom Left) */}
        <div className="max-w-md w-full pointer-events-auto">
            <div className="border-l-2 border-green-600 pl-4 bg-black/50 backdrop-blur-sm py-2">
                <div className="text-xs text-green-800 mb-2 font-bold tracking-widest">SYSTEM_LOG</div>
                <div className="flex flex-col gap-1 text-sm font-bold text-green-300 h-40 justify-end overflow-hidden mb-2">
                    {logLines.map((line, i) => (
                        <div key={i} className={`opacity-${(i / logLines.length) * 100 + 20} ${i === logLines.length - 1 ? 'text-white text-base glitch-active' : ''}`}>
                            {`> ${line}`}
                        </div>
                    ))}
                </div>
                {isPlaying && (
                    <form onSubmit={(e) => {
                        e.preventDefault();
                        if (manualLyric.trim()) {
                            setLogLines(prev => [...prev.slice(-7), `[MANUAL] ${manualLyric}`]);
                            setManualLyric("");
                        }
                    }} className="flex gap-2">
                        <input 
                            type="text" 
                            value={manualLyric}
                            onChange={(e) => setManualLyric(e.target.value)}
                            placeholder="INJECT LYRIC..." 
                            className="bg-black/50 border border-green-800 text-green-400 text-xs p-2 w-full focus:outline-none focus:border-green-500"
                        />
                        <button type="submit" className="bg-green-900/50 border border-green-600 text-green-400 px-3 text-xs hover:bg-green-700">INJECT</button>
                    </form>
                )}
            </div>
        </div>

      </div>

      {/* Reactive Overlay Elements (Flash on Bass) */}
      <div 
        className="absolute inset-0 pointer-events-none bg-white mix-blend-overlay transition-opacity duration-75 z-30"
        style={{ opacity: audioData.bass > 200 ? 0.3 : 0 }}
      ></div>
      
      {/* Heavy Glitch Overlay on Drop */}
      {audioData.volume > 200 && audioData.bass > 220 && (
          <div className="absolute inset-0 pointer-events-none z-40 flex items-center justify-center">
              <h1 className="text-9xl font-black text-transparent bg-clip-text bg-gradient-to-r from-red-500 to-blue-500 animate-pulse tracking-tighter mix-blend-difference transform scale-150">
                  WHIMSY++
              </h1>
          </div>
      )}

      {/* System Toast Notification */}
      {systemNotification && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-50 max-w-md w-[92%] pointer-events-auto">
          <div className="border border-red-500 bg-black/95 text-red-400 p-4 shadow-[0_0_30px_rgba(255,0,0,0.4)] flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5 animate-pulse" />
              <div>
                <div className="text-xs font-black tracking-widest text-white uppercase">{systemNotification.title}</div>
                <div className="text-xs font-mono text-gray-300 mt-1 leading-normal">{systemNotification.message}</div>
              </div>
            </div>
            <button 
              onClick={() => setSystemNotification(null)}
              className="text-gray-500 hover:text-white font-bold text-sm px-1.5 py-0.5 border border-gray-800 hover:border-gray-600"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Browser Iframe Sandbox Restriction Modal */}
      {showIframeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 backdrop-blur-md p-4 pointer-events-auto">
          <div className="border-2 border-cyan-400 bg-black/95 p-6 max-w-lg w-full shadow-[0_0_40px_rgba(0,255,255,0.4)] relative text-left">
            <button 
              onClick={() => setShowIframeModal(false)}
              className="absolute top-4 right-4 text-gray-500 hover:text-white text-sm font-bold px-2 py-1 border border-gray-800 hover:border-gray-600"
            >
              ✕
            </button>

            <div className="flex items-center gap-3 text-cyan-400 mb-3">
              <AlertTriangle className="w-6 h-6 text-yellow-400 animate-bounce" />
              <h3 className="text-base font-black tracking-wider text-white">BROWSER IFRAME RESTRICTION DETECTED</h3>
            </div>

            <div className="space-y-3 text-xs font-mono text-gray-300 leading-relaxed mb-6">
              <p>
                Google AI Studio pokreće live preview unutar zaštićenog <span className="text-cyan-400 font-bold">&lt;iframe&gt;</span> elementa.
              </p>
              <div className="p-3 border border-red-900/60 bg-red-950/40 text-red-300 text-[11px] leading-relaxed">
                <span className="font-bold text-red-400">CHROME PERMISSIONS POLICY:</span> Pristup funkciji <code className="text-pink-300 font-bold">display-capture</code> (Tab Audio) je blokiran unutar preview iframe-a radi browser sigurnosti.
              </div>
              <p className="text-green-400 font-bold">
                ⚡ RJEŠENJE: Otvori aplikaciju direktno u novom tabu (gdje nema iframe restrikcija) i Tab Audio Capture radi trenutno i bez grešaka!
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-3">
              <a 
                href={typeof window !== 'undefined' ? window.location.href : '#'} 
                target="_blank" 
                rel="noopener noreferrer"
                onClick={() => setShowIframeModal(false)}
                className="flex-1 flex items-center justify-center gap-2 py-3 px-4 bg-cyan-500 hover:bg-cyan-400 text-black font-black text-xs uppercase tracking-wider transition-all shadow-[0_0_20px_rgba(0,255,255,0.6)] hover:scale-[1.02] text-center"
              >
                <ExternalLink className="w-4 h-4" />
                <span>OTVORI U NOVOM TABU (PUNI REŽIM) ↗</span>
              </a>
              <button 
                onClick={() => setShowIframeModal(false)}
                className="py-3 px-4 text-xs text-gray-400 hover:text-white border border-gray-800 hover:border-gray-600 font-mono text-center"
              >
                ZATVORI
              </button>
            </div>
          </div>
        </div>
      )}

      {/* YouTube Offline Render Studio Modal */}
      <YouTubeExporterModal
        isOpen={showYouTubeModal}
        onClose={() => setShowYouTubeModal(false)}
        initialFile={uploadedFile}
        initialTheme={theme}
        initialAudioSettings={audioSettings}
        onFileSelected={(file) => setUploadedFile(file)}
      />

    </div>
  );
};

export default App;
