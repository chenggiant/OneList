const paths = {
  menu: 'M4 6.5h16M4 12h16M4 17.5h16',
  arrowLeft: 'M19 12H5m6-6-6 6 6 6',
  panel: 'M4 4h16q1 0 1 1v14q0 1-1 1H4q-1 0-1-1V5q0-1 1-1M9 4v16',
  home: 'M3.5 10.5 12 3.5l8.5 7V19a1.5 1.5 0 0 1-1.5 1.5h-4.5v-6h-5v6H5A1.5 1.5 0 0 1 3.5 19Z',
  inbox: 'M3 13 6 5h12l3 8v6H3ZM3 13h5l2 3h4l2-3h5',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  search: 'M16.5 10.5a6 6 0 1 1-12 0 6 6 0 1 1 12 0M15 15l5 5',
  star: 'm12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.3L12 17.5l-5.7 3 1.1-6.3-4.6-4.5 6.4-.9Z',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M6 18 18 6',
  right: 'm9 5 7 7-7 7',
  left: 'm15 5-7 7 7 7',
  down: 'm5 9 7 7 7-7',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
  moreVertical: 'M12 5.5v.1m0 6.3v.1m0 6.3v.1',
  list: 'M8.5 6.5H19.5M8.5 12H19.5M8.5 17.5H19.5M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01',
  board: 'M4 5.5A1 1 0 0 1 5 4.5h3a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1ZM10 5.5a1 1 0 0 1 1-1h2.5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H11a1 1 0 0 1-1-1ZM15.5 5.5a1 1 0 0 1 1-1H19a1 1 0 0 1 1 1v10.5a1 1 0 0 1-1 1h-2.5a1 1 0 0 1-1-1Z',
  newPane: 'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5ZM10.5 4v16M15.25 9.75v4.5M13 12h4.5',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z',
  tag: 'M4 9h16M4 15h16M10 3 8 21M16 3l-2 18',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  keyboard:
    'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2M6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15.5h8',
  folder: 'M3 6q0-2 2-2h5l2.5 3H19q2 0 2 2v9q0 2-2 2H5q-2 0-2-2Z',
  layers: 'M2 7l10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  book: 'M12 6Q8 3 3 5v14q5-2 9 1 4-3 9-1V5q-5-2-9 1v14',
  archive: 'M3 4h18v4H3ZM5 8v12h14V8m-9 4h4',
  check: 'm5 12.5 4.5 4.5L19 7',
  circle: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0m-13 0 3 3 5-6',
  link: 'M9 15l6-6M10 7l2-2a5 5 0 0 1 7 7l-2 2M7 10l-2 2a5 5 0 0 0 7 7l2-2',
  unlink: 'M10 13a4 4 0 0 0 5.66.34l2.83-2.83a4 4 0 0 0-5.66-5.66L11.5 6.1M14 11a4 4 0 0 0-5.66-.34L5.51 13.5a4 4 0 0 0 5.66 5.66l1.33-1.33M4 4l16 16',
  mirror: 'M12 3 21 12l-9 9-9-9Z',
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
  expandFull: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  external: 'M14 4h6v6M10 14 20 4M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5',
  arrowUpRight: 'M7 17 17 7M9 7h8v8',
  paperclip: 'm21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.6 5.6l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5',
  sliders: 'M4 7h16M7 12h10M10 17h4',
  calendar: 'M4 6h16q1 0 1 1v13q0 1-1 1H4q-1 0-1-1V7q0-1 1-1M8 3v4m8-4v4M3 10h18',
  calendarDay: 'M4 6h16q1 0 1 1v13q0 1-1 1H4q-1 0-1-1V7q0-1 1-1M8 3v4m8-4v4M3 10h18M9 15h2v3h-2z',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z',
  image: 'M4 5h16q1 0 1 1v12q0 1-1 1H4q-1 0-1-1V6q0-1 1-1m4.5 4.5a1.5 1.5 0 1 0 0 .01M21 15l-4.5-4.5L7 20',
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
  if (name === 'moreVertical') {
    return (
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
        <circle cx="12" cy="5.5" r="1.5" />
        <circle cx="12" cy="12" r="1.5" />
        <circle cx="12" cy="18.5" r="1.5" />
      </svg>
    )
  }
  const isDots = name === 'more'
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={isDots ? 2.6 : 1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}

export function ExpandTriangle({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 20 20"
      className={open ? 'wf-triangle open' : 'wf-triangle'}
    >
      <path
        d="M13.75 9.56879C14.0833 9.76124 14.0833 10.2424 13.75 10.4348L8.5 13.4659C8.16667 13.6584 7.75 13.4178 7.75 13.0329L7.75 6.97072C7.75 6.58582 8.16667 6.34525 8.5 6.5377L13.75 9.56879Z"
        fill="currentColor"
      />
    </svg>
  )
}

export function BulletMark({ mirrored = false }: { mirrored?: boolean }) {
  if (mirrored) {
    return (
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18">
        <path d="M9 4.5 L4.5 9 L9 13.5 L13.5 9 Z" fill="currentColor" />
      </svg>
    )
  }
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18">
      <circle cx="9" cy="9" r="3.5" fill="currentColor" />
    </svg>
  )
}

export function CrumbChevron() {
  return (
    <svg aria-hidden="true" width="5" height="8" viewBox="0 0 5 8" fill="none" className="wf-crumb-chevron">
      <path d="M0.75 0.75 L4.25 4 L0.75 7.25" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function RowDotsIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
      <circle cx="3.25" cy="8" r="1.4" />
      <circle cx="8" cy="8" r="1.4" />
      <circle cx="12.75" cy="8" r="1.4" />
    </svg>
  )
}
