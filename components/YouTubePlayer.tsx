"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";

const YT_IFRAME_API_SRC = "https://www.youtube.com/iframe_api";
const SEEK_THRESHOLD_SECONDS = 1.5;
const SEEK_COOLDOWN_MS = 1000;
const AUTOPLAY_WATCHDOG_MS = 5000;
const API_LOAD_TIMEOUT_MS = 12000;
const API_POLL_INTERVAL_MS = 100;

const YT_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

interface YTPlayerEvent<T = unknown> {
  target: YTPlayer;
  data: T;
}

interface YTPlayerOptions {
  width?: string | number;
  height?: string | number;
  videoId?: string;
  playerVars?: {
    autoplay?: 0 | 1;
    controls?: 0 | 1;
    enablejsapi?: 0 | 1;
    origin?: string;
    playsinline?: 0 | 1;
    start?: number;
  };
  events?: {
    onReady?: (event: YTPlayerEvent<void>) => void;
    onStateChange?: (event: YTPlayerEvent<number>) => void;
    onError?: (event: YTPlayerEvent<number>) => void;
    onAutoplayBlocked?: (event: YTPlayerEvent<void>) => void;
  };
}

interface YTPlayer {
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume: (volume: number) => void;
  getVolume: () => number;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  loadVideoById: (options: { videoId: string; startSeconds?: number }) => void;
  cueVideoById: (options: { videoId: string; startSeconds?: number }) => void;
  destroy: () => void;
}

