// One line-icon set on a 16px grid: 1.5px stroke, round caps, currentColor.
const PATHS = {
  today: 'M3 3.5h10a1 1 0 0 1 1 1V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z M2 7h12 M5 2v3 M11 2v3',
  nutrition: 'M3.5 2v3.5a2.25 2.25 0 0 0 4.5 0V2 M5.75 2v12 M12.5 14V2c-1.7.9-2.5 2.8-2.5 5.2 0 1.7.8 2.8 2.5 2.8',
  training: 'M2 6v4 M4.5 4.5v7 M11.5 4.5v7 M14 6v4 M4.5 8h7',
  quit: 'M2 6c2-2.7 4-2.7 6 0s4 2.7 6 0 M2 11c2-2.7 4-2.7 6 0s4 2.7 6 0',
  journey: 'M3.5 14.5v-12 M3.5 3h9L10.5 6l2 3h-9',
  insights: 'M6 10.5a4.5 4.5 0 1 1 4 0V12H6Z M6.5 14.5h3',
  trends: 'M2 11.5 6 7l3 2.5L14 4 M10.5 4H14v3.5',
  coach: 'M3 3h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3.5 3v-3H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z',
  phone: 'M5 1.5h6a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z M7 12h2',
  profile: 'M8 2.5A2.75 2.75 0 1 1 8 8a2.75 2.75 0 0 1 0-5.5Z M3 14c.6-2.5 2.5-3.8 5-3.8s4.4 1.3 5 3.8',
  sun: 'M8 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z M8 1v1.5 M8 13.5V15 M1 8h1.5 M13.5 8H15 M3 3l1 1 M12 12l1 1 M13 3l-1 1 M4 12l-1 1',
  moon: 'M13.5 9.5a5.8 5.8 0 0 1-7-7 5.8 5.8 0 1 0 7 7Z',
  monitor: 'M2.5 2.5h11a1 1 0 0 1 1 1V10a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z M8 11v2.5 M5 13.5h6',
  chevron: 'M6 3.5 10.5 8 6 12.5',
  close: 'M4 4l8 8 M12 4l-8 8',
  search: 'M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9Z M10.3 10.3 14 14',
  lock: 'M4 7h8a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z M5.5 7V5a2.5 2.5 0 0 1 5 0v2',
  sidebar: 'M3 2.5h10a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z M6 2.5v11',
  check: 'M3 8.5 6.5 12 13 4.5',
  plus: 'M8 3v10 M3 8h10'
};

export function icon(name, {label} = {}) {
  if (!Object.hasOwn(PATHS, name)) throw Error(`Unknown icon: ${name}`);
  const element = (tag, attributes) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const svg = element('svg', {
    width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', focusable: 'false',
    ...(label ? {role: 'img', 'aria-label': label} : {'aria-hidden': 'true'})
  });
  svg.append(element('path', {d: PATHS[name]}));
  return svg;
}
