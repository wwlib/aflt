'use strict';

/**
 * Ink components for the live view. Renders `store.view()` and forwards keys
 * to `store.handleInk`; all decisions live in store.js. Ink is ESM-only, so
 * the caller passes in the loaded `ink` module and React (no JSX, no build).
 */

const { textProps } = require('./styles');

function createLiveApp({ React, ink }) {
  const h = React.createElement;
  const { Box, Text, useInput, useStdout } = ink;

  function Segs({ segs, noColor, selected }) {
    return h(
      Text,
      { wrap: 'truncate-end', ...(selected ? textProps('selected') : {}) },
      ...segs.map((s, i) => h(Text, { key: i, ...textProps(s.style, { noColor }) }, s.text))
    );
  }

  function Line({ l, noColor }) {
    return h(Text, { wrap: 'truncate-end', ...textProps(l.style || 'body', { noColor }) }, l.text || ' ');
  }

  function Pane({ title, lines, width, height, noColor, flexGrow }) {
    return h(
      Box,
      { flexDirection: 'column', borderStyle: 'single', width, height, flexGrow: flexGrow || 0, paddingX: 1, overflow: 'hidden' },
      h(Text, { wrap: 'truncate-end', ...textProps('title', { noColor }) }, title || ' '),
      ...lines.map((l, i) => h(Line, { key: i, l, noColor }))
    );
  }

  function ListPane({ v, noColor }) {
    const children = [];
    if (v.empty) children.push(h(Text, { key: 'empty', wrap: 'wrap', ...textProps('muted', { noColor }) }, v.empty));
    for (const l of v.list) {
      if (l.header) children.push(h(Text, { key: l.key, ...textProps('title', { noColor }) }, l.segs[0].text));
      else children.push(h(Segs, { key: l.key, segs: l.segs, noColor, selected: l.selected }));
    }
    return h(
      Box,
      { flexDirection: 'column', borderStyle: 'single', width: v.leftWidth, height: v.bodyHeight, paddingX: 1, overflow: 'hidden' },
      ...children
    );
  }

  function Footer({ v, noColor }) {
    const parts = [];
    v.footer.forEach((k, i) => {
      const gap = i ? '  ' : '';
      if (k.key) {
        parts.push(h(Text, { key: `g${i}` }, gap));
        parts.push(h(Text, { key: `k${i}`, ...textProps('key', { noColor }) }, k.key));
        parts.push(h(Text, { key: `l${i}` }, ` ${k.label}`));
      } else parts.push(h(Text, { key: `l${i}` }, `${gap}${k.label}`));
    });
    return h(Text, { wrap: 'truncate-end' }, ' ', ...parts);
  }

  function LiveApp({ store, noColor, size }) {
    const [, rerender] = React.useReducer((x) => x + 1, 0);
    React.useEffect(() => store.subscribe(rerender), [store]);
    const { stdout } = useStdout();
    useInput((input, key) => {
      Promise.resolve(store.handleInk(input, key)).catch(() => {});
    });
    const columns = (size && size.columns) || (stdout && stdout.columns) || 100;
    const rows = (size && size.rows) || (stdout && stdout.rows) || 30;
    const v = store.view({ columns, rows });

    const header = h(
      Box,
      { justifyContent: 'space-between', width: v.columns },
      h(Text, textProps('header', { noColor }), ` ${v.header.left}`),
      h(Text, textProps(v.header.right.startsWith("Can't") ? 'error' : 'muted', { noColor }), `${v.header.right} `)
    );
    const legend = v.legend
      ? h(Text, { wrap: 'truncate-end', ...textProps('muted', { noColor }) }, ` ${v.legend}`)
      : null;
    const body = v.full
      ? h(Pane, { title: v.full.title, lines: v.full.lines, width: v.columns, height: v.bodyHeight, noColor })
      : h(
          Box,
          { flexDirection: 'row', width: v.columns },
          h(ListPane, { v, noColor }),
          h(Pane, { title: v.detail.title, lines: v.detail.lines, width: v.columns - v.leftWidth, height: v.bodyHeight, noColor })
        );
    const flash = h(
      Box,
      { flexDirection: 'column', width: v.columns },
      ...v.flashLines.map((t, i) => h(Text, { key: i, wrap: 'truncate-end', ...textProps(v.flashError ? 'error' : 'flash', { noColor }) }, t ? ` ${t}` : ' '))
    );
    return h(Box, { flexDirection: 'column', width: v.columns }, header, legend, body, flash, h(Footer, { v, noColor }));
  }

  return { LiveApp };
}

module.exports = {
  createLiveApp,
};
