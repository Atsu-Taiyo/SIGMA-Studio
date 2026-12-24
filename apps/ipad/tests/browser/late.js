// The page of `SIGMA_NOTE_TEST_SLOW=1` (`serve.mjs`): its frames come 100 ms late, and its timers and what React draws
// after a move or a timer 60 ms, as they may on a busy machine. What a test does comes at the usual time, so one which does
// not wait for what it needs falls every time, and so does an app which reads what is not drawn yet.
(() => {
  const frame = requestAnimationFrame.bind(window), timer = setTimeout.bind(window);
  let waiting = new Map(), due = new Map(), booked = false, last = 0;
  const draw = now => {
    [due, waiting, booked] = [waiting, new Map(), false];
    // One which fails leaves the others alone.
    for (const run of due.values()) try { run(now); } catch (error) { reportError(error); }
  };
  window.requestAnimationFrame = run => {
    if (!booked) timer(() => frame(draw), 100);
    booked = true;
    waiting.set(++last, run);
    return last;
  };
  window.cancelAnimationFrame = id => { waiting.delete(id); due.delete(id); };
  window.setTimeout = (run, ms, ...rest) => timer(run, ms === undefined ? ms : ms + 60, ...rest);
  // React sends itself a message when it has something to draw.
  window.MessageChannel = class extends MessageChannel {
    constructor() {
      super();
      const port = this.port2, post = port.postMessage.bind(port);
      port.postMessage = (...message) => timer(post, 60, ...message);
    }
  };
})();
