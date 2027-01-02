"use client";

/**
 * v2.12 (WP54, spec call 10): the app icon at a given size. Each copy gets its own id prefix from useId(), so a copy
 * inside a hidden node never takes the gradient of a later one.
 */
import { useId, useMemo } from "react";
import { appIconSvg } from "@/lib/app-icon";

export function AppLogo({ size, className = "", testId }: { size: number; className?: string; testId?: string }) {
  const id = useId();
  const html = useMemo(() => appIconSvg(id), [id]);
  return (
    <span aria-hidden="true" data-testid={testId} className={`ct-app-logo inline-block shrink-0 [&>svg]:block [&>svg]:h-full [&>svg]:w-full ${className}`}
      style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: html }} />
  );
}
