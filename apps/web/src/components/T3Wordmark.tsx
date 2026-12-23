import type { SVGProps } from "react";

// This build's mark and its drawn name: fork/brand/icons/mark.svg and wordmark.svg.
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="8 12 112 104" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M76 12H96L81 42H98V58H73L66 72H120L102 100H52L44 116H24L32 100H16L8 72H46L53 58H18V42H61Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** The name, on a box whose middle is the middle of its capitals, so it centers beside the mark. */
export function WordmarkLettering(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      viewBox="-6 -92 622 112"
      fill="none"
      stroke="currentColor"
      strokeWidth="12"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M42.5 -55C40 -62.5 33 -66 24.5 -66C13.5 -66 6.5 -60.5 6.5 -51.5C6.5 -42 14.5 -39 24.5 -36.8C35.5 -34.4 44 -31 44 -20.8C44 -11.8 36.5 -6 25 -6C14 -6 6.8 -10.2 4.3 -18.5M65 -72V0M65 -26C65 -39 71.5 -46 82 -46C93 -46 99 -39.5 99 -27.5V0M120 -52V0M141 -52V20M141 -26C141 -38.5 149.5 -46 162 -46C174.5 -46 183 -38 183 -26C183 -14 174.5 -6 162 -6C149.5 -6 141 -13.5 141 -26M217 -66H235C255.5 -66 267 -54.5 267 -36C267 -17.5 255.5 -6 235 -6H217ZM288 -52V0M336 -66H332C323.5 -66 319 -61.5 319 -53V0M362 -66H358C349.5 -66 345 -61.5 345 -53V0M306 -46H360M373.5 -25.5H414C414.5 -38 406.5 -46 394 -46C381.5 -46 373 -38 373 -26C373 -14 381.5 -6 394.5 -6C403 -6 409 -9 412.5 -15M435 -52V0M435 -26C435 -39 442 -46 454 -46H460M470.5 -25.5H511C511.5 -38 503.5 -46 491 -46C478.5 -46 470 -38 470 -26C470 -14 478.5 -6 491.5 -6C500 -6 506 -9 509.5 -15M532 -52V0M532 -26C532 -39 538.5 -46 549 -46C560 -46 566 -39.5 566 -27.5V0M592 -66V-20C592 -10.5 596.5 -6 605 -6H610M580 -46H610" />
      <path d="M120 -72V-60M288 -72V-60" />
    </svg>
  );
}
