import React from 'react'

// The DialledIn mark: three concentric rings, no background plate.
//
// The radii and stroke below are scripts/gen-icons.mjs's RINGS and STROKE
// multiplied by this 24-unit viewBox — the favicon, the installed app icon,
// the extension's toolbar button and this are deliberately one mark, so if the
// proportions change there, change them here too.
//
// Stroked in `currentColor` rather than a fixed black: the mark is black on
// the white ground the brand is built around, but the app still has a dark
// theme, and black rings on a dark ground are no rings at all. Inheriting the
// text colour means the mark stays legible in both without a second asset.
export default function Logo({ size = 20, className, style }) {
  return (
    <svg
      className={className}
      style={style}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.49"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="9.72" />
      <circle cx="12" cy="12" r="6.36" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}