interface YTNamespace {
  Player: new (element: HTMLElement | string, options: YTPlayerOptions) => YTPlayer;
  PlayerState?: typeof YT_STATE;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export interface YouTubePlayerProps {
  /** YouTube video ID to load and play. */
  videoId: string | null;
  /** Desired playback state controlled by the parent. */
  playing: boolean;
  /** Target playback position in seconds. */
  position: number;
  /** Playback volume in the 0–1 range. */
  volume: number;
  /** Fired once the YouTube player instance is ready for API calls. */
  onReady?: () => void;
  /** Fired when playback finishes. */
  onEnded?: () => void;
  /** Fired when the YouTube player reports an error or fails to load. */
  onError?: (code: number, message: string) => void;
  /** Fired when the player enters the buffering state. */
  onBuffering?: () => void;
  /** Fired when playback starts or resumes. */
  onPlaying?: () => void;
  /** Fired when playback pauses. */
  onPaused?: () => void;
  /** Fired when the browser blocks autoplay so the parent can prompt for interaction. */
  onAutoplayBlocked?: () => void;
  /** Optional wrapper class name. */
  className?: string;
}

let apiLoadPromise: Promise<YTNamespace> | null = null;

/**
 * Loads the official YouTube IFrame Player API once per page, chaining onto any
 * pre-existing ready callback and avoiding duplicate <script> tags.
 */
function loadYouTubeIframeAPI(): Promise<YTNamespace> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("YouTube IFrame API requires a browser environment"));
  }

  if (window.YT?.Player) {
    return Promise.resolve(window.YT);
  }

  if (apiLoadPromise) {
    return apiLoadPromise;
  }

  apiLoadPromise = new Promise<YTNamespace>((resolve, reject) => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let pollId: ReturnType<typeof setInterval> | null = null;
    let cleanupListeners: (() => void) | null = null;
    let createdScript: HTMLScriptElement | null = null;
    const prevReady = window.onYouTubeIframeAPIReady;

    const cleanup = () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (pollId !== null) {
        clearInterval(pollId);
        pollId = null;
      }
      cleanupListeners?.();
      cleanupListeners = null;
    };

    const finishReady = () => {
      if (settled) return;
      if (window.YT?.Player) {
        settled = true;
        cleanup();
        resolve(window.YT);
      }
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      apiLoadPromise = null;
      reject(new Error(message));
    };

    timeoutId = setTimeout(() => {
      createdScript?.remove();
      fail("Timed out waiting for YouTube IFrame API");
    }, API_LOAD_TIMEOUT_MS);

    // Detect API readiness even if an existing <script> already fired its load event.
    pollId = setInterval(() => {
      if (window.YT?.Player) {
        finishReady();
      }
    }, API_POLL_INTERVAL_MS);

    window.onYouTubeIframeAPIReady = () => {
      try {
        prevReady?.();
      } finally {
        if (window.YT?.Player) {
          finishReady();
        } else {
          fail("YouTube IFrame API ready callback fired without YT.Player");
        }
      }
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src^="${YT_IFRAME_API_SRC}"]`
    );

    if (existingScript) {
      const onLoad = () => finishReady();
      const onError = () => fail("Failed to load YouTube IFrame API script");
      existingScript.addEventListener("load", onLoad, { once: true });
      existingScript.addEventListener("error", onError, { once: true });
      cleanupListeners = () => {
        existingScript.removeEventListener("load", onLoad);
        existingScript.removeEventListener("error", onError);
      };

      if (window.YT?.Player) {
        finishReady();
      }
      return;
    }

    const script = document.createElement("script");
    createdScript = script;
    script.src = YT_IFRAME_API_SRC;
    script.async = true;

    const onError = () => {
      script.remove();
      fail("Failed to load YouTube IFrame API script");
    };
    script.addEventListener("error", onError, { once: true });
    cleanupListeners = () => {
      script.removeEventListener("error", onError);
    };

    (document.head ?? document.body).appendChild(script);
  });

  return apiLoadPromise;
}

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  return Math.min(1, Math.max(0, volume));
}

function normalizePosition(position: number): number {
  if (!Number.isFinite(position) || position < 0) return 0;
  return position;
}

function describeYouTubeError(code: number): string {
  switch (code) {
    case 2:
      return "Invalid YouTube video ID or player parameter";
    case 5:
      return "YouTube HTML5 player error";
    case 100:
      return "Video not found, removed, or private";
    case 101:
    case 150:
      return "Video owner does not allow embedded playback";
    default:
      return `YouTube player error (code ${code})`;
  }
}

function applyPlayerVolume(player: YTPlayer, volume: number): void {
  const clamped = clampVolume(volume);
  const ytVolume = Math.round(clamped * 100);
  player.setVolume(ytVolume);
  if (clamped === 0) {
    if (!player.isMuted()) player.mute();
  } else if (player.isMuted()) {
    player.unMute();
  }
}

/**
 * Isolated responsive YouTube IFrame Player API component.
 * Renders a visible 16:9 player (>= 200x200) with official YouTube controls,
 * branding, and ads intact, synchronized to parent playback props.
 */
export default function YouTubePlayer({
  videoId,
  playing,
  position,
  volume,
  onReady,
  onEnded,
  onError,
  onBuffering,
  onPlaying,
  onPaused,
  onAutoplayBlocked,
  className,
}: YouTubePlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayer | null>(null);
  const playerReadyRef = useRef(false);
  const loadedVideoIdRef = useRef<string | null>(null);

  const videoIdRef = useRef(videoId);
  const playingRef = useRef(playing);
  const positionRef = useRef(position);
  const volumeRef = useRef(volume);

  const onReadyRef = useRef(onReady);
  const onEndedRef = useRef(onEnded);
  const onErrorRef = useRef(onError);
  const onBufferingRef = useRef(onBuffering);
  const onPlayingRef = useRef(onPlaying);
  const onPausedRef = useRef(onPaused);
  const onAutoplayBlockedRef = useRef(onAutoplayBlocked);

  const lastSeekAtRef = useRef(0);
  const lastSeekTargetRef = useRef(0);
  const lastLoadAtRef = useRef(0);

  const awaitingPlayRef = useRef(false);
  const blockedReportedRef = useRef(false);
  const autoplayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  // Keep latest props and callbacks accessible to async YT event handlers and ordered effects.
  useEffect(() => {
    videoIdRef.current = videoId;
    playingRef.current = playing;
    positionRef.current = position;
    volumeRef.current = volume;
    onReadyRef.current = onReady;
    onEndedRef.current = onEnded;
    onErrorRef.current = onError;
    onBufferingRef.current = onBuffering;
    onPlayingRef.current = onPlaying;
    onPausedRef.current = onPaused;
    onAutoplayBlockedRef.current = onAutoplayBlocked;
  });

  const clearAutoplayWatchdog = useCallback(() => {
    if (autoplayTimerRef.current !== null) {
      clearTimeout(autoplayTimerRef.current);
      autoplayTimerRef.current = null;
    }
  }, []);

  const reportAutoplayBlocked = useCallback(() => {
    clearAutoplayWatchdog();
    awaitingPlayRef.current = false;
    setAutoplayBlocked(true);
    if (!blockedReportedRef.current) {
      blockedReportedRef.current = true;
      onAutoplayBlockedRef.current?.();
    }
  }, [clearAutoplayWatchdog]);

  const armAutoplayWatchdog = useCallback(() => {
    clearAutoplayWatchdog();
    awaitingPlayRef.current = true;
    autoplayTimerRef.current = setTimeout(() => {
      autoplayTimerRef.current = null;
      const player = playerRef.current;
      if (!player || !playerReadyRef.current || !playingRef.current || !loadedVideoIdRef.current) {
        awaitingPlayRef.current = false;
        return;
      }
      try {
        const state = player.getPlayerState();
        if (state === YT_STATE.PLAYING) {
          awaitingPlayRef.current = false;
          return;
        }
        // Still loading/buffering; wait another cycle instead of falsely reporting blocked.
        if (state === YT_STATE.BUFFERING) {
          armAutoplayWatchdog();
          return;
        }
        if (
          state === YT_STATE.UNSTARTED ||
          state === YT_STATE.CUED ||
          state === YT_STATE.PAUSED
        ) {
          reportAutoplayBlocked();
        }
      } catch {
        awaitingPlayRef.current = false;
      }
    }, AUTOPLAY_WATCHDOG_MS);
  }, [clearAutoplayWatchdog, reportAutoplayBlocked]);

  const seekPlayer = useCallback((player: YTPlayer, targetSeconds: number) => {
    const target = normalizePosition(targetSeconds);
    lastSeekAtRef.current = performance.now();
    lastSeekTargetRef.current = target;
    player.seekTo(target, true);
  }, []);

  const loadOrCueVideo = useCallback(
    (player: YTPlayer, nextId: string, startSeconds: number, shouldPlay: boolean) => {
      const start = normalizePosition(startSeconds);
      loadedVideoIdRef.current = nextId;
      lastLoadAtRef.current = performance.now();
      lastSeekAtRef.current = lastLoadAtRef.current;
      lastSeekTargetRef.current = start;
      blockedReportedRef.current = false;
      setAutoplayBlocked(false);

      if (shouldPlay) {
        armAutoplayWatchdog();
        player.loadVideoById({ videoId: nextId, startSeconds: start });
      } else {
        clearAutoplayWatchdog();
        awaitingPlayRef.current = false;
        player.cueVideoById({ videoId: nextId, startSeconds: start });
      }
    },
    [armAutoplayWatchdog, clearAutoplayWatchdog]
  );

  // Create a single YT.Player instance on mount and destroy it cleanly on unmount.
  useEffect(() => {
    let cancelled = false;

    loadYouTubeIframeAPI()
      .then((YT) => {
        const container = containerRef.current;
        if (cancelled || !container || playerRef.current) return;

        // YT.Player replaces its target node with an <iframe>; keep containerRef owned by React.
        const mountNode = document.createElement("div");
        mountNode.className = "h-full w-full";
        container.replaceChildren(mountNode);

        const initialId = videoIdRef.current?.trim() || null;
        loadedVideoIdRef.current = initialId;
        if (initialId) {
          lastLoadAtRef.current = performance.now();
        }

        const player = new YT.Player(mountNode, {
          width: "100%",
          height: "100%",
          videoId: initialId ?? undefined,
          playerVars: {
            controls: 1,
            enablejsapi: 1,
            playsinline: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              if (cancelled || playerRef.current !== player) return;
              playerReadyRef.current = true;

              try {
                applyPlayerVolume(player, volumeRef.current);

                const latestId = videoIdRef.current?.trim() || null;
                if (latestId !== loadedVideoIdRef.current) {
                  if (latestId) {
                    loadOrCueVideo(player, latestId, positionRef.current, playingRef.current);
                  } else {
                    loadedVideoIdRef.current = null;
                    player.stopVideo();
                  }
                } else if (latestId) {
                  const initialPos = normalizePosition(positionRef.current);
                  if (initialPos > 0) {
                    seekPlayer(player, initialPos);
                  }
                  if (playingRef.current) {
                    armAutoplayWatchdog();
                    player.playVideo();
                  }
                }
              } catch {
                // Ignore transient player state errors during setup/teardown races.
              }

              onReadyRef.current?.();
            },
            onStateChange: (event) => {
              if (cancelled || playerRef.current !== player) return;
              const state = event.data;

              switch (state) {
                case YT_STATE.PLAYING:
                  clearAutoplayWatchdog();
                  awaitingPlayRef.current = false;
                  blockedReportedRef.current = false;
                  setAutoplayBlocked(false);
                  onPlayingRef.current?.();
                  break;
                case YT_STATE.PAUSED:
                  // Avoid immediately treating PAUSED as autoplay failure; let onAutoplayBlocked
                  // or the 5s watchdog decide if playback should still be active.
                  if (!playingRef.current) {
                    clearAutoplayWatchdog();
                    awaitingPlayRef.current = false;
                  }
                  onPausedRef.current?.();
                  break;
                case YT_STATE.BUFFERING:
                  if (awaitingPlayRef.current && playingRef.current) {
                    armAutoplayWatchdog();
                  }
                  onBufferingRef.current?.();
                  break;
                case YT_STATE.ENDED:
                  clearAutoplayWatchdog();
                  awaitingPlayRef.current = false;
                  onEndedRef.current?.();
                  break;
                default:
                  break;
              }
            },
            onAutoplayBlocked: () => {
              if (cancelled || playerRef.current !== player) return;
              reportAutoplayBlocked();
            },
            onError: (event) => {
              if (cancelled || playerRef.current !== player) return;
              clearAutoplayWatchdog();
              awaitingPlayRef.current = false;
              const code = typeof event.data === "number" ? event.data : -1;
              onErrorRef.current?.(code, describeYouTubeError(code));
            },
          },
        });

        playerRef.current = player;
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : "Failed to initialize YouTube player";
        onErrorRef.current?.(-1, message);
      });

    return () => {
      cancelled = true;
      clearAutoplayWatchdog();
      awaitingPlayRef.current = false;
      playerReadyRef.current = false;
      loadedVideoIdRef.current = null;

      const player = playerRef.current;
      playerRef.current = null;
      if (player) {
        try {
          player.destroy();
        } catch {
          // Ignore errors if the iframe was already removed from the DOM.
        }
      }
      containerRef.current?.replaceChildren();
    };
  }, [
    armAutoplayWatchdog,
    clearAutoplayWatchdog,
    loadOrCueVideo,
    reportAutoplayBlocked,
    seekPlayer,
  ]);

  // Load or cue a new video when videoId changes.
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !playerReadyRef.current) return;

    const nextId = videoId?.trim() || null;
    if (nextId === loadedVideoIdRef.current) return;

    if (!nextId) {
      clearAutoplayWatchdog();
      awaitingPlayRef.current = false;
      blockedReportedRef.current = false;
      setAutoplayBlocked(false);
      loadedVideoIdRef.current = null;
      player.stopVideo();
      return;
    }

    loadOrCueVideo(player, nextId, positionRef.current, playingRef.current);
  }, [videoId, clearAutoplayWatchdog, loadOrCueVideo]);

  // Synchronize play / pause state with the player.
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !playerReadyRef.current || !loadedVideoIdRef.current) return;

    // loadVideoById already starts playback when a new video was just loaded in this commit.
    if (playing && performance.now() - lastLoadAtRef.current < 50) {
      return;
    }

    try {
      const state = player.getPlayerState();
      if (playing) {
        if (state !== YT_STATE.PLAYING && state !== YT_STATE.BUFFERING) {
          armAutoplayWatchdog();
          player.playVideo();
        }
      } else {
        clearAutoplayWatchdog();
        awaitingPlayRef.current = false;
        blockedReportedRef.current = false;
        setAutoplayBlocked(false);
        if (state === YT_STATE.PLAYING || state === YT_STATE.BUFFERING) {
          player.pauseVideo();
        }
      }
    } catch {
      // Ignore transient player state errors.
    }
  }, [playing, armAutoplayWatchdog, clearAutoplayWatchdog]);

  // Synchronize playback position only when drift exceeds the threshold.
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !playerReadyRef.current || !loadedVideoIdRef.current) return;

    const target = normalizePosition(position);
    const now = performance.now();

    // Avoid re-seeking while the iframe is still settling from a recent seek/load.
    if (
      now - lastSeekAtRef.current < SEEK_COOLDOWN_MS &&
      Math.abs(target - lastSeekTargetRef.current) <= SEEK_THRESHOLD_SECONDS
    ) {
      return;
    }

    try {
      const currentTime = player.getCurrentTime();
      if (!Number.isFinite(currentTime)) return;
      if (Math.abs(target - currentTime) > SEEK_THRESHOLD_SECONDS) {
        seekPlayer(player, target);
      }
    } catch {
      // Ignore if current time is unavailable before metadata loads.
    }
  }, [position, seekPlayer]);

  // Synchronize volume (0-1 -> 0-100).
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !playerReadyRef.current) return;

    try {
      applyPlayerVolume(player, volume);
    } catch {
      // Ignore transient player errors.
    }
  }, [volume]);

  const handleManualPlay = useCallback(() => {
    const player = playerRef.current;
    if (!player || !playerReadyRef.current) return;
    setAutoplayBlocked(false);
    blockedReportedRef.current = false;
    armAutoplayWatchdog();
    try {
      player.playVideo();
    } catch {
      clearAutoplayWatchdog();
      awaitingPlayRef.current = false;
    }
  }, [armAutoplayWatchdog, clearAutoplayWatchdog]);

  return (
    <div className={cn("w-full min-w-[200px]", className)}>
      <div
        ref={containerRef}
        className="relative aspect-video w-full min-h-[200px] min-w-[200px] overflow-hidden rounded-md border border-soft-border bg-black [&_iframe]:block [&_iframe]:h-full [&_iframe]:w-full [&_iframe]:border-0"
      />
      {autoplayBlocked && (
        <div
          role="status"
          className="mt-2 flex items-center justify-between gap-3 rounded-sm border border-soft-border bg-surface px-3 py-2 text-xs text-ink-soft"
        >
          <span>Playback was blocked by browser autoplay rules. Click play on the video or resume.</span>
          <button
            type="button"
            onClick={handleManualPlay}
            className="shrink-0 rounded-full bg-[image:var(--accent-gradient)] px-3 py-1 font-semibold text-white transition-opacity hover:opacity-90"
          >
            Resume
          </button>
        </div>
      )}
    </div>
  );
}
