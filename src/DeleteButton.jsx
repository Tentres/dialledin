import { useEffect, useRef, useState } from 'react'

/*
  Inline delete confirmation, in place of a native confirm() box.

  Tapping the bin tilts its lid open and slides a tick/cross panel out beside
  it; nothing is deleted until the tick is pressed. Ported from a Tailwind +
  Motion component into Nocturne tokens and plain CSS transitions, so it adds
  no dependencies and follows the app's own light/dark toggle.

  The panel is absolutely positioned and grows leftward over the Edit button,
  which means opening it changes no table geometry at all — no column reflow,
  and no dead space reserved in every row for a state that is almost never on.

  One deliberate omission from the original: its bin wall grows as the lid
  lifts, which needs Motion to interpolate the SVG path. At this size that is
  about a pixel of travel, so the lid carries the effect on its own.
*/
export default function DeleteButton({ onConfirm, label = 'Delete' }) {
  const [open, setOpen] = useState(false)
  const root = useRef(null)
  const trigger = useRef(null)

  const close = ({ refocus } = {}) => {
    setOpen(false)
    if (refocus) trigger.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e) => { if (e.key === 'Escape') close({ refocus: true }) }
    // Pointer-down rather than click: dismisses before the underlying control
    // can act, so a stray tap elsewhere cancels instead of doing two things.
    const onDown = (e) => { if (!root.current?.contains(e.target)) close() }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
    }
  }, [open])

  const icon = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  }

  return (
    <span className="del" data-open={open ? '' : undefined} ref={root}>
      <button
        type="button"
        ref={trigger}
        className="btn btn-ghost btn-icon del-trigger"
        aria-label={open ? `Cancel ${label.toLowerCase()}` : label}
        aria-expanded={open}
        title={label}
        onClick={() => (open ? close({ refocus: true }) : setOpen(true))}
      >
        <svg {...icon} className="del-bin" width="14" height="14" strokeWidth="2">
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
          <g className="del-lid">
            <path d="M3 6h18" />
            <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          </g>
        </svg>
      </button>

      <span className="del-panel">
        <button
          type="button"
          className="del-circle del-yes"
          tabIndex={open ? 0 : -1}
          aria-hidden={!open}
          aria-label={`Confirm ${label.toLowerCase()}`}
          onClick={() => { setOpen(false); onConfirm?.() }}
        >
          <svg {...icon} width="11" height="11" strokeWidth="3.5">
            <path d="M4 12.5 9.5 18 20 7" />
          </svg>
        </button>
        <button
          type="button"
          className="del-circle del-no"
          tabIndex={open ? 0 : -1}
          aria-hidden={!open}
          aria-label="Cancel"
          onClick={() => close({ refocus: true })}
        >
          <svg {...icon} width="11" height="11" strokeWidth="3.5">
            <path d="M6 6 18 18M18 6 6 18" />
          </svg>
        </button>
      </span>
    </span>
  )
}
