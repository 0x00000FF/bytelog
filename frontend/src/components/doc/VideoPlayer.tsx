"use client";

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/i18n/client";
import {
  Icon, faCircleExclamation, faCompress, faExpand, faGauge, faPause, faPlay, faSpinner, faVolumeHigh, faVolumeLow,
  faVolumeXmark, faWindowRestore,
} from "../icons";
import "@/styles/video-player.css";

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const HIDE_AFTER_MS = 2500;

/** "1:05", "1:02:03". */
export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds % 60);
  const m = Math.floor(seconds / 60) % 60;
  const h = Math.floor(seconds / 3600);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

type Media = HTMLVideoElement | HTMLAudioElement;
const noSubscribe = () => () => {};

/**
 * The site's own media player: uploaded videos (protected ones from their decrypted blob URL) and,
 * with `kind="audio"`, audio files (the control bar alone). Play/pause (also a click on the picture,
 * double-click for full screen), a seek bar with the buffered part and a time tooltip (drag, touch),
 * time, mute and a volume slider, playback speed, picture in picture, full screen (the whole
 * player), a spinner while buffering, an error note. While playing, the controls hide after the
 * pointer rests. Keys work while focus is in the player: Space/K, ←/→ 5 s, J/L 10 s, ↑/↓ volume,
 * M, F, 0–9, Home/End. Embeds (YouTube, Vimeo) keep their own players.
 */
