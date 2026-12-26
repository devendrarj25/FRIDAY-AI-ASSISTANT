// Bundled locally so the mark also renders inside the offline desktop app.
import logoUrl from "@/assets/friday-logo.png";
import { cn } from "@/lib/utils";

/**
 * The FRIDAY brand mark, rendered "alive": a breathing logo, a slow orbital
 * ring and a radar sweep. While the kernel is down it stands still and grey where it was (.core-off), so it goes on from
 * the same frame when the kernel is back.
 */
/**
 * The logo's main ring is not centred in its image: it sits at 49.3% / 45.9% and spans about 56% of it (hud-layout.ts
 * LOGO_RING_SPAN). A fitted mark
 * moves the ring to the centre of the orb and scales it about its own centre. The wrapper carries this static
 * transform because the breathing loop animates the image's own transform.
 */
const LOGO_RING_ORIGIN = "49.3% 45.9%";
const LOGO_RING_SHIFT = "translate(0.7%, 4.1%)";

function logoFitStyle(logoScale: number): { transformOrigin: string; transform: string } {
  return { transformOrigin: LOGO_RING_ORIGIN, transform: `${LOGO_RING_SHIFT} scale(${logoScale})` };
}

export function FridayOrb({
  size = 64,
  live = true,
  still = false,
  logoScale,
  className,
}: {
  /** Pixels, or any CSS length (the boot screen sizes the mark from the window height). */
  size?: number | string;
  live?: boolean;
  /** Full colour but no looping animation. For a small mark that sits under a blurred panel, where a
   *  looping animation repaints the blur behind it every frame. */
  still?: boolean;
  /** Centre the logo's ring in the orb and scale it about its centre (the HUD mark). Unset: the image as drawn. */
  logoScale?: number;
  className?: string;
}) {
  const moving = !still;
  return (
    <span
      className={cn(
        "relative inline-grid shrink-0 place-items-center",
        !live && "core-off",
        className,
      )}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {/* The halo: the blur sits on a still child and is painted once; only the parent's transform and opacity
          animate, so the compositor moves a finished layer instead of re-running a 24 px blur every frame. */}
      <span
        className={cn(
          "absolute inset-0 rounded-full",
          moving ? "orb-halo" : live ? "opacity-35" : "opacity-20",
        )}
      >
        <span
          className="orb-glow absolute inset-0 rounded-full blur-xl"
          style={{
            background:
              "conic-gradient(from 0deg, var(--color-primary), oklch(0.72 0.16 200), oklch(0.7 0.18 300), var(--color-primary))",
          }}
        />
      </span>
      {/* The same for the broken ring: its mask sits on a still child, so only finished paint turns. */}
      <span className={cn("absolute inset-[6%]", moving && "orb-spin-slow")}>
        <span
          className="absolute inset-0 rounded-full border border-primary/25"
          style={{
            maskImage:
              "conic-gradient(#000 0 25%, transparent 25% 50%, #000 50% 75%, transparent 75%)",
          }}
        />
      </span>
      {moving ? (
        <span
          className="orb-sweep absolute inset-0 rounded-full"
          style={{
            background:
              "conic-gradient(from 0deg, transparent 0deg, color-mix(in oklab, var(--color-primary) 45%, transparent) 30deg, transparent 60deg)",
          }}
        />
      ) : null}
      <span
        className={cn("relative block size-full", !live && "opacity-50 grayscale")}
        style={logoScale === undefined ? undefined : logoFitStyle(logoScale)}
      >
        <img
          src={logoUrl}
          alt=""
          decoding="async"
          className={cn("block size-full object-contain", moving && "orb-breathe")}
          draggable={false}
        />
      </span>
    </span>
  );
}

export function FridayWordmark({ live = true }: { live?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <FridayOrb size={36} live={live} />
      <div className="leading-tight">
        <p className="font-display text-sm font-semibold tracking-tight text-sidebar-foreground">
          FRIDAY
        </p>
        <p className="label-xs text-muted-foreground">{live ? "active · live" : "standby"}</p>
      </div>
    </div>
  );
}
