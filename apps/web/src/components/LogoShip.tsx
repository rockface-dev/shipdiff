/* oxlint-disable shadcn/no-arbitrary-values -- the logo keeps its colors and its corners in every theme */
import { cn } from "../lib/utils";
import { T3Wordmark } from "./T3Wordmark";

// The ship alone, and its square. In the sidebar's square of 20 pixels the ship has 14, so that its steps
// and gaps fall on whole pixels.
const SIZES = {
  sidebar: ["size-4", "light:size-5 light:p-0.75"],
  page: ["size-5", "light:size-6 light:p-1"],
} as const;

/**
 * The ship beside our name: yellow on dark; on light in ink in its yellow square, because yellow alone is
 * too weak there. `onDark` is for a ground that is dark in a light theme too. Forced colors take the
 * square away and paint the ship like text.
 */
export function LogoShip({
  size,
  onDark = false,
}: {
  readonly size: keyof typeof SIZES;
  readonly onDark?: boolean;
}) {
  const [alone, square] = SIZES[size];
  return (
    <span
      aria-hidden
      className={cn(
        "block shrink-0 text-[#ffc21a]",
        alone,
        !onDark && ["light:rounded-[22%] light:bg-[#ffc21a] light:text-[#17140d]", square],
      )}
    >
      <T3Wordmark className="size-full" />
    </span>
  );
}
