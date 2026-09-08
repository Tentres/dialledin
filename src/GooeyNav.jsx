import { useEffect, useMemo, useRef } from 'react'

/*
  Segmented nav where the selected item detaches from its neighbours with a
  liquid stretch — the seam thins to a waist and snaps.

  Ported from a Next.js + Tailwind + Motion component. The original drives the
  seam with a Motion spring and interpolates the SVG path through useTransform;
  that path interpolation is the one part CSS genuinely cannot do, so this
  keeps a small spring integrator instead of taking the dependency. It writes
  marginLeft and the path's `d` straight to the DOM each frame rather than
  through state, so a six-segment bar animates without re-rendering React.
*/

const SPRING = { stiffness: 200, damping: 28, mass: 1 }

// The waist has thinned to nothing once the gap is this far open, so the neck
// only exists for the first fifth of the separation — a stretch, then a snap.
const NECK_BREAK = 0.22

// Nominal viewBox height; the svg stretches to whatever the segment really is.
const NECK_H = 100

const SIZES = {
  sm: { pad: '7px 12px', font: 13, radius: 10, span: 16 },
  md: { pad: '9px 16px', font: 14, radius: 12, span: 20 },
}

// Two concave curves pinching toward the middle, drawn in the gap the
// segments leave behind.
function neckPath(gap, span) {
  if (!Number.isFinite(gap) || gap <= 0 || !(span > 0)) return ''
  const waist = NECK_H * (1 - gap / (span * NECK_BREAK))
  if (waist <= 0) return ''
  const start = span - gap
  const mid = start + gap / 2
  return `M${start} 0 Q${mid} ${NECK_H - waist} ${span} 0 L${span} ${NECK_H} Q${mid} ${waist} ${start} ${NECK_H} Z`
}

const prefersReduced = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

export default function GooeyNav({
  items,
  value,
  onChange,
  size = 'sm',
  className,
  'aria-label': ariaLabel,
}) {
  const { pad, font, radius, span } = SIZES[size] ?? SIZES.sm

  const segs = useRef([])
  const paths = useRef([])
  const gaps = useRef([])
  const vels = useRef([])
  const raf = useRef(0)

  const active = items.findIndex(it => it.value !== undefined && it.value === value)

  // A seam is open when it borders the selected segment, or is an outer edge.
  const isOpen = useMemo(() => (seam) =>
    seam === 0 || seam === items.length || seam - 1 === active || seam === active,
  [active, items.length])

  useEffect(() => {
    // Closed seams pull in a pixel so no hairline of background shows through.
    const targets = items.map((_, i) => (i === 0 ? 0 : isOpen(i) ? span : -1))

    const paint = (i, gap) => {
      const el = segs.current[i]
      if (el) el.style.marginLeft = `${gap}px`
      const p = paths.current[i]
      if (p) p.setAttribute('d', neckPath(gap, span))
    }

    if (prefersReduced()) {
      targets.forEach((t, i) => { gaps.current[i] = t; paint(i, t) })
      return
    }

    let last = performance.now()
    const step = (now) => {
      // Clamped so a backgrounded tab doesn't resume with one enormous step.
      const dt = Math.min((now - last) / 1000, 1 / 30)
      last = now
      let moving = false

      targets.forEach((target, i) => {
        if (i === 0) return
        const x = gaps.current[i] ?? target
        const v = vels.current[i] ?? 0
        const accel = (-SPRING.stiffness * (x - target) - SPRING.damping * v) / SPRING.mass
        const nv = v + accel * dt
        const nx = x + nv * dt
        if (Math.abs(nx - target) < 0.05 && Math.abs(nv) < 0.05) {
          gaps.current[i] = target
          vels.current[i] = 0
        } else {
          gaps.current[i] = nx
          vels.current[i] = nv
          moving = true
        }
        paint(i, gaps.current[i])
      })

      if (moving) raf.current = requestAnimationFrame(step)
    }

    raf.current = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf.current)
  }, [active, span, items, isOpen])

  return (
    <nav className={['gnav', className].filter(Boolean).join(' ')} aria-label={ariaLabel}>
      <ul className="gnav-list">
        {items.map((item, i) => {
          const selected = item.value !== undefined && item.value === value
          const seamOpenLeft = isOpen(i)
          const seamOpenRight = isOpen(i + 1)

          const body = (
            <>
              {item.icon}
              <span>{item.label}</span>
            </>
          )

          const inner = item.kind === 'static'
            ? <span className="gnav-item gnav-static" style={{ padding: pad, fontSize: font }}>{body}</span>
            : (
              <button
                type="button"
                className="gnav-item"
                style={{ padding: pad, fontSize: font }}
                title={item.title}
                aria-current={selected ? 'true' : undefined}
                onClick={() => (item.kind === 'action' ? item.onSelect?.() : onChange?.(item.value))}
              >
                {body}
              </button>
            )

          return (
            <li
              key={item.key ?? item.label}
              ref={el => { segs.current[i] = el }}
              className="gnav-seg"
              data-selected={selected ? '' : undefined}
              style={{
                marginLeft: i === 0 ? 0 : gaps.current[i] ?? (seamOpenLeft ? span : -1),
                borderTopLeftRadius: seamOpenLeft ? radius : 0,
                borderBottomLeftRadius: seamOpenLeft ? radius : 0,
                borderTopRightRadius: seamOpenRight ? radius : 0,
                borderBottomRightRadius: seamOpenRight ? radius : 0,
              }}
            >
              {i > 0 && (
                <svg
                  aria-hidden="true"
                  className="gnav-neck"
                  width={span}
                  viewBox={`0 0 ${span} ${NECK_H}`}
                  preserveAspectRatio="none"
                >
                  <defs>
                    <linearGradient id={`gnav-neck-${i}`} x1="0" x2="1">
                      <stop offset="0" stopColor={items[i - 1].value !== undefined && items[i - 1].value === value ? 'var(--color-accent)' : 'var(--color-surface)'} />
                      <stop offset="1" stopColor={selected ? 'var(--color-accent)' : 'var(--color-surface)'} />
                    </linearGradient>
                  </defs>
                  <path ref={el => { paths.current[i] = el }} d="" fill={`url(#gnav-neck-${i})`} />
                </svg>
              )}
              {inner}
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
