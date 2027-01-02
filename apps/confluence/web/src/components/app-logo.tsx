"use client";

/**
 * v2.12 (WP54, spec call 10; owner Amendment A1, 2 Jan 2027): the app logo at a given size. Each copy gets its own id
 * prefix from useId(), so a copy inside a hidden node never takes another's ids.
 *
 * Animated with CSS only (globals.css, `.ct-app-logo`): `intro` draws the arcs outer → inner, pops the node and raises the
 * bars once when the logo mounts; `scanning` pulses the bars while a scan runs; `replay` replays the intro on hover or
 * click (the title bar). Reduced motion shows the finished logo with no animation. The graphic is aria-hidden: the
 * brand words carry the name.
 */
import { useId, useMemo, useState, type AnimationEvent } from "react";
import { appIconSvg } from "@/lib/app-icon";

export function AppLogo({ size, className = "", testId, intro = false, scanning = false, replay = false }: {
  size: number; className?: string; testId?: string; intro?: boolean; scanning?: boolean; replay?: boolean;
}) {
  const id = useId();
  const html = useMemo(() => appIconSvg(id), [id]);
  const [playing, setPlaying] = useState(intro);
  const [run, setRun] = useState(0); // a new key remounts the graphic, which restarts its CSS animations
  const again = replay ? () => { setPlaying(true); setRun((n) => n + 1); } : undefined;
  // The intro ends with the last bar's rise; dropping the class then leaves the finished (identical) logo at rest.
  const ended = (e: AnimationEvent<HTMLSpanElement>) => {
    if (e.animationName === "ct-logo-rise" && (e.target as Element).matches(".cti-bars rect:last-child")) setPlaying(false);
  };
  return (
    <span key={run} aria-hidden="true" data-testid={testId} onAnimationEnd={ended} onPointerEnter={again} onPointerDown={again}
      className={`ct-app-logo inline-block shrink-0 [&>svg]:block [&>svg]:h-full [&>svg]:w-full${playing ? " intro" : ""}${scanning ? " scanning" : ""} ${className}`}
      style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: html }} />
  );
}
