/* 学习通页面逻辑（注入用源码，不是 Node 模块）
 *
 * 这是被 scripts/run.mjs 读取后注入到目标 frame 执行的函数表达式。
 * 也可以原样粘贴进浏览器控制台手工调试。
 *
 * 契约：入参 (MODE, ANSWERS)，返回一个可 JSON 序列化的 out 对象。
 *   MODE = "probe"  只探测能否作答，不写任何东西
 *   MODE = "fill"   按 ANSWERS 填答
 *   MODE = "audit"  只读复核当前页面每题的实际状态（刷新后跑，唯一可信的验证）
 *
 * 铁律：fill 之后必须 reload，再跑 audit 比对。屏幕上变蓝（check_answer）不算落库。
 * 本文件不负责 reload、不负责提交、不负责问用户——那些都属于上层编排。
 */
async function (MODE, ANSWERS, SELECTORS) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const trunc = (v, n = 80) => {
    if (v === undefined || v === null) return v;
    const s = String(v);
    return s.length > n ? s.slice(0, n) + `…(+${s.length - n})` : s;
  };

  /* 选择器集中自 lib/selectors.mjs，改版只改那一处。
     这里保留一份默认值，保证本文件仍能原样粘贴进浏览器控制台调试。 */
  const S = Object.assign({
    questionLi: '.questionLi',
    tiMu: '.TiMu',
    markName: 'h3, .mark_name, .Zy_TItle, .clearfix',
    typeInput: 'input[id^="answertype"], input[name^="type"]',
    answerBg: '.answerBg',
    numOption: '.num_option, .answer_p, .after',
    chosenClass: 'check_answer',
    optionFallback: 'li',
    optionClickable: '[onclick*="saveSingleSelect"],[onclick*="saveMultiSelect"],[onclick*="saveJudgement"],[onclick*="clickChoice"],[onclick*="addChoice"]',
    textarea: 'textarea',
    iframe: 'iframe',
    saveBtn: '[onclick*=saveQuestion]',
    nextBtn: '[onclick*="getTheNextQuestion"]',
  }, SELECTORS || {});

  const out = {
    mode: MODE,
    url: location.href,
    pageType: '',
    canAnswer: false,
    reason: '',
    total: 0,
    filled: [],
    skipped: [],
    failed: [],
    needSave: [],
    pendingSubjective: [],
    detail: [],
  };

  /* ---------- 1. 页面准入 ---------- */
  const hasNextBtn = !!document.querySelector(S.nextBtn);
  const hasWorkList = !!document.querySelector(S.questionLi);
  const hasTiMu = !!document.querySelector(S.tiMu);
  /* 预览页判定要覆盖两层：
     题目所在 frame 的地址 + 顶层整页地址。跨域时 window.top 会抛错，退回自身地址即可。
     主拦截在 run.mjs（通过 CDP 直接在顶层求值，不受同源限制），这里是第二道防线。 */
  let topHref = '';
  try { topHref = window.top.location.href; } catch {}
  const isPreviewUrl = /exam\/preview|examRelationId=/.test(location.href + ' ' + topHref);
  const answerBgCount = document.querySelectorAll(S.answerBg).length;
  const tiMuCount = document.querySelectorAll(S.tiMu).length;
  const hasTypeInput = !!document.querySelector(S.typeInput);

  if (isPreviewUrl) {
    out.pageType = 'preview';
    out.reason = '整卷预览页只渲染答案、不发保存请求，禁止在此填答。请回正式作答页。';
  } else if (hasNextBtn && hasTiMu) {
    /* 有「下一题」跳转 = 考试页一题一屏。
       这一条必须排在 .questionLi 之前：考试页同样有 .questionLi，
       先判 work 会把「11 题里的一屏」误判成整卷作业页。 */
    out.pageType = 'exam-single';
    out.canAnswer = true;
  } else if (hasWorkList) {
    out.pageType = 'work';
    out.canAnswer = true;
  } else if (hasTiMu && tiMuCount >= 1 && answerBgCount <= 30) {
    out.pageType = 'exam-single';
    out.canAnswer = true;
  } else if (answerBgCount > 0) {
    out.pageType = 'unknown';
    out.reason = '有选项但没有题目根节点（.questionLi / .TiMu），结构可疑，先人工确认再填。';
  } else {
    out.pageType = 'no-question';
    out.reason = '页面上没有可作答的题块，可能停在列表页 / 结果页。';
  }
  out.signals = { hasNextBtn, hasWorkList, hasTiMu, tiMuCount, answerBgCount, hasTypeInput };

  /* ---------- 2. 题块与题号 ---------- */
  let roots = [...document.querySelectorAll(S.questionLi)];
  if (!roots.length) {
    // 考试页常见：单个 .TiMu 包住整卷所有 .answerBg，此时按题干切分
    const ti = document.querySelector(S.tiMu);
    if (ti) {
      const kids = [...ti.children].filter((el) =>
        /(^|\D)\d+\s*[\.、．]/.test((el.textContent || '').slice(0, 40))
      );
      roots = kids.length ? kids : [ti];
    }
  }
  out.total = roots.length;
  if (!roots.length) return out;

  const qnoOf = (root, idx) => {
    const t =
      (root.querySelector(S.markName) || root).textContent || '';
    const m = t.match(/(\d+)\s*[\.、．]/) || t.match(/第\s*(\d+)\s*题/);
    return m ? m[1] : String(idx + 1);
  };

  const typeOf = (root) => {
    const inp = root.querySelector(S.typeInput);
    return inp ? String(inp.value) : '';
  };

  /* ---------- 3. 选项解析：找带 onclick 的元素兜底，不猜样式类 ---------- */
  const ONCLICK_SEL = S.optionClickable;

  const optionsOf = (root) => {
    const boxes = [...root.querySelectorAll(S.answerBg)];
    return (boxes.length ? boxes : [...root.querySelectorAll(S.optionFallback)]).map((b, i) => {
      const num = b.querySelector(S.numOption);
      let letter = ((num && num.textContent) || '')
        .trim()
        .replace(/[^A-Za-z]/g, '')
        .toUpperCase();
      if (!letter) letter = String.fromCharCode(65 + i);
      const clickable = b.querySelector(ONCLICK_SEL) || b.closest(ONCLICK_SEL) || b;
      return { letter, box: b, clickable };
    });
  };

  const isChosen = (box) =>
    !!box.querySelector('[class*="' + S.chosenClass + '"]') ||
    new RegExp(S.chosenClass).test(box.className || '');

  /* 正式页选项没有 onclick 属性（事件是委托绑定的），
     所以按 click → 指针五连发 → 点父级 三级兜底，每次点完复查 */
  const firePointer = (el) => {
    const r = el.getBoundingClientRect();
    const opt = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
    };
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      const E = t.indexOf('pointer') === 0 ? PointerEvent : MouseEvent;
      try { el.dispatchEvent(new E(t, opt)); } catch {}
    }
  };
  const clickOption = async (box) => {
    const target = box.querySelector(S.numOption) || box;
    target.click();
    await sleep(280);
    if (isChosen(box)) return;
    firePointer(target);
    await sleep(320);
    if (isChosen(box)) return;
    firePointer(box);
    await sleep(320);
  };

  /* probe 输出题号 / 题型 / 选项字母，用来核对题号对得上、答案表能否套上 */
  if (MODE === 'probe') {
    out.questions = roots.map((r, i) => ({
      no: qnoOf(r, i),
      type: typeOf(r),
      opts: optionsOf(r).map((o) => o.letter).join(''),
    }));
    out.answerKeys = Object.keys(ANSWERS || {});
    return out;
  }

  /* ---------- 4. 作答 ---------- */
  const wantMulti = (ans) => /^[A-Z]{2,}$/.test(ans);
  const normBool = (ans) => {
    const a = String(ans).trim().toLowerCase();
    if (['true', '对', '正确', 't', '1', 'a'].includes(a)) return 'true';
    if (['false', '错', '错误', 'f', '0', 'b'].includes(a)) return 'false';
    return '';
  };

  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    const no = qnoOf(root, i);
    const ans = ANSWERS[no];
    const rec = { no, type: typeOf(root), ans: trunc(ans) };

    if (ans === undefined || ans === '??') {
      if (MODE !== 'audit') {
        out.skipped.push(no);
        out.detail.push({ ...rec, state: 'no-answer' });
        continue;
      }
    }

    const opts = optionsOf(root);
    const qtype = typeOf(root);
    const clsAll = opts.map((o) => o.box.className || '').join(' ');
    // 判断题的 type 也可能是 0，所以答案写成 true/false 就按判断题处理
    const isJudge = normBool(ans) !== '' || qtype === '3' || /judgement/i.test(clsAll);
    const isObjective =
      opts.length > 0 &&
      (['0', '1', '3'].indexOf(qtype) >= 0 ||
        /singleoption|multioption|judgement|answerBg/.test(clsAll));

    if (isObjective) {
      if (MODE === 'audit') {
        const chosen = opts.filter((o) => isChosen(o.box)).map((o) => o.letter);
        const jb = normBool(ans);
        const expect = jb ? (jb === 'true' ? 'A' : 'B') : ans ? String(ans).toUpperCase() : '';
        out.detail.push({ ...rec, state: 'audit', chosen: chosen.join(''), expect });
        if (chosen.join('') !== expect) out.failed.push(no);
        continue;
      }
      let targets;
      if (isJudge) {
        const b = normBool(ans);
        targets = opts.filter(
          (o) =>
            (b === 'true' && /^(true|对|正确|A)$/i.test(o.letter)) ||
            (b === 'false' && /^(false|错|错误|B)$/i.test(o.letter)) ||
            (b === 'true' && /对|正确|true/i.test((o.box.textContent || '').slice(0, 8))) ||
            (b === 'false' && /错|错误|false/i.test((o.box.textContent || '').slice(0, 8)))
        );
      } else {
        targets = opts.filter((o) => String(ans).toUpperCase().includes(o.letter));
      }
      if (!targets.length) {
        out.failed.push(no);
        out.detail.push({ ...rec, state: 'no-option-match', letters: opts.map((o) => o.letter).join('') });
        continue;
      }

      const multi = qtype === '1' || (!isJudge && wantMulti(ans));
      const clicked = [];
      for (const t of targets) {
        if (isChosen(t.box)) continue; // 幂等：已选不再点（单选再点会取消）
        await clickOption(t.box);
        clicked.push(t.letter);
        if (multi) await sleep(500); // 多选逐项间隔，防限流
      }
      const chosen = opts.filter((o) => isChosen(o.box)).map((o) => o.letter);
      out.filled.push(no);
      // clicked 空 + chosen 正确 = 刷新前就已经在里面，即已落库
      out.detail.push({
        ...rec,
        state: clicked.length ? 'clicked' : 'already',
        clicked: clicked.join(''),
        chosen: chosen.join(''),
      });
      continue;
    }

    /* 主观题：textarea + iframe 都写，再点 saveQuestion */
    const ta = root.querySelector(S.textarea);
    const ifr = root.querySelector(S.iframe);
    /* UEditor 的内容可能落在隐藏 textarea，也可能落在任一 iframe 里，全都读一遍取最长 */
    const readEditor = () => {
      let best = ta ? ta.value || '' : '';
      root.querySelectorAll(S.iframe).forEach((fr) => {
        try {
          const d = fr.contentDocument;
          if (d && d.body) {
            const t = d.body.innerText || d.body.textContent || '';
            if (t.replace(/\s/g, '').length > best.replace(/\s/g, '').length) best = t;
          }
        } catch {}
      });
      return best.replace(/\s/g, '');
    };
    if (MODE === 'audit') {
      const txt = readEditor();
      const need = ans ? String(ans).replace(/\s/g, '').length : 0;
      out.detail.push({ ...rec, state: 'audit', textLen: txt.length, head: trunc(txt, 24) });
      if (!txt.length) out.failed.push(no);
      else if (need && txt.length < need * 0.8) out.failed.push(no);
      continue;
    }
    if (!ta && !ifr) {
      out.failed.push(no);
      out.detail.push({ ...rec, state: 'no-editor' });
      continue;
    }

    /* 主观题写到哪，取决于编辑器实例：
       UEditor 实例注册在页面主世界（UE.instants），隔离 world 里 window.UE 是 undefined，
       直接写 iframe.body 也不会被页面自己的 save 逻辑读到。
       所以这里只登记待写项，由 run.mjs 回主世界 setContent + sync。 */
    out.pendingSubjective.push({
      no,
      qid: root.getAttribute('data') || '',
      ans: String(ans || ''),
    });
    out.detail.push({ ...rec, state: 'queued-mainworld', qid: root.getAttribute('data') || '' });
  }

  /* ---------- 5. 报告"还需要一次远程保存" ----------
   * 真正的保存不在这里做：本脚本运行在隔离 world，DOM 与页面共享，
   * 但 JS 作用域不共享——页面主世界定义的 submitForm 在这里是 undefined。
   * 这里只置标志，由 run.mjs 回到主世界调用 submitForm(tempSave=true)。 */
  if (MODE === 'fill') {
    out.requiresRemoteSave = out.filled.length > 0 || out.pendingSubjective.length > 0;
  }

  return out;
}
