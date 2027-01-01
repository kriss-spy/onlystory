// Injected from the instrumentation APK only. No fixtures, cache seeding or
// network responses are supplied by this script.
async function runStoryTest(id, resume, fault) {
  const state = (window.storyTest = {});
  const $ = (selector) => document.querySelector(selector);
  const data = () => JSON.parse(localStorage.getItem('onlystory.v1') || '{}');
  const frames = () => data().saves?.[id]?.frames ?? [];
  const passage = () => frames().at(-1)?.node;
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const game = id.split('-')[0];

  async function wait(label, read, seconds = 45) {
    state.step = label;
    const until = performance.now() + seconds * 1000;
    do {
      const alert = $(
        '.acquisition-page [role=alert], .reader-gate [role=alert], .stage [role=alert], .unsupported-notice',
      );
      if (alert) {
        const retry = $('.acquisition-card button.primary-button');
        if (
          label === 'download and import' &&
          /timeout|timed out/i.test(alert.innerText) &&
          retry?.textContent.includes('Retry') &&
          (state.timeoutRetries ?? 0) < 2
        ) {
          state.timeoutRetries = (state.timeoutRetries ?? 0) + 1;
          retry.click();
          await delay(750);
          continue;
        }
        throw Error(alert.innerText);
      }
      const value = read();
      if (value) return value;
      await delay(250);
    } while (performance.now() < until);
    throw Error('timeout');
  }

  // The instrumentation runner acknowledges a checkpoint after applying the
  // native lifecycle or I/O change. A timeout here must fail the test.
  async function checkpoint(action) {
    state.step = state.action = action;
    for (let i = 0; i < 600; i++) {
      if (!state.action) return;
      await delay(100);
    }
    throw Error('Instrumentation did not acknowledge ' + action);
  }

  async function retryAfterFailure() {
    state.step = 'wait for recoverable error';
    for (let i = 0; i < 480; i++) {
      if (data().installed?.[id] || $('.acquisition-card .success-text'))
        throw Error('Partial installation marked complete');
      const error = $('.acquisition-card [role=alert]')?.innerText;
      const retry = $('.acquisition-card button.primary-button');
      if (error && retry?.textContent.includes('Retry')) {
        if (
          fault === 'network' &&
          (!error.includes('connect to a VPN') ||
            !/Network error \([\w.-]+\)/.test(error))
        )
          throw Error('Missing host or network guidance: ' + error);
        if (fault === 'storage' && error.includes('VPN'))
          throw Error('Unexpected network guidance for a storage error');
        state.recoveredError = error;
        await checkpoint('restore');
        retry.click();
        await delay(500);
        return;
      }
      await delay(250);
    }
    throw Error('Expected a visible download failure and retry button');
  }

  // Observe callback cadence on the real Live2D scene. This measures WebView
  // scheduling, not GPU-presented frames or an animation quality threshold.
  async function sampleFrames() {
    state.step = 'sample Live2D frame timing';
    const gaps = [];
    let last;
    let handle;
    function frame(time) {
      if (last !== undefined) gaps.push(time - last);
      last = time;
      handle = requestAnimationFrame(frame);
    }
    handle = requestAnimationFrame(frame);
    await delay(5000);
    cancelAnimationFrame(handle);
    gaps.sort((a, b) => a - b);
    state.frameTiming = {
      callbacks: last === undefined ? 0 : gaps.length + 1,
      longestMs: gaps.length ? Math.round(gaps.at(-1)) : null,
      p95Ms: gaps.length
        ? Math.round(gaps[Math.ceil(gaps.length * 0.95) - 1])
        : null,
    };
  }

  function navigate(path) {
    history.pushState(
      { idx: (history.state?.idx ?? 0) + 1, key: crypto.randomUUID() },
      '',
      path,
    );
    window.dispatchEvent(
      new PopStateEvent('popstate', { state: history.state }),
    );
  }

  function stageReady() {
    if (game === 'gfl1')
      return $('.gfl1-stage img.scene-background')?.naturalWidth > 0;
    if (game === 'pjsk') {
      const layers = $('[data-testid=pjsk-layers]');
      return (
        layers?.playbackDiagnostics?.ready &&
        layers.playbackDiagnostics.models.length &&
        $('.pjsk-stage[aria-busy=false] canvas')?.width > 0
      );
    }
    return $('.ba-stage[aria-busy=false] canvas')?.width > 0;
  }

  // Observe actual reader audio rather than playing a separate test sound.
  function observePlayback() {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const result = start.apply(this, args);
      const time = this.context.currentTime;
      const duration = this.buffer?.duration;
      setTimeout(() => {
        if (
          duration > 0 &&
          this.context.state === 'running' &&
          this.context.currentTime > time
        )
          state.audio = 'Web Audio';
      }, 250);
      return result;
    };
    document.addEventListener(
      'timeupdate',
      (event) => {
        if (
          event.target instanceof HTMLAudioElement &&
          event.target.currentTime > 0 &&
          !event.target.muted
        )
          state.audio = 'HTML audio';
      },
      true,
    );
  }

  try {
    if (window.onlystoryDesktop?.platform !== 'android')
      throw Error('Android bridge unavailable');
    if (!resume) {
      navigate('/downloads/storage');
      const settings = '[aria-labelledby=live-discovery-heading]';
      const autoSync = await wait('open library settings', () =>
        $(settings + ' input[type=checkbox]'),
      );
      if (autoSync.checked) autoSync.click();
      if (game === 'gfl1') {
        const sync = await wait(
          'wait for catalog sync',
          () =>
            [...document.querySelectorAll(settings + ' button')].find(
              (button) =>
                button.textContent.trim() === 'Sync GFL1' && !button.disabled,
            ),
          180,
        );
        sync.click();
        // React publishes the syncing state after catalog hydration.
        await delay(500);
        await wait(
          'sync Girls’ Frontline',
          () => !sync.disabled && !$(settings + ' .sync-spin'),
          120,
        );
      }
    }
    navigate('/downloads/' + id);
    if (!resume) {
      const download = await wait('find download', () =>
        $('.acquisition-card button.primary-button'),
      );
      if (fault === 'storage') await checkpoint('read-only');
      download.click();
      if (id === 'ba-jp-11001') {
        await wait('start original downloads', () =>
          $('.acquisition-card [role=status] p')?.innerText.includes(
            'Downloading original files',
          ),
        );
        await checkpoint('background');
        state.resumedDuringDownload = true;
      }
      if (fault === 'network') {
        const stop = await wait(
          'wait for partial download',
          () => {
            const progress = $('.acquisition-card [role=status] p')?.innerText;
            const count = progress?.match(
              /Downloading original files · (\d+) \/ (\d+)/,
            );
            if (count && +count[1] >= 4 && +count[1] < +count[2]) {
              state.interrupted = progress;
              return $('.acquisition-card [role=status] button');
            }
            if ($('.acquisition-card .success-text'))
              throw Error('Missed partial download');
          },
          120,
        );
        stop.click();
        const retry = await wait(
          'check cancellation',
          () =>
            $('.acquisition-card [role=status]')?.innerText.includes(
              'Canceled',
            ) && $('.acquisition-card button.primary-button'),
        );
        if (data().installed?.[id]) throw Error('Canceled story was installed');
        await checkpoint('disconnect');
        retry.click();
      }
      if (fault) await retryAfterFailure();
      await wait(
        'download and import',
        () => {
          state.progress = $('.acquisition-card [role=status] p')?.innerText;
          return $('.acquisition-card .success-text') && data().installed?.[id];
        },
        game === 'ba' ? 600 : 240,
      );
    }
    const read = await wait('open installed story', () =>
      $('.acquisition-card a.primary-button'),
    );
    let files = data().installations?.[id]?.files ?? [];
    if (game === 'pjsk') {
      const inventory = await window.onlystoryDesktop.mediaCache.match(
        files[0],
      );
      const manifest = await inventory?.json();
      if (manifest?.id !== id) throw Error('Invalid Project SEKAI inventory');
      files = manifest.files;
    }
    state.files = files.length;
    if (!data().installed?.[id] || !(state.files > 1))
      throw Error('Missing installed media');
    if (resume && passage() !== resume)
      throw Error('Stored passage was lost on restart');
    observePlayback();
    const responseTest = id === 'ba-jp-11000';
    if (responseTest && !resume) {
      navigate('/read/ba/ba-jp-11000?line=11000%3A91');
      const answer = await wait('show response', () =>
        $('.story-choices > button'),
      );
      answer.click();
      await wait(
        'save response',
        () =>
          passage() === '11000:92' &&
          JSON.parse(
            new URLSearchParams(location.search).get('choices') ?? '{}',
          )['11000:91'] === 's0',
      );
      state.choice = 's0';
    } else read.click();
    await wait('render scene', stageReady, 90);
    await wait('show dialogue', () =>
      $('.dialogue-window:not([hidden]) p')?.textContent.trim(),
    );
    // A scene can render and advance even when black text sits on black bars.
    const panel = $('.dialogue-window:not([hidden])');
    const background = getComputedStyle(panel).backgroundColor;
    const pixel = document.createElement('canvas').getContext('2d');
    pixel.fillStyle = 'transparent';
    pixel.fillStyle = background;
    pixel.fillRect(0, 0, 1, 1);
    if (pixel.getImageData(0, 0, 1, 1).data[3] === 0)
      throw Error('Transparent default dialogue background: ' + background);
    state.background = background;
    state.scene = game;
    if (
      resume &&
      (passage() !== resume ||
        new URLSearchParams(location.search).get('line') !== resume)
    )
      throw Error('Reader did not resume at saved passage');
    if (
      responseTest &&
      resume &&
      JSON.parse(new URLSearchParams(location.search).get('choices') ?? '{}')[
        '11000:91'
      ] !== 's0'
    )
      throw Error('Response lost on restart');
    if (!resume) {
      const current = passage();
      await checkpoint('background');
      await wait('render after foreground', stageReady);
      if (passage() !== current) throw Error('Lost place while in background');
      state.resumed = true;
    }
    const startCount = frames().length;
    await wait('advance passage', () => {
      if (frames().length > Math.max(1, startCount)) return true;
      const button =
        $('.story-choices button, .ba-touch-target') ?? $('.advance-button');
      if (button && !button.disabled) button.click();
    });
    await wait(
      'render next scene',
      () =>
        stageReady() &&
        ($('.story-choices button') ||
          $('.dialogue-window:not([hidden]) p')?.textContent.trim()),
    );
    const choice = $('.story-choices button');
    if (choice) {
      const prompt = passage();
      choice.click();
      await wait(
        'advance after choice',
        () => passage() !== prompt && stageReady(),
      );
      state.choice = prompt;
    }
    const next = passage();
    // A silent renderer should fail the test but still exercise offline resume.
    state.step = 'play audio';
    await delay(1200);
    for (let i = 0; !state.audio && i < 30; i++) await delay(250);
    if (resume && game === 'pjsk') await sampleFrames();
    if (!next || next === resume || next !== passage())
      throw Error('Passage did not persist');
    state.passage = next;
  } catch (error) {
    state.failure = [
      state.step,
      String(error),
      location.pathname,
      document.body.innerText.slice(0, 900),
    ].join(' | ');
  }
}
