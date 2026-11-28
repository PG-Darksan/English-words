/* 入試英単語 コアアプリ (dist/app.js) */
(function (global) {
  'use strict';

  const STUDY_STORAGE_KEY = 'eijuku-study-v1';
  const PROMO_STORAGE_KEY = 'eijuku-promo-v1';
  const PROMO_DISMISS_MS = 6 * 60 * 60 * 1000; // 6 hours
  const LIST_PAGE_SIZE = 25;
  const VALID_LEVELS = new Set(['foundation', 'standard', 'advanced', 'challenge']);
  const SILENT_WAV_DATA_URI =
    'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
  const SINGLE_EN_WORD_RE = /^[a-z][a-z'-]*$/i;
  const NOVELTY_VOICE_RE =
    /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|eddy|flo|fred|good news|grandma|grandpa|jester|junior|kathy|organ|ralph|reed|rocko|sandy|shelley|superstar|trinoids|whisper|wobble|zarvox)\b/i;
  const PREFERRED_EN_VOICE_RE =
    /(samantha|google us english|alex|ava|allison|karen|daniel|aria|jenny|guy|zira|siri)/i;
  const PREFERRED_JA_VOICE_RE =
    /(kyoko|google 日本語|o-ren|hattori|nanami|haruka|ayumi|siri)/i;

  const UA = (global.navigator && global.navigator.userAgent) || '';
  const IS_IOS =
    /iPhone|iPad|iPod/i.test(UA) ||
    (global.navigator &&
      global.navigator.platform === 'MacIntel' &&
      (global.navigator.maxTouchPoints || 0) > 1);
  const IS_ANDROID = /Android/i.test(UA);
  const IS_MOBILE = IS_IOS || IS_ANDROID || /Mobile/i.test(UA);

  const VIEW_TITLES = {
    study: '学習する',
    listening: '聞き流し',
    quiz: '4択テスト',
    list: '単語一覧',
    review: '復習',
  };

  const KIND_LABELS = {
    word: '単語',
    idiom: '熟語',
    phrasal: '群動詞',
  };

  const LEVEL_LABELS = {
    foundation: '基礎',
    standard: '標準',
    advanced: '発展',
    challenge: '難関',
  };

  const state = {
    status: 'loading', // 'loading' | 'ready' | 'error'
    activeView: 'study',
    allItems: [],
    byKind: { word: [], idiom: [], phrasal: [] },
    byKey: new Map(),

    // Study view state
    studyKind: 'word',
    studyIndex: 0,
    hideTranslation: false, // memory only (resets on reload)
    studyRate: 1.0,
    autoSpeakDisabled: false,

    // Persisted study progress
    known: new Set(),
    favorites: new Set(),
    lastWord: null,
    lastByKind: { word: null, idiom: null, phrasal: null },
    storageAvailable: true,

    // Word list state
    listQuery: '',
    listKind: 'all',
    listLevel: 'all',
    listPage: 1,
    listFiltered: [],
    listDebounceTimer: null,

    // Shared speech synthesis & HTML5 audio state
    voices: [],
    speechToken: 0,
    activeSpeechId: null,
    activeSpeechBtn: null,
    activeUtterance: null,
    speechFlushTimer: null,
    speechWatchdogTimer: null,
    sharedAudio: null,
    audioUnlocked: false,
    audioPlaySeq: 0,
    audioUrlCache: new Map(),
    audioUrlPending: new Map(),
    promoReopenTimer: null,
  };

  let els = {};

  function trimStr(val) {
    return typeof val === 'string' ? val.trim() : '';
  }

  function normalizeKey(val) {
    return trimStr(String(val == null ? '' : val))
      .normalize('NFKC')
      .toLocaleLowerCase('en-US');
  }

  function getWordLevelByRank(rank) {
    if (rank <= 2000) return 'foundation';
    if (rank <= 4500) return 'standard';
    if (rank <= 7000) return 'advanced';
    return 'challenge';
  }

  function extractPrimaryMeaning(item) {
    if (!item || !item.meaning) return '';
    if (item.kind !== 'word') {
      return item.meaning;
    }

    const slashSegments = item.meaning.split(/\s+\/\s+/);
    for (const seg of slashSegments) {
      const trimmedSeg = seg.trim();
      if (!trimmedSeg || /^=\s*[A-Za-z-]+$/.test(trimmedSeg)) continue;

      // Split on dictionary annotation boundaries like 《...》, 〈...〉, 〔...〕, 【...】
      const subParts = trimmedSeg.split(/(?:《[^》]*》|〈[^〉]*〉|〔[^〕]*〕|【[^】]*】|≪[^≫]*≫)/);
      for (const rawSub of subParts) {
        let cleaned = rawSub
          // Keep emphasized primary text inside 『...』 while stripping the brackets
          .replace(/[『』]/g, '')
          // Remove parenthetical & bracketed dictionary notes
          .replace(/（[^）]*）/g, '')
          .replace(/\([^)]*\)/g, '')
          .replace(/\[[^\]]*\]/g, '')
          .replace(/^=\s*[A-Za-z-]+\s*/, '')
          .replace(/\s+/g, ' ')
          .replace(/^[、,，・;；:：\-‐–—\s]+/, '')
          .replace(/[、,，・;；:：\-‐–—\s]+$/, '')
          .trim();

        if (!cleaned) continue;
        // Prefer chunks containing Japanese text
        if (/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(cleaned)) {
          // Format ASCII comma as Japanese comma cleanly
          cleaned = cleaned.replace(/\s*,\s*/g, '、');
          return cleaned;
        }
      }
    }

    return item.meaning;
  }

  // Storage helpers with graceful fallback
  function detectStorage() {
    try {
      const probeKey = '__eijuku_probe__';
      global.localStorage.setItem(probeKey, '1');
      global.localStorage.removeItem(probeKey);
      state.storageAvailable = true;
    } catch {
      state.storageAvailable = false;
    }
    if (els.storageWarning) {
      els.storageWarning.hidden = state.storageAvailable;
    }
  }

  function readStorage(key) {
    if (!state.storageAvailable) return null;
    try {
      const raw = global.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      state.storageAvailable = false;
      if (els.storageWarning) els.storageWarning.hidden = false;
      return null;
    }
  }

  function writeStorage(key, value) {
    if (!state.storageAvailable) return false;
    try {
      global.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      state.storageAvailable = false;
      if (els.storageWarning) els.storageWarning.hidden = false;
      return false;
    }
  }

  function loadStudyStorage() {
    const raw = readStorage(STUDY_STORAGE_KEY);
    if (!raw || typeof raw !== 'object') return;

    if (Array.isArray(raw.known)) {
      state.known = new Set(raw.known.map(normalizeKey).filter(Boolean));
    }
    if (Array.isArray(raw.favorites)) {
      state.favorites = new Set(raw.favorites.map(normalizeKey).filter(Boolean));
    }
    if (typeof raw.lastWord === 'string') {
      state.lastWord = normalizeKey(raw.lastWord) || null;
    }
    if (raw.lastByKind && typeof raw.lastByKind === 'object') {
      for (const k of ['word', 'idiom', 'phrasal']) {
        if (typeof raw.lastByKind[k] === 'string') {
          state.lastByKind[k] = normalizeKey(raw.lastByKind[k]) || null;
        }
      }
    }
    if (typeof raw.autoSpeakDisabled === 'boolean') {
      state.autoSpeakDisabled = raw.autoSpeakDisabled;
    }
  }

  function saveStudyStorage() {
    writeStorage(STUDY_STORAGE_KEY, {
      known: Array.from(state.known),
      favorites: Array.from(state.favorites),
      lastWord: state.lastWord,
      lastByKind: {
        word: state.lastByKind.word,
        idiom: state.lastByKind.idiom,
        phrasal: state.lastByKind.phrasal,
      },
      autoSpeakDisabled: state.autoSpeakDisabled,
    });
  }

  // Promo ad dismiss state (reappears automatically after 6 hours)
  function setPromoAdsVisible(visible) {
    if (!els.promoAdWraps) return;
    els.promoAdWraps.forEach((wrap) => {
      wrap.hidden = !visible;
    });
  }

  function schedulePromoReappear(delayMs) {
    if (state.promoReopenTimer !== null) {
      clearTimeout(state.promoReopenTimer);
      state.promoReopenTimer = null;
    }
    if (delayMs <= 0) {
      setPromoAdsVisible(true);
      return;
    }
    state.promoReopenTimer = setTimeout(() => {
      state.promoReopenTimer = null;
      setPromoAdsVisible(true);
    }, delayMs);
  }

  function initPromoAds() {
    const saved = readStorage(PROMO_STORAGE_KEY);
    const dismissedUntil =
      saved && typeof saved === 'object' && typeof saved.dismissedUntil === 'number'
        ? saved.dismissedUntil
        : 0;
    const remaining = dismissedUntil - Date.now();
    if (remaining > 0) {
      setPromoAdsVisible(false);
      schedulePromoReappear(remaining);
    } else {
      setPromoAdsVisible(true);
    }
  }

  function dismissPromoAds() {
    const dismissedUntil = Date.now() + PROMO_DISMISS_MS;
    writeStorage(PROMO_STORAGE_KEY, { dismissedUntil });
    setPromoAdsVisible(false);
    schedulePromoReappear(PROMO_DISMISS_MS);
  }

  // Speech Synthesis & Mobile Audio Helpers
  function isOnlineHttp() {
    return Boolean(
      global.location &&
      (global.location.protocol === 'http:' || global.location.protocol === 'https:')
    );
  }

  function isSingleEnglishWord(text) {
    return SINGLE_EN_WORD_RE.test(trimStr(text));
  }

  function isSpeechSupported() {
    return Boolean(
      global.speechSynthesis &&
      typeof global.SpeechSynthesisUtterance === 'function'
    );
  }

  function canPlayWordAudio() {
    return isSpeechSupported() || (isOnlineHttp() && Boolean(state.sharedAudio));
  }

  function initSharedAudio() {
    if (typeof global.Audio !== 'function') return;
    try {
      const audio = new global.Audio();
      audio.preload = 'auto';
      audio.playsInline = true;
      audio.setAttribute('playsinline', '');
      state.sharedAudio = audio;
    } catch {
      state.sharedAudio = null;
    }
  }

  function unlockMobileAudio() {
    if (isSpeechSupported()) {
      refreshVoices();
      try {
        if (global.speechSynthesis.paused) {
          global.speechSynthesis.resume();
        }
      } catch {
        // Ignore
      }
    }

    const audio = state.sharedAudio;
    if (!audio || state.audioUnlocked) return;
    state.audioUnlocked = true;
    const unlockSeq = state.audioPlaySeq;
    try {
      audio.muted = true;
      audio.src = SILENT_WAV_DATA_URI;
      const p = audio.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          // Only pause the silent primer if real audio hasn't already started playing
          if (state.audioPlaySeq !== unlockSeq) return;
          try {
            audio.pause();
            audio.currentTime = 0;
          } catch {
            // Ignore
          }
          audio.muted = false;
        }).catch(() => {
          if (state.audioPlaySeq === unlockSeq) {
            audio.muted = false;
            state.audioUnlocked = false;
          }
        });
      } else {
        audio.pause();
        audio.muted = false;
      }
    } catch {
      if (state.audioPlaySeq === unlockSeq) {
        audio.muted = false;
        state.audioUnlocked = false;
      }
    }
  }

  function fetchWordAudioUrl(word) {
    if (!isOnlineHttp() || !isSingleEnglishWord(word)) {
      return Promise.resolve(null);
    }
    const key = normalizeKey(word);
    if (state.audioUrlCache.has(key)) {
      return Promise.resolve(state.audioUrlCache.get(key));
    }
    if (state.audioUrlPending.has(key)) {
      return state.audioUrlPending.get(key);
    }

    const controller = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 1800) : null;

    const req = fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(key)}`,
      controller ? { signal: controller.signal } : undefined
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((entries) => {
        if (!Array.isArray(entries)) return null;
        const urls = [];
        for (const entry of entries) {
          if (!entry || !Array.isArray(entry.phonetics)) continue;
          for (const ph of entry.phonetics) {
            if (ph && typeof ph.audio === 'string' && ph.audio.startsWith('https://')) {
              urls.push(ph.audio);
            }
          }
        }
        if (!urls.length) return null;
        return (
          urls.find((u) => /-us\.mp3(?:$|\?)/i.test(u)) ||
          urls.find((u) => /-uk\.mp3(?:$|\?)/i.test(u)) ||
          urls[0]
        );
      })
      .catch(() => null)
      .then((picked) => {
        if (timeoutId !== null) clearTimeout(timeoutId);
        state.audioUrlCache.set(key, picked);
        state.audioUrlPending.delete(key);
        return picked;
      });

    state.audioUrlPending.set(key, req);
    return req;
  }

  function prefetchWordAudio(item) {
    if (!IS_MOBILE && isSpeechSupported()) return;
    if (!item || item.kind !== 'word' || !isOnlineHttp()) return;
    fetchWordAudioUrl(item.word);
  }

  function refreshVoices() {
    if (!isSpeechSupported()) return;
    try {
      state.voices = global.speechSynthesis.getVoices() || [];
    } catch {
      state.voices = [];
    }
  }

  function pickVoice(targetLocale) {
    refreshVoices();
    if (!state.voices.length) return null;

    const targetNorm = targetLocale.replace('_', '-').toLowerCase();
    const baseLang = targetNorm.split('-')[0];

    const matching = state.voices.filter((v) => {
      const vl = (v.lang || '').replace('_', '-').toLowerCase();
      return vl === baseLang || vl.startsWith(baseLang + '-');
    });
    if (!matching.length) return null;

    // Exclude novelty iOS voices (Albert, Bells, Zarvox, etc.) when natural voices exist
    const nonNovelty = matching.filter((v) => !NOVELTY_VOICE_RE.test(v.name || ''));
    const cleanMatching = nonNovelty.length ? nonNovelty : matching;

    const localVoices = cleanMatching.filter((v) => v.localService);
    const pool = localVoices.length ? localVoices : cleanMatching;

    const exactDefault = pool.find(
      (v) => (v.lang || '').replace('_', '-').toLowerCase() === targetNorm && v.default
    );
    if (exactDefault) return exactDefault;

    const prefRe = baseLang === 'ja' ? PREFERRED_JA_VOICE_RE : PREFERRED_EN_VOICE_RE;
    const preferredExact = pool.find(
      (v) => (v.lang || '').replace('_', '-').toLowerCase() === targetNorm && prefRe.test(v.name || '')
    );
    if (preferredExact) return preferredExact;

    const exact = pool.find(
      (v) => (v.lang || '').replace('_', '-').toLowerCase() === targetNorm
    );
    if (exact) return exact;

    const anyDefault = pool.find((v) => v.default);
    if (anyDefault) return anyDefault;

    const preferredAny = pool.find((v) => prefRe.test(v.name || ''));
    if (preferredAny) return preferredAny;

    return pool[0];
  }

  function isJapaneseVoiceAvailable() {
    refreshVoices();
    // If browser has populated voice list and none match ja, Japanese voice is unavailable
    if (state.voices.length > 0) {
      return Boolean(pickVoice('ja-JP'));
    }
    // If voice list hasn't loaded yet, let SpeechSynthesis try and catch onerror/timeout
    return true;
  }

  function clearSpeechTimers() {
    if (state.speechFlushTimer !== null) {
      clearTimeout(state.speechFlushTimer);
      state.speechFlushTimer = null;
    }
    if (state.speechWatchdogTimer !== null) {
      clearTimeout(state.speechWatchdogTimer);
      state.speechWatchdogTimer = null;
    }
  }

  function clearActiveSpeechVisual() {
    if (state.activeSpeechBtn) {
      state.activeSpeechBtn.classList.remove('is-speaking');
      state.activeSpeechBtn = null;
    }
    state.activeSpeechId = null;
  }

  function stopAudioElement() {
    state.audioPlaySeq += 1;
    const audio = state.sharedAudio;
    if (!audio) return;
    audio.onplaying = null;
    audio.onended = null;
    audio.onerror = null;
    try {
      if (!audio.paused) {
        audio.pause();
      }
      audio.currentTime = 0;
    } catch {
      // Ignore
    }
  }

  function safeCancelSynth(forceCancel) {
    if (!isSpeechSupported()) return false;
    const synth = global.speechSynthesis;
    const wasBusy = Boolean(synth.speaking || synth.pending);
    if (wasBusy || forceCancel) {
      try {
        synth.cancel();
      } catch {
        // Ignore
      }
    }
    return wasBusy;
  }

  function stopSharedSpeech(forceCancel) {
    state.speechToken += 1;
    clearSpeechTimers();
    clearActiveSpeechVisual();
    state.activeUtterance = null;
    stopAudioElement();
    return safeCancelSynth(Boolean(forceCancel));
  }

  function isAutoSpeakEnabled() {
    return canPlayWordAudio() && !state.autoSpeakDisabled;
  }

  function renderAutoSpeakToggles() {
    const supported = canPlayWordAudio();
    const muted = state.autoSpeakDisabled;
    els.autoSpeakBtns.forEach((btn) => {
      const iconEl = btn.querySelector('.auto-speak-icon');
      const labelEl = btn.querySelector('.auto-speak-label');
      btn.disabled = !supported;
      if (!supported) {
        btn.classList.add('is-muted');
        btn.setAttribute('aria-pressed', 'true');
        if (iconEl) iconEl.textContent = '🔇';
        if (labelEl) labelEl.textContent = '読み上げ不可';
        btn.title = 'このブラウザーでは音声読み上げを利用できません';
        return;
      }
      btn.classList.toggle('is-muted', muted);
      btn.setAttribute('aria-pressed', String(muted));
      if (iconEl) iconEl.textContent = muted ? '🔇' : '🔊';
      if (labelEl) labelEl.textContent = muted ? '読み上げ無効' : '自動読み上げ ON';
      btn.title = muted
        ? 'クリックして自動読み上げを有効にする'
        : 'クリックして自動読み上げを無効にする';
    });
  }

  function toggleAutoSpeak() {
    if (!canPlayWordAudio()) return;
    unlockMobileAudio();
    state.autoSpeakDisabled = !state.autoSpeakDisabled;
    if (state.autoSpeakDisabled) {
      stopSharedSpeech(true);
    }
    saveStudyStorage();
    renderAutoSpeakToggles();
  }

  function playDictionaryAudio(url, rate, token, onFail) {
    const audio = state.sharedAudio;
    if (!audio || !url || token !== state.speechToken) {
      if (typeof onFail === 'function') onFail();
      return;
    }

    stopAudioElement();
    audio.muted = false;
    audio.volume = 1;
    audio.src = url;
    try {
      audio.playbackRate = Math.min(Math.max(Number(rate) || 1.0, 0.5), 2.0);
    } catch {
      // Ignore unsupported rate
    }

    const cleanup = () => {
      if (token !== state.speechToken) return;
      audio.onended = null;
      audio.onerror = null;
      clearActiveSpeechVisual();
    };

    audio.onended = cleanup;
    audio.onerror = () => {
      if (token !== state.speechToken) return;
      audio.onended = null;
      audio.onerror = null;
      if (typeof onFail === 'function') {
        onFail();
      } else {
        clearActiveSpeechVisual();
      }
    };

    try {
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          if (token !== state.speechToken) return;
          audio.onended = null;
          audio.onerror = null;
          if (typeof onFail === 'function') {
            onFail();
          } else {
            clearActiveSpeechVisual();
          }
        });
      }
    } catch {
      if (typeof onFail === 'function') {
        onFail();
      } else {
        clearActiveSpeechVisual();
      }
    }
  }

  function speakViaSynthesis(text, lang, rate, token, options) {
    const {
      skipVoice = false,
      allowVoiceRetry = true,
      allowAudioFallback = true,
      needsFlush = false,
    } = options || {};

    if (!isSpeechSupported() || token !== state.speechToken) {
      if (allowAudioFallback && lang === 'en-US' && isSingleEnglishWord(text)) {
        fetchWordAudioUrl(text).then((url) => {
          if (token !== state.speechToken) return;
          if (url) {
            playDictionaryAudio(url, rate, token, () => clearActiveSpeechVisual());
          } else {
            clearActiveSpeechVisual();
          }
        });
      } else {
        clearActiveSpeechVisual();
      }
      return;
    }

    const dispatch = () => {
      if (token !== state.speechToken) return;
      let utterance;
      try {
        utterance = new global.SpeechSynthesisUtterance(text);
      } catch {
        clearActiveSpeechVisual();
        return;
      }

      utterance.lang = lang;
      utterance.rate = rate;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;

      // On Android, forcing a non-default voice frequently causes silent TTS failure
      let assignedVoice = null;
      if (!skipVoice) {
        assignedVoice = pickVoice(lang);
        if (assignedVoice && (!IS_ANDROID || assignedVoice.default)) {
          utterance.voice = assignedVoice;
        }
      }

      // Hold a strong reference to prevent Android Chrome GC bug
      state.activeUtterance = utterance;
      let started = false;
      let settled = false;

      const tryFallback = () => {
        if (token !== state.speechToken) return;
        if (allowVoiceRetry && utterance.voice) {
          safeCancelSynth(true);
          speakViaSynthesis(text, lang, rate, token, {
            skipVoice: true,
            allowVoiceRetry: false,
            allowAudioFallback,
            needsFlush: true,
          });
          return;
        }
        if (allowAudioFallback && lang === 'en-US' && isSingleEnglishWord(text)) {
          fetchWordAudioUrl(text).then((url) => {
            if (token !== state.speechToken) return;
            if (url) {
              playDictionaryAudio(url, rate, token, () => clearActiveSpeechVisual());
            } else {
              clearActiveSpeechVisual();
            }
          });
          return;
        }
        clearActiveSpeechVisual();
      };

      // Watchdog: if mobile browser silently drops speechSynthesis without onstart, retry/fallback
      clearSpeechTimers();
      if (IS_MOBILE) {
        state.speechWatchdogTimer = setTimeout(() => {
          state.speechWatchdogTimer = null;
          if (settled || started || token !== state.speechToken) return;
          settled = true;
          state.activeUtterance = null;
          tryFallback();
        }, 1400);
      }

      utterance.onstart = () => {
        if (token !== state.speechToken) return;
        started = true;
        clearSpeechTimers();
      };

      utterance.onend = () => {
        if (settled || token !== state.speechToken) return;
        settled = true;
        clearSpeechTimers();
        state.activeUtterance = null;
        clearActiveSpeechVisual();
      };

      utterance.onerror = (event) => {
        if (settled || token !== state.speechToken) return;
        settled = true;
        clearSpeechTimers();
        state.activeUtterance = null;
        const errType = event && event.error ? String(event.error) : '';
        if (errType === 'canceled' || errType === 'interrupted') {
          clearActiveSpeechVisual();
          return;
        }
        tryFallback();
      };

      try {
        global.speechSynthesis.speak(utterance);
        if (global.speechSynthesis.paused) {
          global.speechSynthesis.resume();
        }
      } catch {
        settled = true;
        clearSpeechTimers();
        state.activeUtterance = null;
        tryFallback();
      }
    };

    if (needsFlush) {
      clearSpeechTimers();
      state.speechFlushTimer = setTimeout(() => {
        state.speechFlushTimer = null;
        dispatch();
      }, 60);
    } else {
      dispatch();
    }
  }

  function speakSingle(text, options) {
    if (!text) return;
    const {
      lang = 'en-US',
      rate = state.studyRate,
      sourceId = '',
      button = null,
      forcePlay = false,
    } = options || {};

    // Re-pressing same audio button stops playback (unless forced by auto-speech transition)
    if (!forcePlay && sourceId && state.activeSpeechId === sourceId) {
      stopSharedSpeech(true);
      return;
    }

    const wasBusy = stopSharedSpeech(false);
    const token = state.speechToken;
    state.activeSpeechId = sourceId || null;
    state.activeSpeechBtn = button || null;
    if (button) button.classList.add('is-speaking');

    const canUseDictMp3 =
      lang === 'en-US' &&
      isSingleEnglishWord(text) &&
      isOnlineHttp() &&
      Boolean(state.sharedAudio);

    // On mobile browsers (or browsers without speechSynthesis), prefer real human MP3 for single words
    // so playback works reliably even in iPhone Silent Mode and in-app browsers!
    if (canUseDictMp3 && (IS_MOBILE || !isSpeechSupported())) {
      const key = normalizeKey(text);
      if (state.audioUrlCache.has(key)) {
        const cachedUrl = state.audioUrlCache.get(key);
        if (cachedUrl) {
          playDictionaryAudio(cachedUrl, rate, token, () => {
            speakViaSynthesis(text, lang, rate, token, {
              allowAudioFallback: false,
              needsFlush: false,
            });
          });
          return;
        }
        // Cached miss -> directly use mobile-hardened speechSynthesis
        speakViaSynthesis(text, lang, rate, token, {
          allowAudioFallback: false,
          needsFlush: wasBusy,
        });
        return;
      }

      // Synchronously unlock <audio> inside the user gesture before async fetch
      unlockMobileAudio();
      fetchWordAudioUrl(text).then((url) => {
        if (token !== state.speechToken) return;
        if (url) {
          playDictionaryAudio(url, rate, token, () => {
            speakViaSynthesis(text, lang, rate, token, {
              allowAudioFallback: false,
              needsFlush: false,
            });
          });
        } else {
          speakViaSynthesis(text, lang, rate, token, {
            allowAudioFallback: false,
            needsFlush: false,
          });
        }
      });
      return;
    }

    if (!isSpeechSupported()) {
      clearActiveSpeechVisual();
      return;
    }

    speakViaSynthesis(text, lang, rate, token, {
      allowAudioFallback: canUseDictMp3,
      needsFlush: wasBusy,
    });
  }

  function speakAutoWord(word, sourceId, button) {
    if (!isAutoSpeakEnabled() || !word) return;
    speakSingle(word, {
      lang: 'en-US',
      rate: state.studyRate,
      sourceId: sourceId || 'auto-word',
      button: button || null,
      forcePlay: true,
    });
  }

  // Data Loading (HTTP JSON + file:// script fallback)
  function loadScriptTag(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-dynamic-src="${src}"]`);
      if (existing) existing.remove();

      const script = document.createElement('script');
      script.src = src;
      script.dataset.dynamicSrc = src;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`${src} の読み込みに失敗しました。`));
      document.head.appendChild(script);
    });
  }

  async function loadWordsRaw() {
    const isFile = global.location && global.location.protocol === 'file:';
    if (isFile) {
      if (!Array.isArray(global.EIJUKU_WORDS)) {
        await loadScriptTag('data/words.js');
      }
      if (!Array.isArray(global.EIJUKU_WORDS)) {
        throw new Error('単語データ（words.js）の形式が正しくありません。');
      }
      return global.EIJUKU_WORDS;
    }

    const res = await fetch('data/words.json');
    if (!res.ok) {
      throw new Error(`words.json の取得に失敗しました (HTTP ${res.status})`);
    }
    const json = await res.json();
    if (!Array.isArray(json)) {
      throw new Error('単語データ（words.json）の形式が正しくありません。');
    }
    return json;
  }

  async function loadExpressionsRaw() {
    if (!Array.isArray(global.EIJUKU_EXPRESSIONS)) {
      await loadScriptTag('data/expressions.js');
    }
    if (!Array.isArray(global.EIJUKU_EXPRESSIONS)) {
      throw new Error('熟語・群動詞データ（expressions.js）を読み込めませんでした。');
    }
    return global.EIJUKU_EXPRESSIONS;
  }

  function sanitizeSourceRows(rows, isWordSource) {
    const out = [];
    const seenInSource = new Set();
    let wordRank = 0;

    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const word = trimStr(row.word);
      const meaning = trimStr(row.meaning);
      const example = trimStr(row.example);
      if (!word || !meaning || !example) continue;

      const key = normalizeKey(word);
      if (!key || seenInSource.has(key)) continue;
      seenInSource.add(key);

      let kind;
      let level;
      if (isWordSource) {
        wordRank += 1;
        kind = 'word';
        level = getWordLevelByRank(wordRank);
      } else {
        const rawKind = trimStr(row.kind);
        kind = rawKind === 'phrasal' ? 'phrasal' : 'idiom';
        const rawLevel = trimStr(row.level);
        level = VALID_LEVELS.has(rawLevel) ? rawLevel : 'foundation';
      }

      out.push({
        key,
        word,
        meaning,
        example,
        translation: trimStr(row.translation),
        ipa: trimStr(row.ipa),
        pos: trimStr(row.pos),
        source: trimStr(row.source),
        author: trimStr(row.author),
        translationSource: trimStr(row.translationSource),
        translationAuthor: trimStr(row.translationAuthor),
        cefr: trimStr(row.cefr),
        kind,
        level,
        rank: 0,
        searchText: `${word} ${meaning}`.normalize('NFKC').toLocaleLowerCase('en-US'),
      });
    }
    return out;
  }

  function setLoadState(status, errorMessage) {
    state.status = status;
    els.loadingState.hidden = status !== 'loading';
    els.errorState.hidden = status !== 'error';
    if (status === 'error' && errorMessage) {
      els.errorMessage.textContent = errorMessage;
    }

    const showViews = status === 'ready';
    for (const [name, sec] of Object.entries(els.views)) {
      sec.hidden = !showViews || state.activeView !== name;
    }
  }

  async function loadAllData() {
    setLoadState('loading');
    try {
      const [rawWords, rawExprs] = await Promise.all([
        loadWordsRaw(),
        loadExpressionsRaw(),
      ]);

      const words = sanitizeSourceRows(rawWords, true);
      const exprs = sanitizeSourceRows(rawExprs, false);

      const combined = [];
      const byKind = { word: [], idiom: [], phrasal: [] };
      const byKey = new Map();

      for (const item of words.concat(exprs)) {
        if (byKey.has(item.key)) continue;
        byKind[item.kind].push(item);
        item.rank = byKind[item.kind].length;
        item.kindIndex = item.rank - 1;
        byKey.set(item.key, item);
        combined.push(item);
      }

      if (combined.length === 0) {
        throw new Error('有効な語彙データが見つかりませんでした。');
      }

      state.allItems = combined;
      state.byKind = byKind;
      state.byKey = byKey;

      // Restore initial study position
      restoreInitialStudyPosition();
      setLoadState('ready');
      updateHeaderCounts();
      renderStudyView();
      applyListFilter(true);

      if (global.EijukuListening) global.EijukuListening.onDataReady();
      if (global.EijukuQuiz) global.EijukuQuiz.onDataReady();
    } catch (err) {
      setLoadState('error', err && err.message ? err.message : '語彙データの読み込みに失敗しました。');
    }
  }

  function restoreInitialStudyPosition() {
    if (state.lastWord && state.byKey.has(state.lastWord)) {
      const item = state.byKey.get(state.lastWord);
      state.studyKind = item.kind;
      state.studyIndex = item.kindIndex;
      return;
    }
    if (state.byKind.word.length > 0) {
      state.studyKind = 'word';
      state.studyIndex = 0;
    } else if (state.byKind.idiom.length > 0) {
      state.studyKind = 'idiom';
      state.studyIndex = 0;
    } else {
      state.studyKind = 'phrasal';
      state.studyIndex = 0;
    }
  }

  function updateHeaderCounts() {
    let masteredCount = 0;
    for (const key of state.known) {
      if (state.byKey.has(key)) {
        masteredCount += 1;
      }
    }
    els.headerMasteredCount.textContent = masteredCount.toLocaleString('ja-JP');
    els.headerTotalCount.textContent = `/ ${state.allItems.length.toLocaleString('ja-JP')}`;
  }

  // Highlight headword inside example sentence safely via DOM nodes
  function renderHighlightedExample(container, example, headword) {
    container.textContent = '';
    if (!example) return;
    if (!headword) {
      container.textContent = example;
      return;
    }

    const escaped = headword
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\s+/g, '\\s+');

    let regex;
    try {
      regex = new RegExp(`(?<![A-Za-z0-9'])(${escaped})(?![A-Za-z0-9'])`, 'gi');
    } catch {
      regex = new RegExp(`(${escaped})`, 'gi');
    }

    let lastIndex = 0;
    let matchedAny = false;
    let m;
    while ((m = regex.exec(example)) !== null) {
      matchedAny = true;
      if (m.index > lastIndex) {
        container.appendChild(document.createTextNode(example.slice(lastIndex, m.index)));
      }
      const mark = document.createElement('mark');
      mark.className = 'example-highlight';
      mark.textContent = m[0];
      container.appendChild(mark);
      lastIndex = m.index + m[0].length;
      if (m[0].length === 0) {
        regex.lastIndex += 1;
      }
    }

    if (!matchedAny) {
      container.textContent = example;
      return;
    }

    if (lastIndex < example.length) {
      container.appendChild(document.createTextNode(example.slice(lastIndex)));
    }
  }

  function renderSourceMeta(el, label, url, author) {
    el.textContent = '';
    if (!url && !author) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.appendChild(document.createTextNode(`${label}：`));
    if (url) {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = url.includes('tatoeba.org') ? 'Tatoeba' : '出典リンク';
      el.appendChild(a);
    }
    if (author) {
      el.appendChild(document.createTextNode(url ? `（投稿者: ${author}）` : `投稿者: ${author}`));
    }
  }

  function persistCurrentStudyItem(item) {
    if (!item) return;
    state.lastWord = item.key;
    state.lastByKind[item.kind] = item.key;
    saveStudyStorage();
  }

  function renderStudyView(options) {
    const { autoSpeak = false } = options || {};
    const kindList = state.byKind[state.studyKind] || [];
    if (!kindList.length) return;

    state.studyIndex = Math.min(Math.max(0, state.studyIndex), kindList.length - 1);
    const item = kindList[state.studyIndex];
    persistCurrentStudyItem(item);

    // Kind tabs
    els.studyKindBtns.forEach((btn) => {
      const active = btn.dataset.studyKind === state.studyKind;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    // Level select reflects current card's actual level
    els.studyLevelSelect.value = item.level;

    // Badges
    els.cardRank.textContent = `#${item.rank.toLocaleString('ja-JP')} / ${kindList.length.toLocaleString('ja-JP')}`;
    els.cardLevel.textContent = LEVEL_LABELS[item.level];
    els.cardLevel.dataset.level = item.level;

    if (item.kind === 'word') {
      if (item.pos) {
        els.cardKindMeta.textContent = item.pos;
        els.cardKindMeta.hidden = false;
      } else {
        els.cardKindMeta.hidden = true;
      }
    } else {
      els.cardKindMeta.textContent = KIND_LABELS[item.kind];
      els.cardKindMeta.hidden = false;
    }

    const known = state.known.has(item.key);
    els.cardKnownBadge.hidden = !known;

    // Favorite toggle
    const fav = state.favorites.has(item.key);
    els.cardFavBtn.classList.toggle('is-active', fav);
    els.cardFavBtn.setAttribute('aria-pressed', String(fav));
    els.cardFavBtn.querySelector('.star-glyph').textContent = fav ? '★' : '☆';

    // Headword & IPA
    els.cardWord.textContent = item.word;
    if (item.kind === 'word' && item.ipa) {
      els.cardIpa.textContent = item.ipa;
      els.cardIpa.hidden = false;
    } else {
      els.cardIpa.textContent = '';
      els.cardIpa.hidden = true;
    }

    // Meaning
    els.cardMeaning.textContent = item.meaning;

    // Example & highlight
    renderHighlightedExample(els.cardExample, item.example, item.word);
    renderSourceMeta(els.cardExampleSource, '例文出典', item.source, item.author);

    // Translation & toggle
    const hasTranslation = Boolean(item.translation);
    els.cardToggleTranslationBtn.disabled = !hasTranslation;
    els.cardToggleTranslationBtn.textContent = state.hideTranslation ? '和訳を表示' : '和訳を隠す';

    if (hasTranslation && !state.hideTranslation) {
      els.cardTranslationWrap.hidden = false;
      els.cardTranslation.textContent = item.translation;
      renderSourceMeta(
        els.cardTranslationSource,
        '和訳出典',
        item.translationSource,
        item.translationAuthor
      );
    } else {
      els.cardTranslationWrap.hidden = true;
      els.cardTranslation.textContent = '';
      els.cardTranslationSource.hidden = true;
    }

    // Audio buttons disabled only when neither speech nor word MP3 is usable
    const speechOk = isSpeechSupported();
    els.cardSpeakWordBtn.disabled = !(speechOk || (item.kind === 'word' && canPlayWordAudio()));
    els.cardSpeakExampleBtn.disabled = !speechOk;

    // Prefetch current & next word MP3 on mobile for instant tap/auto playback
    prefetchWordAudio(item);
    if (state.studyIndex + 1 < kindList.length) {
      prefetchWordAudio(kindList[state.studyIndex + 1]);
    }

    // Prev / Next buttons labeled by kind
    const kindLabel = KIND_LABELS[item.kind];
    els.cardPrevBtn.textContent = `前の${kindLabel}`;
    els.cardNextBtn.textContent = `次の${kindLabel}`;
    els.cardPrevBtn.disabled = state.studyIndex <= 0;
    els.cardNextBtn.disabled = state.studyIndex >= kindList.length - 1;

    if (autoSpeak) {
      speakAutoWord(item.word, 'card-word', els.cardSpeakWordBtn);
    }
  }

  function switchStudyKind(newKind) {
    if (!state.byKind[newKind] || !state.byKind[newKind].length) return;
    state.studyKind = newKind;

    const savedKey = state.lastByKind[newKind];
    if (savedKey && state.byKey.has(savedKey) && state.byKey.get(savedKey).kind === newKind) {
      state.studyIndex = state.byKey.get(savedKey).kindIndex;
    } else {
      state.studyIndex = 0;
    }
    if (state.autoSpeakDisabled) stopSharedSpeech();
    renderStudyView({ autoSpeak: true });
  }

  function jumpToStudyLevel(level) {
    const kindList = state.byKind[state.studyKind] || [];
    const firstIdx = kindList.findIndex((item) => item.level === level);
    if (firstIdx >= 0) {
      state.studyIndex = firstIdx;
      if (state.autoSpeakDisabled) stopSharedSpeech();
      renderStudyView({ autoSpeak: true });
    }
  }

  function moveStudyCard(delta) {
    const kindList = state.byKind[state.studyKind] || [];
    const target = state.studyIndex + delta;
    if (target < 0 || target >= kindList.length) return;
    state.studyIndex = target;
    if (state.autoSpeakDisabled) stopSharedSpeech();
    renderStudyView({ autoSpeak: true });
  }

  function markCurrentKnown() {
    const kindList = state.byKind[state.studyKind] || [];
    const item = kindList[state.studyIndex];
    if (!item) return;

    state.known.add(item.key);
    saveStudyStorage();
    updateHeaderCounts();

    const moved = state.studyIndex + 1 < kindList.length;
    if (moved) {
      state.studyIndex += 1;
    }
    if (!moved || state.autoSpeakDisabled) stopSharedSpeech();
    renderStudyView({ autoSpeak: moved });
  }

  function toggleFavoriteByKey(key) {
    if (state.favorites.has(key)) {
      state.favorites.delete(key);
    } else {
      state.favorites.add(key);
    }
    saveStudyStorage();
    // Refresh study card if currently showing that item
    const kindList = state.byKind[state.studyKind] || [];
    const cur = kindList[state.studyIndex];
    if (cur && cur.key === key) {
      const fav = state.favorites.has(key);
      els.cardFavBtn.classList.toggle('is-active', fav);
      els.cardFavBtn.setAttribute('aria-pressed', String(fav));
      els.cardFavBtn.querySelector('.star-glyph').textContent = fav ? '★' : '☆';
    }
    return state.favorites.has(key);
  }

  function openStudyCard(key) {
    const item = state.byKey.get(key);
    if (!item) return;
    stopSharedSpeech();
    state.studyKind = item.kind;
    state.studyIndex = item.kindIndex;
    switchView('study');
    renderStudyView({ autoSpeak: true });
    global.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Word List View
  function filterItems(kind, level) {
    let base;
    if (kind === 'all') {
      base = state.allItems;
    } else {
      base = state.byKind[kind] || [];
    }
    if (level === 'all') {
      return base;
    }
    return base.filter((item) => item.level === level);
  }

  function applyListFilter(resetPage) {
    if (resetPage) state.listPage = 1;
    const base = filterItems(state.listKind, state.listLevel);
    const normalizedQuery = state.listQuery
      .normalize('NFKC')
      .toLocaleLowerCase('en-US')
      .trim();

    if (!normalizedQuery) {
      state.listFiltered = base;
    } else {
      const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
      state.listFiltered = base.filter((item) =>
        tokens.every((tok) => item.searchText.includes(tok))
      );
    }
    renderWordList();
  }

  function createRowSpeakButton(item, sourceId) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'row-icon-btn';
    btn.title = `${item.word} を発音`;
    btn.setAttribute('aria-label', `${item.word} を発音`);
    btn.textContent = '🔊';
    btn.disabled = !(isSpeechSupported() || (item.kind === 'word' && canPlayWordAudio()));
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      speakSingle(item.word, {
        lang: 'en-US',
        rate: state.studyRate,
        sourceId,
        button: btn,
      });
    });
    return btn;
  }

  function createVocabListRow(item, options) {
    const { sourcePrefix = 'list-', onFavoriteToggled = null } = options || {};
    const li = document.createElement('li');
    li.className = 'vocab-row';

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'vocab-row-main';
    mainBtn.addEventListener('click', () => openStudyCard(item.key));

    const top = document.createElement('div');
    top.className = 'vocab-row-top';

    const rankSpan = document.createElement('span');
    rankSpan.className = 'vocab-row-rank';
    rankSpan.textContent = `#${item.rank}`;

    const wordSpan = document.createElement('span');
    wordSpan.className = 'vocab-row-word';
    wordSpan.textContent = item.word;

    const tags = document.createElement('span');
    tags.className = 'vocab-row-tags';

    const kindBadge = document.createElement('span');
    kindBadge.className = 'badge badge-kind';
    kindBadge.textContent = KIND_LABELS[item.kind];

    const levelBadge = document.createElement('span');
    levelBadge.className = 'badge badge-level';
    levelBadge.dataset.level = item.level;
    levelBadge.textContent = LEVEL_LABELS[item.level];

    tags.appendChild(kindBadge);
    tags.appendChild(levelBadge);

    top.appendChild(rankSpan);
    top.appendChild(wordSpan);
    top.appendChild(tags);

    const meaningDiv = document.createElement('div');
    meaningDiv.className = 'vocab-row-meaning';
    meaningDiv.textContent = item.meaning;

    mainBtn.appendChild(top);
    mainBtn.appendChild(meaningDiv);

    const actions = document.createElement('div');
    actions.className = 'vocab-row-actions';

    const speakBtn = createRowSpeakButton(item, sourcePrefix + item.key);

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = 'row-icon-btn';
    const isFav = state.favorites.has(item.key);
    favBtn.classList.toggle('is-active', isFav);
    favBtn.setAttribute('aria-pressed', String(isFav));
    favBtn.setAttribute('aria-label', `${item.word} のお気に入り切り替え`);
    favBtn.title = 'お気に入り';
    favBtn.textContent = isFav ? '★' : '☆';
    favBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const nowFav = toggleFavoriteByKey(item.key);
      favBtn.classList.toggle('is-active', nowFav);
      favBtn.setAttribute('aria-pressed', String(nowFav));
      favBtn.textContent = nowFav ? '★' : '☆';
      if (typeof onFavoriteToggled === 'function') {
        onFavoriteToggled(item, nowFav);
      }
    });

    actions.appendChild(speakBtn);
    actions.appendChild(favBtn);

    li.appendChild(mainBtn);
    li.appendChild(actions);
    return li;
  }

  function renderWordList() {
    const total = state.listFiltered.length;
    const totalPages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
    if (state.listPage > totalPages) state.listPage = totalPages;

    els.listResultCount.textContent = `${total.toLocaleString('ja-JP')} 件`;
    els.vocabList.textContent = '';

    if (total === 0) {
      els.listEmptyState.hidden = false;
      els.listPagination.hidden = true;
      return;
    }

    els.listEmptyState.hidden = true;
    const start = (state.listPage - 1) * LIST_PAGE_SIZE;
    const pageItems = state.listFiltered.slice(start, start + LIST_PAGE_SIZE);

    const frag = document.createDocumentFragment();
    for (const item of pageItems) {
      frag.appendChild(createVocabListRow(item, { sourcePrefix: 'list-' }));
    }
    els.vocabList.appendChild(frag);

    els.listPagination.hidden = totalPages <= 1;
    els.listPageIndicator.textContent = `${state.listPage} / ${totalPages}`;
    els.listPrevPage.disabled = state.listPage <= 1;
    els.listNextPage.disabled = state.listPage >= totalPages;
  }

  // View Switching
  function switchView(viewName) {
    if (!VIEW_TITLES[viewName]) return;
    const prev = state.activeView;
    if (prev !== viewName) {
      stopSharedSpeech();
      if (prev === 'listening' && global.EijukuListening) {
        global.EijukuListening.onLeaveView();
      }
    }

    state.activeView = viewName;
    els.pageHeading.textContent = VIEW_TITLES[viewName];

    els.navItems.forEach((btn) => {
      const active = btn.dataset.view === viewName;
      btn.classList.toggle('is-active', active);
      if (active) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });

    if (state.status === 'ready') {
      for (const [name, sec] of Object.entries(els.views)) {
        sec.hidden = name !== viewName;
      }

      if (viewName === 'study') {
        renderStudyView();
      } else if (viewName === 'listening' && global.EijukuListening) {
        global.EijukuListening.onEnterView();
      } else if (viewName === 'quiz' && global.EijukuQuiz) {
        global.EijukuQuiz.onEnterQuizView();
      } else if (viewName === 'list') {
        renderWordList();
      } else if (viewName === 'review' && global.EijukuQuiz) {
        global.EijukuQuiz.onEnterReviewView();
      }
    }
  }

  function bindEvents() {
    els.navItems.forEach((btn) => {
      btn.addEventListener('click', () => {
        switchView(btn.dataset.view);
      });
    });

    els.autoSpeakBtns.forEach((btn) => {
      btn.addEventListener('click', toggleAutoSpeak);
    });

    els.promoCloseBtns.forEach((btn) => {
      btn.addEventListener('click', dismissPromoAds);
    });

    els.reloadDataBtn.addEventListener('click', () => {
      loadAllData();
    });

    // Study controls
    els.studyKindBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        switchStudyKind(btn.dataset.studyKind);
      });
    });

    els.studyLevelSelect.addEventListener('change', () => {
      jumpToStudyLevel(els.studyLevelSelect.value);
    });

    els.studyRateSelect.addEventListener('change', () => {
      const val = parseFloat(els.studyRateSelect.value);
      state.studyRate = Number.isFinite(val) ? val : 1.0;
    });

    els.cardFavBtn.addEventListener('click', () => {
      const kindList = state.byKind[state.studyKind] || [];
      const item = kindList[state.studyIndex];
      if (!item) return;
      toggleFavoriteByKey(item.key);
    });

    els.cardSpeakWordBtn.addEventListener('click', () => {
      const kindList = state.byKind[state.studyKind] || [];
      const item = kindList[state.studyIndex];
      if (!item) return;
      speakSingle(item.word, {
        lang: 'en-US',
        rate: state.studyRate,
        sourceId: 'card-word',
        button: els.cardSpeakWordBtn,
      });
    });

    els.cardSpeakExampleBtn.addEventListener('click', () => {
      const kindList = state.byKind[state.studyKind] || [];
      const item = kindList[state.studyIndex];
      if (!item) return;
      speakSingle(item.example, {
        lang: 'en-US',
        rate: state.studyRate,
        sourceId: 'card-example',
        button: els.cardSpeakExampleBtn,
      });
    });

    els.cardToggleTranslationBtn.addEventListener('click', () => {
      state.hideTranslation = !state.hideTranslation;
      renderStudyView();
    });

    els.cardPrevBtn.addEventListener('click', () => moveStudyCard(-1));
    els.cardNextBtn.addEventListener('click', () => moveStudyCard(1));
    els.cardKnownBtn.addEventListener('click', markCurrentKnown);

    // Keyboard navigation on study view
    document.addEventListener('keydown', (e) => {
      if (state.status !== 'ready' || state.activeView !== 'study') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;

      const active = document.activeElement;
      if (active) {
        const tag = active.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          tag === 'A' ||
          active.isContentEditable
        ) {
          return;
        }
      }

      e.preventDefault();
      moveStudyCard(e.key === 'ArrowLeft' ? -1 : 1);
    });

    // Word list controls
    els.listSearchInput.addEventListener('input', () => {
      if (state.listDebounceTimer !== null) {
        clearTimeout(state.listDebounceTimer);
      }
      state.listDebounceTimer = setTimeout(() => {
        state.listDebounceTimer = null;
        state.listQuery = els.listSearchInput.value;
        applyListFilter(true);
      }, 100);
    });

    els.listKindSelect.addEventListener('change', () => {
      state.listKind = els.listKindSelect.value;
      applyListFilter(true);
    });

    els.listLevelSelect.addEventListener('change', () => {
      state.listLevel = els.listLevelSelect.value;
      applyListFilter(true);
    });

    els.listPrevPage.addEventListener('click', () => {
      if (state.listPage > 1) {
        stopSharedSpeech();
        state.listPage -= 1;
        renderWordList();
        global.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });

    els.listNextPage.addEventListener('click', () => {
      const totalPages = Math.max(1, Math.ceil(state.listFiltered.length / LIST_PAGE_SIZE));
      if (state.listPage < totalPages) {
        stopSharedSpeech();
        state.listPage += 1;
        renderWordList();
        global.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });

    if (isSpeechSupported()) {
      refreshVoices();
      if (typeof global.speechSynthesis.addEventListener === 'function') {
        global.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
      } else {
        global.speechSynthesis.onvoiceschanged = refreshVoices;
      }
    }

    // Unlock mobile <audio> & speechSynthesis on first user tap
    document.addEventListener('pointerdown', unlockMobileAudio, { capture: true, passive: true });
    document.addEventListener('touchstart', unlockMobileAudio, { capture: true, passive: true });
    document.addEventListener('click', unlockMobileAudio, { capture: true, passive: true });

    global.addEventListener('pagehide', () => stopSharedSpeech(true));
    global.addEventListener('beforeunload', () => stopSharedSpeech(true));
  }

  function createAppApi() {
    return {
      KIND_LABELS,
      LEVEL_LABELS,
      IS_MOBILE,
      IS_ANDROID,
      IS_IOS,
      normalizeKey,
      extractPrimaryMeaning,
      readStorage,
      writeStorage,
      isSpeechSupported,
      canPlayWordAudio,
      isAutoSpeakEnabled,
      pickVoice,
      isJapaneseVoiceAvailable,
      unlockMobileAudio,
      prefetchWordAudio,
      safeCancelSynth,
      stopSharedSpeech,
      speakSingle,
      speakAutoWord,
      filterItems,
      getAllItems: () => state.allItems,
      getItemByKey: (key) => state.byKey.get(key) || null,
      isFavorite: (key) => state.favorites.has(key),
      isKnown: (key) => state.known.has(key),
      openStudyCard,
      switchView,
      createRowSpeakButton,
      createVocabListRow,
    };
  }

  function bootstrap() {
    els = {
      pageHeading: document.getElementById('page-heading'),
      headerMasteredCount: document.getElementById('header-mastered-count'),
      headerTotalCount: document.getElementById('header-total-count'),
      storageWarning: document.getElementById('storage-warning'),
      loadingState: document.getElementById('data-loading-state'),
      errorState: document.getElementById('data-error-state'),
      errorMessage: document.getElementById('data-error-message'),
      reloadDataBtn: document.getElementById('reload-data-btn'),
      navItems: Array.from(document.querySelectorAll('.nav-item[data-view]')),
      autoSpeakBtns: Array.from(document.querySelectorAll('.auto-speak-toggle')),
      promoAdWraps: Array.from(document.querySelectorAll('.promo-ad-wrap')),
      promoCloseBtns: Array.from(document.querySelectorAll('.promo-ad-close')),

      views: {
        study: document.getElementById('view-study'),
        listening: document.getElementById('view-listening'),
        quiz: document.getElementById('view-quiz'),
        list: document.getElementById('view-list'),
        review: document.getElementById('view-review'),
      },

      studyKindBtns: Array.from(document.querySelectorAll('[data-study-kind]')),
      studyLevelSelect: document.getElementById('study-level-select'),
      studyRateSelect: document.getElementById('study-rate-select'),
      cardRank: document.getElementById('card-rank'),
      cardLevel: document.getElementById('card-level'),
      cardKindMeta: document.getElementById('card-kind-meta'),
      cardKnownBadge: document.getElementById('card-known-badge'),
      cardFavBtn: document.getElementById('card-favorite-btn'),
      cardWord: document.getElementById('card-word'),
      cardIpa: document.getElementById('card-ipa'),
      cardMeaning: document.getElementById('card-meaning'),
      cardExample: document.getElementById('card-example'),
      cardExampleSource: document.getElementById('card-example-source'),
      cardTranslationWrap: document.getElementById('card-translation-wrap'),
      cardTranslation: document.getElementById('card-translation'),
      cardTranslationSource: document.getElementById('card-translation-source'),
      cardSpeakWordBtn: document.getElementById('card-speak-word-btn'),
      cardSpeakExampleBtn: document.getElementById('card-speak-example-btn'),
      cardToggleTranslationBtn: document.getElementById('card-toggle-translation-btn'),
      cardPrevBtn: document.getElementById('card-prev-btn'),
      cardKnownBtn: document.getElementById('card-known-btn'),
      cardNextBtn: document.getElementById('card-next-btn'),

      listSearchInput: document.getElementById('list-search-input'),
      listKindSelect: document.getElementById('list-kind-select'),
      listLevelSelect: document.getElementById('list-level-select'),
      listResultCount: document.getElementById('list-result-count'),
      listEmptyState: document.getElementById('list-empty-state'),
      vocabList: document.getElementById('vocab-list'),
      listPagination: document.getElementById('list-pagination'),
      listPrevPage: document.getElementById('list-prev-page'),
      listNextPage: document.getElementById('list-next-page'),
      listPageIndicator: document.getElementById('list-page-indicator'),
    };

    initSharedAudio();
    detectStorage();
    loadStudyStorage();
    bindEvents();
    renderAutoSpeakToggles();
    initPromoAds();

    const api = createAppApi();
    global.EijukuApp = api;
    if (global.EijukuListening) global.EijukuListening.init(api);
    if (global.EijukuQuiz) global.EijukuQuiz.init(api);

    loadAllData();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})(window);
