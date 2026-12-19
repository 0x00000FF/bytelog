/**
 * Video posters made in the browser: a frame of the video drawn to a canvas and encoded as JPEG
 * (about 1280 px on the long side), uploaded like an image.
 */

const POSTER_LONG_SIDE = 1280;

/** A frame of a <video> that is ready (its current time) as a JPEG. */
export function frameOf(video: HTMLVideoElement): Promise<Blob> {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) return Promise.reject(new Error("no frame"));
  const scale = Math.min(1, POSTER_LONG_SIDE / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), "image/jpeg", 0.85));
}

/** A frame about 1 s in (or at 10% of a shorter video), or at `at` seconds. */
export function captureFrame(file: Blob, at?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    const done = (fn: () => void) => { clearTimeout(timer); fn(); video.removeAttribute("src"); video.load(); URL.revokeObjectURL(url); };
    const timer = setTimeout(() => done(() => reject(new Error("timeout"))), 15000);
    video.onloadedmetadata = () => {
      const d = Number.isFinite(video.duration) ? video.duration : 0;
      video.currentTime = Math.max(0, Math.min(at ?? Math.min(1, d * 0.1), Math.max(0, d - 0.05)));
    };
    video.onseeked = () => { frameOf(video).then((b) => done(() => resolve(b)), (e) => done(() => reject(e))); };
    video.onerror = () => done(() => reject(new Error("video")));
    video.src = url;
  });
}
