# @letibot/components

One renderer for the component language: a JSON document an agent writes, drawn the same way in
the chat, in artifact pages and inside MCP App frames. Framework-free, no dependencies.

```js
import { render, validate } from '@letibot/components';
const errors = validate(doc);            // [{path, message}], JSON pointers
const view = render(doc, element, { theme: 'auto' });
view.update(nextDoc);                     // keeps an open lightbox
```

`dist/components.js` is the same code as a classic script that sets `globalThis.LetibotComponents`,
for frames with no origin to import from.

v0.1 draws `stack text notice image gallery carousel` (tap opens a full-screen viewer with swipe,
pinch, wheel and double-tap zoom) and the dashboard set `dashboard number series gauge progress
status log`. Every timed tile shows its age and turns stale against the page clock, so a page whose
refresher died still says so.

`live/dashd.mjs` keeps dashboards current without the agent that asked for one: a spec binds tiles
to sources (a process, a log file with a parser, an HTTP endpoint), and dashd refreshes, publishes,
freezes the page when the owner process ends and collects it after a TTL.

    node live/dashd.mjs attach --id copy-1 --title "Model copy" --pid 1234 \
      --log copy.log --parse rsync-progress2 --exit-file copy.exit
    node live/dashd.mjs run

Tests: `npm test` (node), `PLAYWRIGHT=<dir with playwright> npm run test:browser` (Chromium,
reflow rows in both themes).
