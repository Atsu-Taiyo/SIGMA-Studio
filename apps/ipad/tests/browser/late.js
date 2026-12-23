// The page of `SIGMA_NOTE_TEST_SLOW=1` (`serve.mjs`): its frames come 100 ms late and its timers 60 ms, as on a busy machine.
(() => {
  const frame = requestAnimationFrame.bind(window), cancel = cancelAnimationFrame.bind(window), timer = setTimeout.bind(window), off = new Set();
  window.requestAnimationFrame = run => {
    const id = frame(() => timer(() => { if (!off.delete(id)) run(performance.now()); }, 100));
    return id;
  };
  window.cancelAnimationFrame = id => { off.add(id); cancel(id); };
  window.setTimeout = (run, ms = 0, ...rest) => timer(run, ms + 60, ...rest);
})();
