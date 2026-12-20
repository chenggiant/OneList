const paths = {
  panel: 'M4 4h16q1 0 1 1v14q0 1-1 1H4q-1 0-1-1V5q0-1 1-1M9 4v16',
  home: 'M3 10 12 3l9 7v9q0 2-2 2h-5v-7h-4v7H5q-2 0-2-2Z',
  inbox: 'M3 13 6 5h12l3 8v6H3ZM3 13h5l2 3h4l2-3h5',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5',
  star: 'm12 2 3.1 6.4 7 1-5.1 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5.1-5 7-1Z',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M6 18 18 6',
  right: 'm9 5 7 7-7 7',
  left: 'm15 5-7 7 7 7',
  down: 'm5 9 7 7 7-7',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  keyboard:
    'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2M6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15.5h8',
  folder: 'M3 6q0-2 2-2h5l2.5 3H19q2 0 2 2v9q0 2-2 2H5q-2 0-2-2Z',
  layers: 'M2 7l10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  book: 'M12 6Q8 3 3 5v14q5-2 9 1 4-3 9-1V5q-5-2-9 1v14',
  archive: 'M3 4h18v4H3ZM5 8v12h14V8m-9 4h4',
  check: 'm5 12 4.5 4.5L19 7',
  circle: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0m-13 0 3 3 5-6',
  link: 'M9 15l6-6M10 7l2-2a5 5 0 0 1 7 7l-2 2M7 10l-2 2a5 5 0 0 0 7 7l2-2',
  move: 'M4 12h15m-6-6 6 6-6 6',
  code: 'm7 7-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  copy: 'M9 9h11v12H9ZM15 6V3H4v12h2',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v6h16v-6',
  download: 'M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5',
  undo: 'M3 10h12a6 6 0 0 1 0 12h-3M9 4l-6 6 6 6',
  redo: 'M21 10H9a6 6 0 0 0 0 12h3M15 4l6 6-6 6',
  bullet: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  doc: 'M5 3h10l4 4v14H5ZM14 3v5h5M9 12h6m-6 4h5',
  edit: 'm4 16 12-12q1-1 2 0l2 2q1 1 0 2L8 20l-5 1ZM14 6l4 4',
}
export type Glyph = keyof typeof paths
export function Icon({
  name,
  size = 18,
  filled = false,
}: {
  name: Glyph
  size?: number
  filled?: boolean
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={name === 'more' ? 3.4 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}
export function Brand() {
  return (
    <svg width="27" height="27" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M3 8 16 2 29 8 16 14Z" fill="#247c60" />
      <path d="M3 12 16 18 29 12V17L16 23 3 17Z" fill="#369575" />
      <path d="M3 21 16 27 29 21V25L16 31 3 25Z" fill="#78baa1" />
    </svg>
  )
}

// Deterministic ridge lines keep the small landscape identical on every render.
function ridge(knots: number[], seed: number, trees = 0) {
  let d = 'M0 110'
  const noise = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  for (let x = 0; x < 400; x += 2) {
    const p = (x / 400) * (knots.length - 1),
      a = Math.floor(p)
    const y = (
      knots[a] +
      (knots[a + 1] - knots[a]) * (p - a) +
      noise() * 2 +
      Math.sin(x * 0.18) * 1.4
    ).toFixed(1)
    d += ' L' + x + ' ' + y
    if (trees && noise() > 0.28)
      d += ' l1 -' + (noise() * trees + 1).toFixed(1) + ' L' + (x + 2) + ' ' + y
  }
  return d + ' L400 110Z'
}
const hills = [
  ['#e3eee8', ridge([108, 95, 77, 78, 53, 60, 40, 48, 30, 56, 60, 52, 74], 15)],
  ['#c4ddd3', ridge([106, 98, 92, 80, 71, 60, 67, 65, 51, 67, 44, 39, 60], 22)],
  ['#89b8a8', ridge([110, 105, 97, 90, 82, 72, 81, 88, 73, 65, 68, 47], 13, 4)],
  ['#508e7e', ridge([110, 110, 104, 95, 92, 78, 82, 96, 91, 76, 70], 56, 6)],
  ['#29685a', ridge([112, 114, 110, 104, 95, 89, 98, 105, 96, 91, 73], 33, 9)],
]
export function Landscape() {
  return (
    <svg className="landscape" viewBox="0 0 400 110" aria-hidden="true">
      <defs>
        <linearGradient id="fade">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".37" stopColor="white" />
          <stop offset=".87" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask id="edge">
          <rect width="400" height="110" fill="url(#fade)" />
        </mask>
        <path
          id="pine"
          d="M0 0-4 13-2 12-7 23-4 22-9 33-5 32-12 43-2 42-1 52H1L2 42 12 43 5 32 9 33 4 22 7 23 2 12 4 13Z"
        />
      </defs>
      <g mask="url(#edge)">
        <circle cx="279" cy="39" r="26" fill="#fad3a2" />
        {hills.map(([fill, d]) => (
          <path key={fill} fill={fill} d={d} />
        ))}
        <g fill="#205b50">
          {[
            [301, 78, 0.72],
            [316, 66, 1],
            [328, 75, 0.7],
            [343, 53, 1.22],
            [359, 67, 1],
            [368, 45, 1.35],
            [122, 90, 0.5],
            [150, 80, 0.66],
            [165, 87, 0.55],
          ].map(([x, y, s]) => (
            <use key={x} href="#pine" transform={'translate(' + x + ' ' + y + ') scale(' + s + ')'} />
          ))}
        </g>
      </g>
      <path
        d="M145 36q6-1 10 4 2-6 9-7m14-12q5 0 8 3 2-5 7-5m6 13q4 0 6 3 2-4 6-4"
        fill="none"
        stroke="#648d80"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}
