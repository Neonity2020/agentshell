const icons = {
  mark: 'm4 5 7 7-7 7m9 0h7',
  plus: 'M12 5v14M5 12h14',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
  archive: 'M3 4h18v5H3ZM5 9v11h14V9m-9 4h4',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  trash: 'M4 6h16m-14 0 1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  keyboard: 'M2 5h20v14H2ZM6 9h.1m4 0h.1m4 0h.1m4 0h.1M6 12h.1m4 0h.1m4 0h.1m4 0h.1M8 15h8',
  folder: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0 4h18',
  chat: 'M21 14a4 4 0 0 1-4 4H9l-6 3V8a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z',
  bot: 'M12 3v4M9 3h3M7 7h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3ZM9 12v3m6-3v3M2 12v3m20-3v3',
  persona: 'M3 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm5-4v6m-3-3h6',
  down: 'm6 9 6 6 6-6',
  send: 'M12 20V4m-7 7 7-7 7 7',
  stop: 'M6 6h12v12H6Z',
  close: 'M6 6l12 12M6 18 18 6',
  settings:
    'M10 3h4l.7 2.3 2.2 1.3 2.4-.5 2 3.5-1.7 1.8v2.2l1.7 1.8-2 3.5-2.4-.5-2.2 1.3' +
    'L14 22h-4l-.7-2.3-2.2-1.3-2.4.5-2-3.5 1.7-1.8v-2.2L2.7 9.6l2-3.5 2.4.5 2.2-1.3Z' +
    'M9 12.5a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  sidebar: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M9 4v16',
  check: 'm4 12 5 5L20 6',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  branch: 'M6 3v12m12-6q0 8-9 8M3 18a3 3 0 1 1 6 0 3 3 0 1 1-6 0M15 6a3 3 0 1 1 6 0 3 3 0 1 1-6 0',
  bug:
    'm8 3 2 2m6-2-2 2M7 10a5 5 0 0 1 10 0v6a5 5 0 0 1-10 0Zm0 1h10m-5 0v10' +
    'M3 7l4 3m-5 4h5m-4 6 4-3m14-10-4 3m5 4h-5m4 6-4-3',
  clock: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 7v5l3 2',
  shield: 'm12 3 8 3v6q0 5-8 9-8-4-8-9V6Zm-3 9 2 2 4-4',
  copy: 'M9 9h12v12H9Zm-6 6V3h12',
  update: 'M12 4v10m-4-4 4 4 4-4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2',
}

export function Icon({ name, size = 16 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={name === 'stop' ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={name === 'mark' ? 2.7 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  )
}
