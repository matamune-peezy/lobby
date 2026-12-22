// The clock of a tab nobody looks at (./TabTicks). A browser holds the timers of a page nobody looks at to one a
// second, and those of its workers to nothing. The page says how often, and then answers every tick: one
// that has not been answered is not followed by another, so a page that was busy is not sent all it missed.
let waiting = false;
self.onmessage = ({ data }) => {
  waiting = false;
  if (typeof data !== 'number') return;
  setInterval(() => {
    if (waiting) return;
    waiting = true;
    postMessage(0);
  }, data);
};
