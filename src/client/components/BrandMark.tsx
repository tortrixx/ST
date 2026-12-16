/** Minimalist geometric brand glyph: recurring S-track path with a tracker pulse dot. */
export function BrandMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="st-brand__svg"
    >
      <path
        d="M12.75 6.5H9.25a2.75 2.75 0 0 0 0 5.5h5.5a2.75 2.75 0 0 1 0 5.5H6.5"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="17.5" cy="6.5" r="1.5" fill="currentColor" />
    </svg>
  );
}
