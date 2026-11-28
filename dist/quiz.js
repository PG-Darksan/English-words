/* 4択テスト・復習モジュール (dist/quiz.js) */
(function (global) {
  'use strict';

  const QUIZ_STORAGE_KEY = 'eijuku-quiz-v1';
  const PAGE_SIZE = 25;
  const MAX_QUESTIONS = 100;

  let app = null;
  let els = {};

  const store = {
    settings: {
      kind: 'all',
      level: 'all',
      count: 10,
    },
    // Array of [normalizedKey, missCount], newest missed first
    missed: [],
  };

  const ui = {
    screen: 'setup', // 'setup' | 'active' | 'result'
    session: null, // { mode: 'normal'|'review', questions: [...], currentIdx: 0, answered: false, results: [...] }
    lastSessionConfig: null,
    missedVisible: PAGE_SIZE,
    reviewTab: 'favorites', // 'favorites' | 'known'
    reviewCardsPage: 1,
  };

  function shuffle(array) {
    const copy = array.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function loadQuizStorage() {
    const raw = app.readStorage(QUIZ_STORAGE_KEY);
    if (!raw || typeof raw !== 'object') return;

    if (raw.settings && typeof raw.settings === 'object') {
      const s = raw.settings;
      if (['all', 'word', 'idiom', 'phrasal'].includes(s.kind)) {
        store.settings.kind = s.kind;
      }
      if (['all', 'foundation', 'standard', 'advanced', 'challenge'].includes(s.level)) {
        store.settings.level = s.level;
      }
      const c = parseInt(s.count, 10);
      if (Number.isFinite(c) && c >= 1) {
        store.settings.count = Math.min(MAX_QUESTIONS, c);
      }
    }

    if (Array.isArray(raw.missed)) {
      const seen = new Set();
      const cleaned = [];
      for (const entry of raw.missed) {
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const key = app.normalizeKey(entry[0]);
        const count = parseInt(entry[1], 10);
        if (!key || !Number.isFinite(count) || count < 1 || seen.has(key)) continue;
        seen.add(key);
        cleaned.push([key, count]);
      }
      store.missed = cleaned;
    }
  }

  function saveQuizStorage() {
    app.writeStorage(QUIZ_STORAGE_KEY, {
      settings: {
        kind: store.settings.kind,
        level: store.settings.level,
        count: store.settings.count,
      },
      missed: store.missed,
    });
  }

  function recordMiss(key) {
    const idx = store.missed.findIndex((pair) => pair[0] === key);
    let nextCount = 1;
    if (idx >= 0) {
      nextCount = store.missed[idx][1] + 1;
      store.missed.splice(idx, 1);
    }
    // Insert at front so newest missed appears first
    store.missed.unshift([key, nextCount]);
    saveQuizStorage();
  }

  function removeMiss(key) {
    const idx = store.missed.findIndex((pair) => pair[0] === key);
    if (idx >= 0) {
      store.missed.splice(idx, 1);
      saveQuizStorage();
    }
  }

  function getValidMissedEntries() {
    const result = [];
    for (const [key, count] of store.missed) {
      const item = app.getItemByKey(key);
      if (item) {
        result.push({ item, count });
      }
    }
    return result;
  }

  // Meaning normalization and similarity check for distractors
  function normalizeChoiceDisplay(text) {
    return String(text || '')
      .normalize('NFKC')
      .toLocaleLowerCase('en-US')
      .replace(/[〜～]/g, '')
      .replace(/[\s　・、,，。．;；:：!！?？「」『』()（）\[\]]+/g, '');
  }

  function extractSenseTokens(text) {
    const cleaned = String(text || '')
      .normalize('NFKC')
      .toLocaleLowerCase('en-US')
      .replace(/[〜～…・]/g, ' ');
    const rawParts = cleaned.split(/[、,，/／;；()（）\s]+/);
    const tokens = [];
    for (const part of rawParts) {
      const core = part
        .replace(/^(?:を|に|へ|の|が|で|と|から|まで|として)/, '')
        .replace(/(?:する|した|される|になる|となる|的な|な|の|だ|である)$/, '')
        .trim();
      if (core.length >= 2) {
        tokens.push(core);
      }
    }
    return tokens;
  }

  function areMeaningsTooClose(meaningA, meaningB) {
    const normA = normalizeChoiceDisplay(meaningA);
    const normB = normalizeChoiceDisplay(meaningB);
    if (!normA || !normB) return true;
    if (normA === normB) return true;

    // Avoid direct substring overlap on substantial meanings
    if (normA.length >= 3 && normB.length >= 3) {
      if (normA.includes(normB) || normB.includes(normA)) {
        return true;
      }
    }

    // Avoid shared core sense tokens
    const tokensA = extractSenseTokens(meaningA);
    const tokensB = extractSenseTokens(meaningB);
    if (tokensA.length > 0 && tokensB.length > 0) {
      const setB = new Set(tokensB);
      for (const t of tokensA) {
        if (setB.has(t)) return true;
      }
    }

    return false;
  }

  function pickDistractors(target, targetChoiceText) {
    const pools = [
      app.filterItems(target.kind, target.level),
      app.filterItems(target.kind, 'all'),
      app.getAllItems(),
    ];

    const chosenTexts = [targetChoiceText];
    const chosenNorms = new Set([normalizeChoiceDisplay(targetChoiceText)]);
    const distractors = [];
    const seenKeys = new Set([target.key]);

    for (const pool of pools) {
      if (distractors.length >= 3) break;
      const shuffled = shuffle(pool);
      for (const cand of shuffled) {
        if (distractors.length >= 3) break;
        if (seenKeys.has(cand.key)) continue;
        seenKeys.add(cand.key);

        const text = app.extractPrimaryMeaning(cand);
        const norm = normalizeChoiceDisplay(text);
        if (!text || !norm || chosenNorms.has(norm)) continue;

        let tooClose = false;
        for (const existing of chosenTexts) {
          if (areMeaningsTooClose(existing, text)) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;

        chosenTexts.push(text);
        chosenNorms.add(norm);
        distractors.push({ text, isCorrect: false, key: cand.key });
      }
    }

    return distractors.length === 3 ? distractors : null;
  }

  function buildQuestions(pool, desiredCount) {
    const candidates = shuffle(pool);
    const questions = [];

    for (const item of candidates) {
      if (questions.length >= desiredCount) break;
      const correctText = app.extractPrimaryMeaning(item);
      if (!correctText) continue;

      const distractors = pickDistractors(item, correctText);
      if (!distractors) continue;

      const choices = shuffle([
        { text: correctText, isCorrect: true, key: item.key },
        ...distractors,
      ]);

      questions.push({
        item,
        correctText,
        choices,
      });
    }

    if (questions.length < desiredCount) {
      return null;
    }
    return questions;
  }

  function showSetupMessage(msg) {
    if (!msg) {
      els.setupMessage.hidden = true;
      els.setupMessage.textContent = '';
      return;
    }
    els.setupMessage.textContent = msg;
    els.setupMessage.hidden = false;
  }

  function syncSetupLimits() {
    const kind = els.kindSelect.value;
    const level = els.levelSelect.value;
    const candidates = app.filterItems(kind, level);
    const maxCount = Math.min(MAX_QUESTIONS, candidates.length);

    els.countInput.min = maxCount > 0 ? '1' : '0';
    els.countInput.max = String(maxCount);

    let currentVal = parseInt(els.countInput.value, 10);
    if (!Number.isFinite(currentVal) || currentVal < 1) {
      currentVal = Math.min(10, maxCount);
    }
    if (maxCount > 0 && currentVal > maxCount) {
      currentVal = maxCount;
    }
    els.countInput.value = String(maxCount > 0 ? currentVal : 0);
    els.countInput.disabled = maxCount === 0;

    els.countHint.textContent = maxCount > 0 ? `(1〜${maxCount})` : '(0問)';
    els.candidateSummary.textContent = `対象候補: ${candidates.length.toLocaleString('ja-JP')}件`;
    els.startBtn.disabled = maxCount === 0;
  }

  function showQuizScreen(screen) {
    ui.screen = screen;
    els.setupPanel.hidden = screen !== 'setup';
    els.activePanel.hidden = screen !== 'active';
    els.resultPanel.hidden = screen !== 'result';
  }

  function startNormalQuiz() {
    showSetupMessage('');
    const kind = els.kindSelect.value;
    const level = els.levelSelect.value;
    const pool = app.filterItems(kind, level);
    const maxCount = Math.min(MAX_QUESTIONS, pool.length);

    const parsed = parseInt(els.countInput.value, 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > maxCount) {
      showSetupMessage(`問題数は 1〜${maxCount} の整数で指定してください。`);
      return;
    }

    const questions = buildQuestions(pool, parsed);
    if (!questions) {
      showSetupMessage('指定した条件では重複のない4択問題を十分に作成できませんでした。範囲や問題数を調整してください。');
      showQuizScreen('setup');
      return;
    }

    // Persist settings only once a normal quiz successfully starts
    store.settings = { kind, level, count: parsed };
    saveQuizStorage();

    ui.lastSessionConfig = { mode: 'normal', kind, level, count: parsed };
    ui.session = {
      mode: 'normal',
      questions,
      currentIdx: 0,
      answered: false,
      results: [],
    };
    showQuizScreen('active');
    renderActiveQuestion();
  }

  function startReviewQuiz(requestedCount) {
    const validMissed = getValidMissedEntries();
    if (validMissed.length === 0) return;

    const maxCount = Math.min(MAX_QUESTIONS, validMissed.length);
    const count = Math.min(Math.max(1, requestedCount || validMissed.length), maxCount);
    const pool = validMissed.map((entry) => entry.item);

    const questions = buildQuestions(pool, count);
    if (!questions) {
      app.switchView('quiz');
      showQuizScreen('setup');
      showSetupMessage('復習テストの選択肢を十分に組み立てられませんでした。問題数を減らして再度お試しください。');
      return;
    }

    ui.lastSessionConfig = { mode: 'review', count };
    ui.session = {
      mode: 'review',
      questions,
      currentIdx: 0,
      answered: false,
      results: [],
    };
    app.switchView('quiz');
    showQuizScreen('active');
    renderActiveQuestion();
  }

  function renderActiveQuestion() {
    const session = ui.session;
    if (!session) return;
    const q = session.questions[session.currentIdx];
    const total = session.questions.length;

    els.modeBadge.textContent = session.mode === 'review' ? '復習テスト' : '通常テスト';
    els.qKind.textContent = app.KIND_LABELS[q.item.kind] || q.item.kind;
    els.qLevel.textContent = app.LEVEL_LABELS[q.item.level] || q.item.level;
    els.qLevel.dataset.level = q.item.level;
    els.progress.textContent = `${session.currentIdx + 1} / ${total}`;
    els.word.textContent = q.item.word;
    if (els.speakWordBtn) {
      els.speakWordBtn.disabled = !(
        app.isSpeechSupported() || (q.item.kind === 'word' && app.canPlayWordAudio())
      );
    }

    // Prefetch next question's audio on mobile so moving to Next plays instantaneously
    if (session.currentIdx + 1 < total && typeof app.prefetchWordAudio === 'function') {
      app.prefetchWordAudio(session.questions[session.currentIdx + 1].item);
    }

    els.choices.textContent = '';
    q.choices.forEach((choice, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiz-choice-btn';
      btn.dataset.choiceIndex = String(idx);

      const num = document.createElement('span');
      num.className = 'choice-num';
      num.textContent = String(idx + 1);

      const label = document.createElement('span');
      label.textContent = choice.text;

      btn.appendChild(num);
      btn.appendChild(label);
      btn.addEventListener('click', () => handleChoiceClick(idx));
      els.choices.appendChild(btn);
    });

    els.feedback.hidden = true;
    els.feedback.className = 'quiz-feedback';
    els.nextBtn.hidden = true;
    els.nextBtn.textContent = session.currentIdx + 1 >= total ? '結果を見る' : '次の問題';

    app.speakAutoWord(q.item.word, 'quiz-prompt', els.speakWordBtn);
  }

  function handleChoiceClick(choiceIndex) {
    const session = ui.session;
    if (!session || session.answered) return;
    session.answered = true;

    const q = session.questions[session.currentIdx];
    const picked = q.choices[choiceIndex];
    const isCorrect = Boolean(picked && picked.isCorrect);

    const buttons = els.choices.querySelectorAll('.quiz-choice-btn');
    buttons.forEach((btn, idx) => {
      btn.disabled = true;
      const ch = q.choices[idx];
      if (ch.isCorrect) {
        btn.classList.add('is-correct');
      } else if (idx === choiceIndex) {
        btn.classList.add('is-wrong');
      }
    });

    if (isCorrect) {
      if (session.mode === 'review') {
        removeMiss(q.item.key);
      }
      els.feedback.className = 'quiz-feedback is-correct';
      els.feedbackTitle.textContent = '正解！';
      els.feedbackDetail.textContent = `${q.item.word}：${q.item.meaning}`;
    } else {
      recordMiss(q.item.key);
      els.feedback.className = 'quiz-feedback is-wrong';
      els.feedbackTitle.textContent = '不正解';
      els.feedbackDetail.textContent = `正解：${q.correctText}（${q.item.meaning}）`;
    }

    session.results.push({
      item: q.item,
      correctText: q.correctText,
      pickedText: picked ? picked.text : '',
      isCorrect,
    });

    els.feedback.hidden = false;
    els.nextBtn.hidden = false;
    els.nextBtn.focus();
  }

  function handleNextOrFinish() {
    const session = ui.session;
    if (!session) return;

    if (session.currentIdx + 1 < session.questions.length) {
      session.currentIdx += 1;
      session.answered = false;
      if (!app.isAutoSpeakEnabled()) {
        app.stopSharedSpeech(true);
      }
      renderActiveQuestion();
      return;
    }

    app.stopSharedSpeech(true);
    renderQuizResult();
  }

  function renderQuizResult() {
    const session = ui.session;
    if (!session) return;

    const total = session.results.length;
    const correctCount = session.results.filter((r) => r.isCorrect).length;
    const wrongList = session.results.filter((r) => !r.isCorrect);
    const rate = total > 0 ? Math.round((correctCount / total) * 100) : 0;

    els.resultModeBadge.textContent = session.mode === 'review' ? '復習テスト結果' : '通常テスト結果';
    els.resultScore.textContent = `${correctCount} / ${total} 問正解`;
    els.resultSub.textContent = `正答率 ${rate}%`;

    els.resultWrongList.textContent = '';
    if (wrongList.length === 0) {
      els.resultWrongSection.hidden = true;
      els.resultPerfect.hidden = false;
    } else {
      els.resultWrongSection.hidden = false;
      els.resultPerfect.hidden = true;

      for (const rec of wrongList) {
        const li = document.createElement('li');
        li.className = 'result-wrong-item';

        const main = document.createElement('div');
        main.className = 'result-wrong-main';

        const wordEl = document.createElement('p');
        wordEl.className = 'result-wrong-word';
        wordEl.textContent = rec.item.word;

        const meta = document.createElement('div');
        meta.className = 'result-wrong-meta';

        const correctLine = document.createElement('span');
        correctLine.className = 'ans-correct';
        correctLine.textContent = `正解：${rec.correctText}`;

        const pickedLine = document.createElement('span');
        pickedLine.className = 'ans-picked';
        pickedLine.textContent = `選んだ答え：${rec.pickedText}`;

        meta.appendChild(correctLine);
        meta.appendChild(pickedLine);
        main.appendChild(wordEl);
        main.appendChild(meta);

        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn btn-secondary btn-sm';
        openBtn.textContent = '学習カードを開く';
        openBtn.addEventListener('click', () => {
          app.openStudyCard(rec.item.key);
        });

        li.appendChild(main);
        li.appendChild(openBtn);
        els.resultWrongList.appendChild(li);
      }
    }

    // Update retry button visibility for review mode when all cleared
    const canRetry =
      session.mode === 'normal' || getValidMissedEntries().length > 0;
    els.retryBtn.hidden = !canRetry;

    showQuizScreen('result');
  }

  // Review view rendering
  function renderReviewView() {
    renderReviewMissed();
    renderReviewCards();
  }

  function renderReviewMissed() {
    const entries = getValidMissedEntries();
    const total = entries.length;

    els.reviewMissedTotal.textContent = `${total.toLocaleString('ja-JP')}件`;
    els.reviewStartQuizBtn.disabled = total === 0;
    els.reviewQuizCountInput.disabled = total === 0;

    if (total > 0) {
      const maxC = Math.min(MAX_QUESTIONS, total);
      els.reviewQuizCountInput.min = '1';
      els.reviewQuizCountInput.max = String(maxC);
      let cur = parseInt(els.reviewQuizCountInput.value, 10);
      if (!Number.isFinite(cur) || cur < 1) cur = Math.min(10, maxC);
      if (cur > maxC) cur = maxC;
      els.reviewQuizCountInput.value = String(cur);
    } else {
      els.reviewQuizCountInput.value = '0';
    }

    els.reviewMissedList.textContent = '';
    if (total === 0) {
      els.reviewMissedEmpty.hidden = false;
      els.reviewMissedMoreWrap.hidden = true;
      return;
    }

    els.reviewMissedEmpty.hidden = true;
    const shown = entries.slice(0, ui.missedVisible);

    for (const { item, count } of shown) {
      const li = document.createElement('li');
      li.className = 'vocab-row';

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'vocab-row-main';
      mainBtn.addEventListener('click', () => app.openStudyCard(item.key));

      const top = document.createElement('div');
      top.className = 'vocab-row-top';

      const wordSpan = document.createElement('span');
      wordSpan.className = 'vocab-row-word';
      wordSpan.textContent = item.word;

      const tags = document.createElement('span');
      tags.className = 'vocab-row-tags';

      const missBadge = document.createElement('span');
      missBadge.className = 'badge miss-count-badge';
      missBadge.textContent = `${count}回間違い`;

      const kindBadge = document.createElement('span');
      kindBadge.className = 'badge badge-kind';
      kindBadge.textContent = app.KIND_LABELS[item.kind];

      const levelBadge = document.createElement('span');
      levelBadge.className = 'badge badge-level';
      levelBadge.dataset.level = item.level;
      levelBadge.textContent = app.LEVEL_LABELS[item.level];

      tags.appendChild(missBadge);
      tags.appendChild(kindBadge);
      tags.appendChild(levelBadge);

      top.appendChild(wordSpan);
      top.appendChild(tags);

      const meaningDiv = document.createElement('div');
      meaningDiv.className = 'vocab-row-meaning';
      meaningDiv.style.paddingLeft = '0';
      meaningDiv.textContent = item.meaning;

      mainBtn.appendChild(top);
      mainBtn.appendChild(meaningDiv);

      const actions = document.createElement('div');
      actions.className = 'vocab-row-actions';

      const speakBtn = app.createRowSpeakButton(item, 'review-missed-' + item.key);
      actions.appendChild(speakBtn);

      li.appendChild(mainBtn);
      li.appendChild(actions);
      els.reviewMissedList.appendChild(li);
    }

    const remaining = total - shown.length;
    if (remaining > 0) {
      els.reviewMissedMoreWrap.hidden = false;
      els.reviewMissedMoreBtn.textContent = `さらに表示（残り${remaining.toLocaleString('ja-JP')}件）`;
    } else {
      els.reviewMissedMoreWrap.hidden = true;
    }
  }

  function renderReviewCards() {
    const allItems = app.getAllItems();
    const favItems = allItems.filter((it) => app.isFavorite(it.key));
    const knownItems = allItems.filter((it) => app.isKnown(it.key));

    els.reviewFavCount.textContent = favItems.length.toLocaleString('ja-JP');
    els.reviewKnownCount.textContent = knownItems.length.toLocaleString('ja-JP');

    els.reviewTabFavorites.classList.toggle('is-active', ui.reviewTab === 'favorites');
    els.reviewTabFavorites.setAttribute('aria-selected', String(ui.reviewTab === 'favorites'));
    els.reviewTabKnown.classList.toggle('is-active', ui.reviewTab === 'known');
    els.reviewTabKnown.setAttribute('aria-selected', String(ui.reviewTab === 'known'));

    const activeItems = ui.reviewTab === 'favorites' ? favItems : knownItems;
    const total = activeItems.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (ui.reviewCardsPage > totalPages) {
      ui.reviewCardsPage = totalPages;
    }

    els.reviewCardsList.textContent = '';
    if (total === 0) {
      els.reviewCardsEmpty.hidden = false;
      els.reviewCardsEmpty.textContent =
        ui.reviewTab === 'favorites'
          ? '保存したカードはまだありません。学習カードや単語一覧から☆を押して追加できます。'
          : '習得済みのカードはまだありません。学習カードで「覚えた」を押すとここに表示されます。';
      els.reviewCardsPagination.hidden = true;
      return;
    }

    els.reviewCardsEmpty.hidden = true;
    const start = (ui.reviewCardsPage - 1) * PAGE_SIZE;
    const pageItems = activeItems.slice(start, start + PAGE_SIZE);

    for (const item of pageItems) {
      const li = app.createVocabListRow(item, {
        sourcePrefix: 'review-card-',
        onFavoriteToggled: () => {
          // Immediately refresh list so unbookmarked item disappears from "保存したカード"
          renderReviewCards();
        },
      });
      els.reviewCardsList.appendChild(li);
    }

    els.reviewCardsPagination.hidden = totalPages <= 1;
    els.reviewCardsPageIndicator.textContent = `${ui.reviewCardsPage} / ${totalPages}`;
    els.reviewCardsPrev.disabled = ui.reviewCardsPage <= 1;
    els.reviewCardsNext.disabled = ui.reviewCardsPage >= totalPages;
  }

  function bindEvents() {
    els.kindSelect.addEventListener('change', () => {
      showSetupMessage('');
      syncSetupLimits();
    });

    els.levelSelect.addEventListener('change', () => {
      showSetupMessage('');
      syncSetupLimits();
    });

    els.startBtn.addEventListener('click', startNormalQuiz);
    els.nextBtn.addEventListener('click', handleNextOrFinish);

    els.abortBtn.addEventListener('click', () => {
      app.stopSharedSpeech();
      ui.session = null;
      showQuizScreen('setup');
      syncSetupLimits();
    });

    if (els.speakWordBtn) {
      els.speakWordBtn.addEventListener('click', () => {
        const session = ui.session;
        if (!session) return;
        const q = session.questions[session.currentIdx];
        if (!q) return;
        app.speakSingle(q.item.word, {
          lang: 'en-US',
          sourceId: 'quiz-prompt',
          button: els.speakWordBtn,
        });
      });
    }

    els.backSetupBtn.addEventListener('click', () => {
      ui.session = null;
      showQuizScreen('setup');
      syncSetupLimits();
    });

    els.retryBtn.addEventListener('click', () => {
      if (ui.lastSessionConfig && ui.lastSessionConfig.mode === 'review') {
        startReviewQuiz(ui.lastSessionConfig.count);
      } else {
        startNormalQuiz();
      }
    });

    els.gotoReviewBtn.addEventListener('click', () => {
      app.switchView('review');
    });

    // Review view controls
    els.reviewStartQuizBtn.addEventListener('click', () => {
      const count = parseInt(els.reviewQuizCountInput.value, 10);
      startReviewQuiz(count);
    });

    els.reviewMissedMoreBtn.addEventListener('click', () => {
      ui.missedVisible += PAGE_SIZE;
      renderReviewMissed();
    });

    els.reviewTabFavorites.addEventListener('click', () => {
      if (ui.reviewTab === 'favorites') return;
      ui.reviewTab = 'favorites';
      ui.reviewCardsPage = 1;
      renderReviewCards();
    });

    els.reviewTabKnown.addEventListener('click', () => {
      if (ui.reviewTab === 'known') return;
      ui.reviewTab = 'known';
      ui.reviewCardsPage = 1;
      renderReviewCards();
    });

    els.reviewCardsPrev.addEventListener('click', () => {
      if (ui.reviewCardsPage > 1) {
        ui.reviewCardsPage -= 1;
        renderReviewCards();
      }
    });

    els.reviewCardsNext.addEventListener('click', () => {
      ui.reviewCardsPage += 1;
      renderReviewCards();
    });
  }

  function init(appApi) {
    app = appApi;
    els = {
      setupPanel: document.getElementById('quiz-setup-panel'),
      setupMessage: document.getElementById('quiz-setup-message'),
      kindSelect: document.getElementById('quiz-kind-select'),
      levelSelect: document.getElementById('quiz-level-select'),
      countHint: document.getElementById('quiz-count-hint'),
      countInput: document.getElementById('quiz-count-input'),
      candidateSummary: document.getElementById('quiz-candidate-summary'),
      startBtn: document.getElementById('quiz-start-btn'),
      activePanel: document.getElementById('quiz-active-panel'),
      modeBadge: document.getElementById('quiz-mode-badge'),
      qKind: document.getElementById('quiz-q-kind'),
      qLevel: document.getElementById('quiz-q-level'),
      progress: document.getElementById('quiz-progress'),
      word: document.getElementById('quiz-word'),
      speakWordBtn: document.getElementById('quiz-speak-word-btn'),
      choices: document.getElementById('quiz-choices'),
      feedback: document.getElementById('quiz-feedback'),
      feedbackTitle: document.getElementById('quiz-feedback-title'),
      feedbackDetail: document.getElementById('quiz-feedback-detail'),
      abortBtn: document.getElementById('quiz-abort-btn'),
      nextBtn: document.getElementById('quiz-next-btn'),
      resultPanel: document.getElementById('quiz-result-panel'),
      resultModeBadge: document.getElementById('quiz-result-mode-badge'),
      resultScore: document.getElementById('quiz-result-score'),
      resultSub: document.getElementById('quiz-result-sub'),
      resultWrongSection: document.getElementById('quiz-result-wrong-section'),
      resultWrongList: document.getElementById('quiz-result-wrong-list'),
      resultPerfect: document.getElementById('quiz-result-perfect'),
      retryBtn: document.getElementById('quiz-retry-btn'),
      backSetupBtn: document.getElementById('quiz-back-setup-btn'),
      gotoReviewBtn: document.getElementById('quiz-goto-review-btn'),

      reviewMissedTotal: document.getElementById('review-missed-total'),
      reviewQuizCountInput: document.getElementById('review-quiz-count-input'),
      reviewStartQuizBtn: document.getElementById('review-start-quiz-btn'),
      reviewMissedEmpty: document.getElementById('review-missed-empty'),
      reviewMissedList: document.getElementById('review-missed-list'),
      reviewMissedMoreWrap: document.getElementById('review-missed-more-wrap'),
      reviewMissedMoreBtn: document.getElementById('review-missed-more-btn'),
      reviewTabFavorites: document.getElementById('review-tab-favorites'),
      reviewTabKnown: document.getElementById('review-tab-known'),
      reviewFavCount: document.getElementById('review-fav-count'),
      reviewKnownCount: document.getElementById('review-known-count'),
      reviewCardsEmpty: document.getElementById('review-cards-empty'),
      reviewCardsList: document.getElementById('review-cards-list'),
      reviewCardsPagination: document.getElementById('review-cards-pagination'),
      reviewCardsPrev: document.getElementById('review-cards-prev'),
      reviewCardsNext: document.getElementById('review-cards-next'),
      reviewCardsPageIndicator: document.getElementById('review-cards-page-indicator'),
    };
    loadQuizStorage();
    bindEvents();
  }

  function onDataReady() {
    els.kindSelect.value = store.settings.kind;
    els.levelSelect.value = store.settings.level;
    els.countInput.value = String(store.settings.count);
    syncSetupLimits();
    if (ui.screen === 'setup') {
      showQuizScreen('setup');
    }
    renderReviewView();
  }

  function onEnterQuizView() {
    if (ui.screen === 'setup') {
      syncSetupLimits();
    }
  }

  function onEnterReviewView() {
    ui.missedVisible = PAGE_SIZE;
    renderReviewView();
  }

  global.EijukuQuiz = {
    init,
    onDataReady,
    onEnterQuizView,
    onEnterReviewView,
    renderReviewView,
  };
})(window);