export function VideoPlayer({ src, poster, kind = "video", title, width, height, className, downloadName }: {
  /** Null while it is still being fetched (decrypted). */
  src: string | null;
  /** The file's name: when this browser can't play it (an HEVC .mov, say), it is offered for download. */
  downloadName?: string;
  poster?: string | null;
  kind?: "video" | "audio";
  title?: string;
  width?: number;
  height?: number;
  className?: string;
}) {
  const { m, fmt } = useI18n();
  const t = m.doc.player;
  const root = useRef<HTMLDivElement>(null);
  const media = useRef<Media | null>(null);
  const seekBar = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | null>(null);
  const menuId = useId();

  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [waiting, setWaiting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [pip, setPip] = useState(false);
  // Picture in picture only where the browser offers it (never on the server).
  const pipSupported = useSyncExternalStore(noSubscribe,
    () => kind === "video" && "pictureInPictureEnabled" in document && document.pictureInPictureEnabled, () => false);
  const [idle, setIdle] = useState(false);
  const [menu, setMenu] = useState(false);
  const [hover, setHover] = useState<{ x: number; time: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [announce, setAnnounce] = useState("");

  const isVideo = kind === "video";
  const say = (text: string) => setAnnounce(text);

  const spoken = useCallback((seconds: number) => {
    const s = Math.floor(Math.max(0, seconds));
    const vars = { h: Math.floor(s / 3600), m: Math.floor(s / 60) % 60, s: s % 60 };
    return vars.h > 0 ? fmt(t.timeHours, vars) : fmt(t.time, { m: Math.floor(s / 60), s: vars.s });
  }, [fmt, t]);

  // ---- the media element's state ---------------------------------------------------------------

  useEffect(() => {
    const el = media.current;
    if (!el) return;
    const sync = () => {
      setTime(el.currentTime);
      setDuration(Number.isFinite(el.duration) ? el.duration : 0);
      let end = 0;
      for (let i = 0; i < el.buffered.length; i++)
        if (el.buffered.start(i) <= el.currentTime + 0.5) end = Math.max(end, el.buffered.end(i));
      setBuffered(end);
    };
    const handlers: [string, () => void][] = [
      ["play", () => { setPlaying(true); setFailed(false); }],
      ["pause", () => setPlaying(false)],
      ["ended", () => setPlaying(false)],
      ["timeupdate", sync], ["durationchange", sync], ["loadedmetadata", sync], ["progress", sync], ["seeked", sync],
      ["volumechange", () => { setVolume(el.volume); setMuted(el.muted); }],
      ["ratechange", () => setRate(el.playbackRate)],
      ["waiting", () => setWaiting(true)], ["seeking", () => setWaiting(true)],
      ["playing", () => setWaiting(false)], ["canplay", () => setWaiting(false)], ["seeked", () => setWaiting(false)],
      ["error", () => { setFailed(true); setWaiting(false); setPlaying(false); }],
      ["enterpictureinpicture", () => setPip(true)], ["leavepictureinpicture", () => setPip(false)],
    ];
    for (const [ev, fn] of handlers) el.addEventListener(ev, fn);
    sync();
    return () => { for (const [ev, fn] of handlers) el.removeEventListener(ev, fn); };
  }, [src]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // ---- actions ----------------------------------------------------------------------------------

  const toggle = useCallback(() => {
    const el = media.current;
    if (!el || !src) return;
    if (el.paused || el.ended) {
      void el.play().then(() => say(t.playing), () => {});
    } else {
      el.pause();
      say(t.paused);
    }
  }, [src, t]);

  const seekTo = useCallback((seconds: number) => {
    const el = media.current;
    if (!el || !Number.isFinite(el.duration)) return;
    el.currentTime = Math.min(el.duration, Math.max(0, seconds));
    setTime(el.currentTime);
  }, []);

  const setVol = useCallback((v: number) => {
    const el = media.current;
    if (!el) return;
    el.volume = Math.min(1, Math.max(0, Math.round(v * 100) / 100));
    if (el.volume > 0 && el.muted) el.muted = false;
    say(fmt(t.volumeSet, { n: Math.round(el.volume * 100) }));
  }, [fmt, t]);

  const toggleMute = useCallback(() => {
    const el = media.current;
    if (!el) return;
    el.muted = !el.muted;
    if (!el.muted && el.volume === 0) el.volume = 0.5;
    say(el.muted ? t.muted : t.unmuted);
  }, [t]);

  const toggleFullscreen = useCallback(() => {
    const box = root.current;
    if (!box || !isVideo) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else if (box.requestFullscreen) void box.requestFullscreen().catch(() => {});
    else (media.current as HTMLVideoElement & { webkitEnterFullscreen?: () => void })?.webkitEnterFullscreen?.();
  }, [isVideo]);

  const togglePip = useCallback(() => {
    const el = media.current as HTMLVideoElement | null;
    if (!el) return;
    if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
    else void el.requestPictureInPicture?.().catch(() => {});
  }, []);

  const chooseRate = (r: number) => {
    if (media.current) media.current.playbackRate = r;
    setMenu(false);
    say(fmt(t.speedSet, { rate: r }));
  };

  // ---- hiding the controls while playing ---------------------------------------------------------

  const wake = useCallback(() => {
    setIdle(false);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setIdle(true), HIDE_AFTER_MS);
  }, []);
  useEffect(() => () => { if (hideTimer.current) window.clearTimeout(hideTimer.current); }, []);
  const controlsHidden = isVideo && playing && idle && !menu && !dragging && !failed;

  // ---- the seek bar: click, drag, touch, hover time ---------------------------------------------

  const timeAt = (clientX: number) => {
    const r = seekBar.current!.getBoundingClientRect();
    const x = Math.min(r.width, Math.max(0, clientX - r.left));
    return { x, time: r.width ? (x / r.width) * duration : 0 };
  };
  const onSeekDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!duration) return;
    e.preventDefault();
    seekBar.current?.setPointerCapture(e.pointerId);
    setDragging(true);
    seekTo(timeAt(e.clientX).time);
  };
  const onSeekMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!duration) return;
    const at = timeAt(e.clientX);
    setHover(at);
    if (dragging) seekTo(at.time);
  };
  const onSeekUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragging) seekTo(timeAt(e.clientX).time);
    setDragging(false);
    if (e.pointerType !== "mouse") setHover(null);
  };

  // ---- the volume slider -----------------------------------------------------------------------

  const volBar = useRef<HTMLDivElement>(null);
  const [volDrag, setVolDrag] = useState(false);
  const volAt = (clientX: number) => {
    const r = volBar.current!.getBoundingClientRect();
    return r.width ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0;
  };

  // ---- keys ---------------------------------------------------------------------------------------

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement;
    // Buttons and menu items act on Space/Enter themselves.
    if ((e.key === " " || e.key === "Enter") && target.closest("button, [role=menuitemradio]")) return;
    wake();
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    let handled = true;
    switch (k) {
      case " ": case "k": toggle(); break;
      case "ArrowLeft": seekTo(time - 5); break;
      case "ArrowRight": seekTo(time + 5); break;
      case "j": seekTo(time - 10); break;
      case "l": seekTo(time + 10); break;
      case "ArrowUp": setVol((muted ? 0 : volume) + 0.1); break;
      case "ArrowDown": setVol((muted ? 0 : volume) - 0.1); break;
      case "m": toggleMute(); break;
      case "f": toggleFullscreen(); break;
      case "Home": seekTo(0); break;
      case "End": seekTo(duration); break;
      default:
        if (/^[0-9]$/.test(k) && duration) seekTo((Number(k) / 10) * duration);
        else handled = false;
    }
    if (handled) e.preventDefault();
  };

  // The open menu starts on the current speed.
  useEffect(() => {
    if (menu) root.current?.querySelector<HTMLElement>(".vp-menu [aria-checked=true]")?.focus({ preventScroll: true });
  }, [menu]);

  // A click anywhere else closes the speed menu.
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest(".vp-menu, .vp-speed")) setMenu(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);

  const pct = (v: number) => `${duration ? Math.min(100, (v / duration) * 100) : 0}%`;
  const shownVolume = muted ? 0 : volume;
  const VolumeIcon = muted || volume === 0 ? faVolumeXmark : volume < 0.5 ? faVolumeLow : faVolumeHigh;
  const started = time > 0 || playing;

  const classes = ["vp", isVideo ? "vp-video" : "vp-audio", playing ? "is-playing" : "is-paused",
    controlsHidden ? "controls-hidden" : "", fullscreen ? "is-fullscreen" : "", className ?? ""].filter(Boolean).join(" ");

  return (
    <div ref={root} className={classes} role="group" aria-label={title ? `${isVideo ? t.video : t.audio}: ${title}` : isVideo ? t.video : t.audio}
      tabIndex={0} onKeyDown={onKeyDown} onPointerMove={isVideo ? wake : undefined} onFocus={wake}
      style={isVideo && width && height ? ({ "--vp-ratio": `${width} / ${height}` } as React.CSSProperties) : undefined}
      data-state={failed ? "error" : waiting ? "waiting" : playing ? "playing" : "paused"}>
      {isVideo ? (
        <div className="vp-stage">
          <video ref={(el) => { media.current = el; }} src={src ?? undefined} poster={poster ?? undefined} preload="metadata" playsInline
            onClick={toggle} onDoubleClick={toggleFullscreen} aria-hidden="true" tabIndex={-1} />
          {(!playing || !started) && !failed && !waiting && src && (
            <button type="button" className="vp-big-play" onClick={toggle} aria-label={t.play} tabIndex={-1}>
              <Icon icon={faPlay} />
            </button>
          )}
          {(waiting || !src) && !failed && <span className="vp-spinner" role="status" aria-label={t.loading}><Icon icon={faSpinner} spin /></span>}
          {failed && (
            <span className="vp-error" role="alert">
              <Icon icon={faCircleExclamation} /> {t.error}
              {src && <a className="vp-download" href={src} download={downloadName ?? title ?? ""}>{t.download}</a>}
            </span>
          )}
        </div>
      ) : (
        <>
          <audio ref={(el) => { media.current = el; }} src={src ?? undefined} preload="metadata" />
          {failed && (
            <span className="vp-error" role="alert">
              <Icon icon={faCircleExclamation} /> {t.error}
              {src && <a className="vp-download" href={src} download={downloadName ?? title ?? ""}>{t.download}</a>}
            </span>
          )}
        </>
      )}

      <div className="vp-bar">
        <div ref={seekBar} className={`vp-seek${dragging ? " dragging" : ""}`} role="slider" tabIndex={0} aria-label={t.seek}
          aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)}
          aria-valuetext={fmt(t.of, { a: spoken(time), b: spoken(duration) })}
          onPointerDown={onSeekDown} onPointerMove={onSeekMove} onPointerUp={onSeekUp} onPointerCancel={onSeekUp}
          onPointerLeave={() => { if (!dragging) setHover(null); }}>
          <span className="vp-seek-track">
            <span className="vp-seek-buffered" style={{ width: pct(buffered) }} />
            <span className="vp-seek-played" style={{ width: pct(time) }} />
            <span className="vp-seek-thumb" style={{ left: pct(time) }} />
          </span>
          {hover && duration > 0 && <span className="vp-seek-tip" style={{ left: hover.x }}>{clock(hover.time)}</span>}
        </div>

        <div className="vp-controls">
          <button type="button" className="vp-button vp-play" onClick={toggle} aria-label={playing ? t.pause : t.play} title={playing ? t.pause : t.play} disabled={!src}>
            <Icon icon={playing ? faPause : faPlay} fixedWidth />
          </button>
          <div className="vp-volume">
            <button type="button" className="vp-button vp-mute" onClick={toggleMute} aria-label={muted ? t.unmute : t.mute} title={muted ? t.unmute : t.mute}>
              <Icon icon={VolumeIcon} fixedWidth />
            </button>
            <div ref={volBar} className="vp-volume-slider" role="slider" tabIndex={0} aria-label={t.volume}
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(shownVolume * 100)} aria-valuetext={`${Math.round(shownVolume * 100)}%`}
              onPointerDown={(e) => { e.preventDefault(); volBar.current?.setPointerCapture(e.pointerId); setVolDrag(true); setVol(volAt(e.clientX)); }}
              onPointerMove={(e) => { if (volDrag) setVol(volAt(e.clientX)); }}
              onPointerUp={() => setVolDrag(false)} onPointerCancel={() => setVolDrag(false)}
              onKeyDown={(e) => {
                const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 0.1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -0.1 : 0;
                if (step) { e.preventDefault(); e.stopPropagation(); setVol(shownVolume + step); }
              }}>
              <span className="vp-volume-track"><span className="vp-volume-level" style={{ width: `${shownVolume * 100}%` }} /></span>
            </div>
          </div>
          <span className="vp-time" aria-hidden="true">{clock(time)} <span className="vp-time-sep">/</span> {clock(duration)}</span>
          <span className="vp-spacer" />
          <div className="vp-speed-wrap">
            <button type="button" className={`vp-button vp-speed${menu ? " open" : ""}`} onClick={() => setMenu((v) => !v)}
              aria-haspopup="menu" aria-expanded={menu} aria-controls={menu ? menuId : undefined} aria-label={`${t.speed}: ${rate}×`} title={t.speed}>
              <Icon icon={faGauge} /> <span className="vp-speed-value">{rate}×</span>
            </button>
            {menu && (
              <div id={menuId} className="vp-menu" role="menu" aria-label={t.speed}
                onKeyDown={(e) => {
                  const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitemradio]")];
                  const i = items.indexOf(document.activeElement as HTMLElement);
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault(); e.stopPropagation();
                    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
                  } else if (e.key === "Escape") {
                    e.preventDefault(); e.stopPropagation(); setMenu(false);
                    root.current?.querySelector<HTMLElement>(".vp-speed")?.focus();
                  }
                }}>
                {PLAYBACK_RATES.map((r) => (
                  <button key={r} type="button" role="menuitemradio" aria-checked={r === rate} className={r === rate ? "selected" : undefined}
                    onClick={() => chooseRate(r)}>
                    {r === 1 ? `1× · ${t.normal}` : `${r}×`}
                  </button>
                ))}
              </div>
            )}
          </div>
          {pipSupported && (
            <button type="button" className="vp-button vp-pip" onClick={togglePip} aria-label={pip ? t.exitPip : t.pip} title={pip ? t.exitPip : t.pip} disabled={!src}>
              <Icon icon={faWindowRestore} fixedWidth />
            </button>
          )}
          {isVideo && (
            <button type="button" className="vp-button vp-fullscreen" onClick={toggleFullscreen}
              aria-label={fullscreen ? t.exitFullscreen : t.fullscreen} title={fullscreen ? t.exitFullscreen : t.fullscreen}>
              <Icon icon={fullscreen ? faCompress : faExpand} fixedWidth />
            </button>
          )}
        </div>
      </div>
      <span className="vp-live" aria-live="polite">{announce}</span>
    </div>
  );
}
