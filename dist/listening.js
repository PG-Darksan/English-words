/* 聞き流しモジュール (dist/listening.js) */
(function (global) {
  'use strict';

  const PART_GAP_MS = 250;
  const ITEM_GAP_MS = 600;
  const START_TIMEOUT_MS = 8000;

  let app = null;
  let els = {};

  const state = {
    kind: 'word',
    level: 'all',
    rate: 1.0,
    startPos: 1,
    speakMeaning: true,
    speakExample: true,
    items: [],
    currentIndex: 0,
    currentPart: 'word', // 'word' | 'meaning' | 'example'
    status: 'idle', // 'idle' | 'playing' | 'paused' | 'completed' | 'error'
    japaneseSkipped: false,
    playbackToken: 0,
    gapTimer: null,
    watchdogTimer: null,
    activeUtterance: null,
  };

  function clearTimers() {
    if (state.gapTimer !== null) {
      clearTimeout(state.gapTimer);
      state.gapTimer = null;
    }
    if (state.watchdogTimer !== null) {
      clearTimeout(state.watchdogTimer);
      state.watchdogTimer = null;
    }
  }

  function cancelSpeech(forceCancel) {
    state.playbackToken += 1;
    clearTimers();
    state.activeUtterance = null;
    if (app && typeof app.safeCancelSynth === 'function') {
      return app.safeCancelSynth(Boolean(forceCancel));
    }
    if (app && app.isSpeechSupported()) {
      const synth = global.speechSynthesis;
      const wasBusy = Boolean(synth.speaking || synth.pending);
      if (wasBusy || forceCancel) {
        try {
          synth.cancel();
        } catch {
          // Ignore synthesis cancel errors
        }
      }
      return wasBusy;
    }
    return false;
  }

  function showNotice(message, tone) {
    if (!els.notice) return;
    if (!message) {
      els.notice.hidden = true;
      els.notice.textContent = '';
      els.notice.className = 'notice-banner';
      return;
    }
    els.notice.textContent = message;
    els.notice.className = 'notice-banner' + (tone ? ' is-' + tone : '');
    els.notice.hidden = false;
  }

  function rebuildItems(resetStart) {
    if (!app) return;
    state.items = app.filterItems(state.kind, state.level);
    const total = state.items.length;

    if (resetStart) {
      state.startPos = 1;
    } else if (total > 0) {
      state.startPos = Math.min(Math.max(1, state.startPos), total);
    } else {
      state.startPos = 1;
    }

    els.startInput.min = '1';
    els.startInput.max = String(Math.max(1, total));
    els.startInput.value = String(state.startPos);
    els.startInput.disabled = total === 0;
    els.rangeHint.textContent = total > 0 ? `(1〜${total.toLocaleString('ja-JP')})` : '(0件)';

    state.currentIndex = total > 0 ? state.startPos - 1 : 0;
    state.currentPart = 'word';
    state.status = 'idle';
    state.japaneseSkipped = false;
    showNotice('');
    render();
  }

  function getPartsOrder() {
    const parts = ['word'];
    if (state.speakMeaning && !state.japaneseSkipped) {
      parts.push('meaning');
    }
    if (state.speakExample) {
      parts.push('example');
    }
    return parts;
  }

  function getStatusLabel() {
    switch (state.status) {
      case 'playing':
        return '再生中';
      case 'paused':
        return '一時停止';
      case 'completed':
        return '完了';
      case 'error':
        return '一時停止（エラー）';
      default:
        return '待機中';
    }
  }

  function render() {
    const total = state.items.length;
    const speechOk = Boolean(app && app.isSpeechSupported());
    const hasItems = total > 0;
    const item = hasItems ? state.items[state.currentIndex] : null;

    els.statusBadge.textContent = getStatusLabel();
    els.position.textContent = hasItems
      ? `${(state.currentIndex + 1).toLocaleString('ja-JP')} / ${total.toLocaleString('ja-JP')}`
      : '0 / 0';

    if (!item) {
      els.display.hidden = true;
      els.empty.hidden = false;
    } else {
      els.display.hidden = false;
      els.empty.hidden = true;
      els.itemKind.textContent = app.KIND_LABELS[item.kind] || item.kind;
      els.itemLevel.textContent = app.LEVEL_LABELS[item.level] || item.level;
      els.itemLevel.dataset.level = item.level;
      els.word.textContent = item.word;
      els.meaning.textContent = app.extractPrimaryMeaning(item);
      els.example.textContent = item.example;
    }

    const isPlaying = state.status === 'playing';
    const isPaused = state.status === 'paused' || state.status === 'error';

    els.playBtn.textContent = isPaused ? '再開' : '再生';
    els.playBtn.disabled = !speechOk || !hasItems || isPlaying;
    els.pauseBtn.disabled = !speechOk || !hasItems || !isPlaying;
    els.stopBtn.disabled = !hasItems || (state.status === 'idle' && state.currentIndex === Math.max(0, state.startPos - 1));
    els.prevBtn.disabled = !hasItems || state.currentIndex <= 0;
    els.nextBtn.disabled = !hasItems || state.currentIndex >= total - 1;

    if (!speechOk && hasItems) {
      showNotice('このブラウザーでは音声読み上げ機能を利用できません。語彙の表示と移動のみ利用できます。', 'warning');
    }
  }

  function getTextForPart(item, part) {
    if (part === 'word') return item.word;
    if (part === 'meaning') return app.extractPrimaryMeaning(item);
    if (part === 'example') return item.example;
    return '';
  }

  function scheduleNextStep(token) {
    if (token !== state.playbackToken || state.status !== 'playing') return;

    const parts = getPartsOrder();
    const curIdx = parts.indexOf(state.currentPart);
    const nextPart = curIdx >= 0 && curIdx + 1 < parts.length ? parts[curIdx + 1] : null;

    if (nextPart) {
      state.currentPart = nextPart;
      state.gapTimer = setTimeout(() => {
        state.gapTimer = null;
        if (token !== state.playbackToken || state.status !== 'playing') return;
        speakCurrentPart(token);
      }, PART_GAP_MS);
      return;
    }

    // Move to next item
    if (state.currentIndex + 1 < state.items.length) {
      state.currentIndex += 1;
      state.currentPart = 'word';
      render();
      state.gapTimer = setTimeout(() => {
        state.gapTimer = null;
        if (token !== state.playbackToken || state.status !== 'playing') return;
        speakCurrentPart(token);
      }, ITEM_GAP_MS);
      return;
    }

    // Reached end of list
    clearTimers();
    state.status = 'completed';
    state.currentPart = 'word';
    render();
    if (state.japaneseSkipped) {
      showNotice(
        '日本語の音声を利用できなかったため主な意味を省略し、範囲の最後まで再生を完了しました。「再生」で設定した開始位置からもう一度再生できます。',
        'warning'
      );
    } else {
      showNotice('範囲の最後まで再生を完了しました。「再生」で設定した開始位置からもう一度再生できます。');
    }
  }

  function handleJapaneseUnavailable(token) {
    if (token !== state.playbackToken || state.status !== 'playing') return;
    state.japaneseSkipped = true;
    showNotice('日本語の音声を利用できないため、主な意味の読み上げを省略して英語を続けます。', 'warning');
    // Immediately advance past 'meaning' to 'example' (if enabled) or next item
    if (state.speakExample) {
      state.currentPart = 'example';
      state.gapTimer = setTimeout(() => {
        state.gapTimer = null;
        if (token !== state.playbackToken || state.status !== 'playing') return;
        speakCurrentPart(token);
      }, PART_GAP_MS);
    } else if (state.currentIndex + 1 < state.items.length) {
      state.currentIndex += 1;
      state.currentPart = 'word';
      render();
      state.gapTimer = setTimeout(() => {
        state.gapTimer = null;
        if (token !== state.playbackToken || state.status !== 'playing') return;
        speakCurrentPart(token);
      }, ITEM_GAP_MS);
    } else {
      clearTimers();
      state.status = 'completed';
      state.currentPart = 'word';
      render();
      showNotice('日本語の音声を利用できなかったため主な意味を省略し、範囲の最後まで再生を完了しました。');
    }
  }

  function handleEnglishFailure(token, message) {
    if (token !== state.playbackToken) return;
    cancelSpeech();
    state.status = 'paused';
    render();
    showNotice(message || '英語の読み上げでエラーが発生しました。「再開」ボタンで続きから再生できます。', 'error');
  }

  function speakCurrentPart(token) {
    if (token !== state.playbackToken || state.status !== 'playing') return;
    const item = state.items[state.currentIndex];
    if (!item) {
      stopPlayback();
      return;
    }

    const part = state.currentPart;
    if (part === 'meaning') {
      if (state.japaneseSkipped) {
        scheduleNextStep(token);
        return;
      }
      if (!app.isJapaneseVoiceAvailable()) {
        handleJapaneseUnavailable(token);
        return;
      }
    }

    const text = getTextForPart(item, part);
    if (!text) {
      scheduleNextStep(token);
      return;
    }

    const lang = part === 'meaning' ? 'ja-JP' : 'en-US';
    let utterance;
    try {
      utterance = new global.SpeechSynthesisUtterance(text);
    } catch {
      if (part === 'meaning') {
        handleJapaneseUnavailable(token);
      } else {
        handleEnglishFailure(token);
      }
      return;
    }

    utterance.lang = lang;
    utterance.rate = state.rate;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;
    const voice = app.pickVoice(lang);
    // On Android, forcing a non-default voice often causes silent TTS failure
    if (voice && (!app.IS_ANDROID || voice.default)) {
      utterance.voice = voice;
    }

    let started = false;
    let settled = false;
    state.activeUtterance = utterance;

    clearTimers();
    state.watchdogTimer = setTimeout(() => {
      state.watchdogTimer = null;
      if (settled || started || token !== state.playbackToken || state.status !== 'playing') return;
      settled = true;
      try {
        global.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
      if (part === 'meaning') {
        handleJapaneseUnavailable(token);
      } else {
        handleEnglishFailure(token, '音声の開始を確認できなかったため一時停止しました。「再開」ボタンでやり直せます。');
      }
    }, START_TIMEOUT_MS);

    utterance.onstart = () => {
      if (token !== state.playbackToken) return;
      started = true;
      if (state.watchdogTimer !== null) {
        clearTimeout(state.watchdogTimer);
        state.watchdogTimer = null;
      }
    };

    utterance.onend = () => {
      if (settled || token !== state.playbackToken) return;
      settled = true;
      if (state.watchdogTimer !== null) {
        clearTimeout(state.watchdogTimer);
        state.watchdogTimer = null;
      }
      state.activeUtterance = null;
      scheduleNextStep(token);
    };

    utterance.onerror = (event) => {
      if (settled || token !== state.playbackToken) return;
      settled = true;
      if (state.watchdogTimer !== null) {
        clearTimeout(state.watchdogTimer);
        state.watchdogTimer = null;
      }
      state.activeUtterance = null;
      const errType = event && event.error ? String(event.error) : '';
      if (errType === 'canceled' || errType === 'interrupted') {
        return;
      }
      if (part === 'meaning') {
        handleJapaneseUnavailable(token);
      } else {
        handleEnglishFailure(token, '英語の音声再生でエラーが発生しました。「再開」ボタンで続きから再生できます。');
      }
    };

    try {
      global.speechSynthesis.speak(utterance);
      if (global.speechSynthesis.paused) {
        global.speechSynthesis.resume();
      }
    } catch {
      settled = true;
      clearTimers();
      if (part === 'meaning') {
        handleJapaneseUnavailable(token);
      } else {
        handleEnglishFailure(token);
      }
    }
  }

  function startOrResume() {
    if (!app || !app.isSpeechSupported() || state.items.length === 0) return;
    if (typeof app.unlockMobileAudio === 'function') {
      app.unlockMobileAudio();
    }
    const wasBusy = app.stopSharedSpeech(false);

    // Sync start position from input
    const parsedStart = parseInt(els.startInput.value, 10);
    if (Number.isFinite(parsedStart)) {
      state.startPos = Math.min(Math.max(1, parsedStart), state.items.length);
      els.startInput.value = String(state.startPos);
    }

    if (state.status === 'idle' || state.status === 'completed') {
      state.currentIndex = state.startPos - 1;
      state.currentPart = 'word';
      state.japaneseSkipped = false;
      showNotice('');
    } else if (state.status === 'paused' || state.status === 'error') {
      // If paused after error, clear error notice (keep Japanese skip notice if active)
      if (!state.japaneseSkipped) {
        showNotice('');
      }
    }

    const wasListeningBusy = cancelSpeech(false);
    state.status = 'playing';
    const token = state.playbackToken;
    render();
    if (wasBusy || wasListeningBusy) {
      state.gapTimer = setTimeout(() => {
        state.gapTimer = null;
        if (token !== state.playbackToken || state.status !== 'playing') return;
        speakCurrentPart(token);
      }, 60);
    } else {
      speakCurrentPart(token);
    }
  }

  function pausePlayback(resetToHeadword) {
    if (state.status !== 'playing') return;
    cancelSpeech(true);
    state.status = 'paused';
    if (resetToHeadword) {
      state.currentPart = 'word';
    }
    render();
  }

  function stopPlayback() {
    cancelSpeech(true);
    state.status = 'idle';
    state.japaneseSkipped = false;
    const total = state.items.length;
    if (total > 0) {
      state.startPos = Math.min(Math.max(1, state.startPos), total);
      state.currentIndex = state.startPos - 1;
    } else {
      state.currentIndex = 0;
    }
    state.currentPart = 'word';
    showNotice('');
    render();
  }

  function stepItem(delta) {
    const total = state.items.length;
    if (total === 0) return;
    const nextIdx = Math.min(Math.max(0, state.currentIndex + delta), total - 1);
    if (nextIdx === state.currentIndex) return;

    const wasPlaying = state.status === 'playing';
    const wasBusy = cancelSpeech(wasPlaying);
    state.currentIndex = nextIdx;
    state.currentPart = 'word';

    if (wasPlaying) {
      state.status = 'playing';
      const token = state.playbackToken;
      render();
      if (wasBusy) {
        state.gapTimer = setTimeout(() => {
          state.gapTimer = null;
          if (token !== state.playbackToken || state.status !== 'playing') return;
          speakCurrentPart(token);
        }, 60);
      } else {
        speakCurrentPart(token);
      }
    } else {
      if (state.status === 'completed') {
        state.status = 'paused';
      }
      render();
    }
  }

  function bindEvents() {
    els.kindSelect.addEventListener('change', () => {
      cancelSpeech();
      state.kind = els.kindSelect.value;
      rebuildItems(true);
    });

    els.levelSelect.addEventListener('change', () => {
      cancelSpeech();
      state.level = els.levelSelect.value;
      rebuildItems(true);
    });

    els.rateSelect.addEventListener('change', () => {
      const val = parseFloat(els.rateSelect.value);
      state.rate = Number.isFinite(val) ? val : 1.0;
      if (state.status === 'playing') {
        pausePlayback(false);
      }
    });

    els.startInput.addEventListener('input', () => {
      const total = state.items.length;
      if (total === 0) return;
      const parsed = parseInt(els.startInput.value, 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= total) {
        state.startPos = parsed;
        if (state.status === 'idle' || state.status === 'completed') {
          state.currentIndex = parsed - 1;
          state.currentPart = 'word';
          render();
        }
      }
    });

    els.startInput.addEventListener('change', () => {
      const total = state.items.length;
      if (total === 0) return;
      const parsed = parseInt(els.startInput.value, 10);
      const clamped = Number.isFinite(parsed) ? Math.min(Math.max(1, parsed), total) : 1;
      state.startPos = clamped;
      els.startInput.value = String(clamped);
      if (state.status === 'idle' || state.status === 'completed') {
        state.currentIndex = clamped - 1;
        state.currentPart = 'word';
        render();
      }
    });

    els.meaningCheck.addEventListener('change', () => {
      state.speakMeaning = els.meaningCheck.checked;
      if (state.status === 'playing') {
        pausePlayback(true);
      } else if (state.status === 'paused') {
        state.currentPart = 'word';
      }
    });

    els.exampleCheck.addEventListener('change', () => {
      state.speakExample = els.exampleCheck.checked;
      if (state.status === 'playing') {
        pausePlayback(true);
      } else if (state.status === 'paused') {
        state.currentPart = 'word';
      }
    });

    els.playBtn.addEventListener('click', startOrResume);
    els.pauseBtn.addEventListener('click', () => pausePlayback(false));
    els.stopBtn.addEventListener('click', stopPlayback);
    els.prevBtn.addEventListener('click', () => stepItem(-1));
    els.nextBtn.addEventListener('click', () => stepItem(1));

    global.addEventListener('pagehide', () => pausePlayback(false));
    global.addEventListener('beforeunload', () => pausePlayback(false));
  }

  function init(appApi) {
    app = appApi;
    els = {
      kindSelect: document.getElementById('listen-kind-select'),
      levelSelect: document.getElementById('listen-level-select'),
      rateSelect: document.getElementById('listen-rate-select'),
      rangeHint: document.getElementById('listen-range-hint'),
      startInput: document.getElementById('listen-start-input'),
      meaningCheck: document.getElementById('listen-meaning-check'),
      exampleCheck: document.getElementById('listen-example-check'),
      notice: document.getElementById('listen-notice'),
      statusBadge: document.getElementById('listen-status-badge'),
      position: document.getElementById('listen-position'),
      display: document.getElementById('listen-display'),
      itemKind: document.getElementById('listen-item-kind'),
      itemLevel: document.getElementById('listen-item-level'),
      word: document.getElementById('listen-word'),
      meaning: document.getElementById('listen-meaning'),
      example: document.getElementById('listen-example'),
      empty: document.getElementById('listen-empty'),
      playBtn: document.getElementById('listen-play-btn'),
      pauseBtn: document.getElementById('listen-pause-btn'),
      stopBtn: document.getElementById('listen-stop-btn'),
      prevBtn: document.getElementById('listen-prev-btn'),
      nextBtn: document.getElementById('listen-next-btn'),
      mobileHint: document.getElementById('listen-mobile-hint'),
    };
    if (els.mobileHint && app && app.IS_MOBILE) {
      els.mobileHint.hidden = false;
    }
    bindEvents();
  }

  function onDataReady() {
    cancelSpeech();
    els.kindSelect.value = state.kind;
    els.levelSelect.value = state.level;
    els.rateSelect.value = String(state.rate);
    els.meaningCheck.checked = state.speakMeaning;
    els.exampleCheck.checked = state.speakExample;
    rebuildItems(false);
  }

  function onLeaveView() {
    pausePlayback(false);
  }

  function onEnterView() {
    render();
  }

  global.EijukuListening = {
    init,
    onDataReady,
    onLeaveView,
    onEnterView,
  };
})(window);
