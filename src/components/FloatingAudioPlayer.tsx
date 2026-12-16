import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import { formatDurationSec, formatTimestamp, type MediaItemDetail } from "../../shared/domain";
import { proxyCoverUrl } from "../lib/api";

interface FloatingAudioPlayerProps {
  item: MediaItemDetail;
  seekRequest: { sec: number; nonce: number } | null;
  onTimeChange: (sec: number) => void;
}

const RATES = [1, 1.25, 1.5, 2] as const;

export function FloatingAudioPlayer({
  item,
  seekRequest,
  onTimeChange,
}: FloatingAudioPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(item.durationSec ?? 0);
  const [rateIndex, setRateIndex] = useState(0);

  const audioSrc = `/api/items/${item.id}/audio`;
  const cover = proxyCoverUrl(item.coverUrl);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setDuration(item.durationSec ?? 0);
    onTimeChange(0);
  }, [item.id, onTimeChange]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = RATES[rateIndex] ?? 1;
    }
  }, [item.id, rateIndex]);

  useEffect(() => {
    if (!seekRequest || !audioRef.current) return;
    const audio = audioRef.current;
    audio.currentTime = Math.max(0, seekRequest.sec);
    setCurrentTime(audio.currentTime);
    onTimeChange(audio.currentTime);
    audio.play().catch((err: unknown) => {
      if (err instanceof DOMException && err.name === "NotAllowedError") return;
      console.error("[echonote] audio seek play failed:", err);
    });
  }, [seekRequest, onTimeChange]);

  function togglePlay() {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      audio.play().catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "NotAllowedError") return;
        console.error("[echonote] audio play failed:", err);
      });
    } else {
      audio.pause();
    }
  }

  function skip(deltaSec: number) {
    const audio = audioRef.current;
    if (!audio) return;
    const upperBound = duration || item.durationSec || audio.duration || 0;
    const next = Math.max(0, upperBound > 0 ? Math.min(upperBound, audio.currentTime + deltaSec) : audio.currentTime + deltaSec);
    audio.currentTime = next;
    setCurrentTime(next);
    onTimeChange(next);
  }

  function cycleRate() {
    const nextIdx = (rateIndex + 1) % RATES.length;
    setRateIndex(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = RATES[nextIdx] ?? 1;
    }
  }

  const maxDur = Math.max(1, duration || item.durationSec || 1);
  const pct = Math.min(100, (currentTime / maxDur) * 100);

  return (
    <motion.div
      initial={{ opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 24 }}
      transition={{ type: "spring", bounce: 0.12, duration: 0.42 }}
      className="fixed bottom-4 left-1/2 -translate-x-1/2 lg:left-[calc(50%+138px)] z-30 w-[calc(100%-24px)] max-w-[680px]"
    >
      <audio
        ref={audioRef}
        src={audioSrc}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          setCurrentTime(t);
          onTimeChange(t);
        }}
      />

      <div className="apple-floating rounded-[20px] px-4 py-2.5 flex items-center gap-3.5">
        {cover ? (
          <img
            src={cover}
            alt=""
            className="w-10 h-10 rounded-[10px] object-cover shrink-0 hidden sm:block"
          />
        ) : null}

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => skip(-15)}
            aria-label="快退 15 秒"
            className="w-8 h-8 rounded-full flex items-center justify-center apple-press cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
            style={{ color: "var(--text-secondary)" }}
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? "暂停播放" : "开始播放"}
            className="w-9 h-9 rounded-full flex items-center justify-center text-white apple-press cursor-pointer"
            style={{ backgroundColor: "var(--accent)" }}
          >
            {playing ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => skip(15)}
            aria-label="快进 15 秒"
            className="w-8 h-8 rounded-full flex items-center justify-center apple-press cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
            style={{ color: "var(--text-secondary)" }}
          >
            <RotateCw className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex items-center justify-between gap-2 text-[12px]">
            <span className="font-medium truncate">{item.title}</span>
            <span className="font-mono-num shrink-0" style={{ color: "var(--text-secondary)" }}>
              {formatTimestamp(currentTime * 1000)} / {formatDurationSec(duration || item.durationSec)}
            </span>
          </div>

          <input
            type="range"
            min={0}
            max={maxDur}
            step={0.5}
            value={Math.min(maxDur, currentTime)}
            onChange={(e) => {
              const sec = Number(e.target.value);
              if (audioRef.current) audioRef.current.currentTime = sec;
              setCurrentTime(sec);
              onTimeChange(sec);
            }}
            aria-label="音频播放进度"
            className="apple-scrubber w-full"
            style={{
              background: `linear-gradient(to right, var(--accent) ${pct}%, var(--border-strong) ${pct}%)`,
              height: "4px",
              borderRadius: "9999px",
            }}
          />
        </div>

        <button
          type="button"
          onClick={cycleRate}
          title="切换播放倍速"
          className="px-2.5 h-7 rounded-full text-[11.5px] font-mono-num font-semibold shrink-0 apple-press cursor-pointer"
          style={{
            backgroundColor: "var(--bg-surface-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {RATES[rateIndex]}x
        </button>
      </div>
    </motion.div>
  );
}
