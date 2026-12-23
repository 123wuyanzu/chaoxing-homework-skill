/* 学习通作答脚本（模板）
 * 用法：整段粘贴进「页面脚本注入器」扩展的文本框执行，结果自动进剪贴板。
 *       ANSWERS 换成当前这份作业/考试的答案表；MODE 见下。
 *
 * MODE = "probe"  只探测页面能不能作答（不写任何东西）——作答前必须先跑这个
 * MODE = "fill"   按 ANSWERS 填答（客观题点选项，主观题写 textarea/iframe 并点保存）
 * MODE = "audit"  只读复核当前页面每题的实际状态（刷新页面后跑，这是唯一可信的验证）
 *
 * 铁律：fill 之后必须 location.reload()，再跑一次 audit 比对；
 *      audit 通过才算落库，屏幕上变蓝（check_answer）不算。
 */
(async () => {
  const MODE = "probe";
  const AUTO_NEXT = false; // true = 填完自动调 getTheNextQuestion(1) 跳下一题（最后一题要关掉）
  const ANSWERS = {
    // "1": "D",  "2": "AC",  "3": "true",  "4": "整段简答文本"
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {
    mode: MODE,
    url: location.href,
    pageType: "",
    canAnswer: false,
    reason: "",
    total: 0,
    filled: [],
    skipped: [],
    failed: [],
    needSave: [],
    detail: [],
  };

  /* ---------- 1. 页面准入：这个页面到底能不能作答 ---------- */
  const hasNextBtn = !!document.querySelector('[onclick*="getTheNextQuestion"]');
  const hasWorkList = !!document.querySelector(".questionLi");
  const hasTiMu = !!document.querySelector(".TiMu");
  const isPreviewUrl = /exam\/preview|examRelationId=/.test(location.href);
  const answerBgCount = document.querySelectorAll(".answerBg").length;
  const tiMuCount = document.querySelectorAll(".TiMu").length;
  const hasTypeInput = !!document.querySelector(
    'input[id^="answertype"], input[name^="type"]'
  );

  if (isPreviewUrl) {
    out.pageType = "preview";
    out.reason =
      "整卷预览页只渲染答案、不做真实提交，禁止在此填答（本次事故根因）。请回正式作答页。";
  } else if (hasWorkList) {
    out.pageType = "work";
    out.canAnswer = true;
  } else if (hasTiMu && tiMuCount >= 1 && answerBgCount <= 30) {
    out.pageType = "exam-single";
    out.canAnswer = true;
  } else if (answerBgCount > 0) {
    out.pageType = "unknown";
    out.reason =
      "有选项但没有题目根节点（.questionLi / .TiMu），结构可疑，先人工确认再填。";
  } else {
    out.pageType = "no-question";
    out.reason = "页面上没有可作答的题块，可能停在列表页/结果页。";
  }
  out.signals = {
    hasNextBtn,
    hasWorkList,
    hasTiMu,
    tiMuCount,
    answerBgCount,
    hasTypeInput,
  };

  /* ---------- 2. 题块与题号 ---------- */
  let roots = [...document.querySelectorAll(".questionLi")];
  if (!roots.length) {
    // 考试页常见：单个 .TiMu 包住整卷所有 .answerBg，此时按题干切分
    const ti = document.querySelector(".TiMu");
    if (ti) {
      const kids = [...ti.children].filter((el) =>
        /(^|\D)\d+\s*[\.、．]/.test((el.textContent || "").slice(0, 40))
      );
      roots = kids.length ? kids : [ti];
    }
  }
  out.total = roots.length;
  if (!roots.length) return JSON.stringify(out);

  const qnoOf = (root, idx) => {
    const t = (root.querySelector("h3, .mark_name, .Zy_TItle, .clearfix") || root)
      .textContent || "";
    const m = t.match(/(\d+)\s*[\.、．]/) || t.match(/第\s*(\d+)\s*题/);
    return m ? m[1] : String(idx + 1);
  };

  const typeOf = (root) => {
    const inp = root.querySelector(
      'input[id^="answertype"], input[name^="type"]'
    );
    return inp ? String(inp.value) : "";
  };

  /* ---------- 3. 选项解析：直接找带 onclick 的元素，不猜样式类 ---------- */
  const ONCLICK_SEL = [
    '[onclick*="saveSingleSelect"]',
    '[onclick*="saveMultiSelect"]',
    '[onclick*="saveJudgement"]',
    '[onclick*="clickChoice"]',
    '[onclick*="addChoice"]',
  ].join(",");

  const optionsOf = (root) => {
    const boxes = [...root.querySelectorAll(".answerBg")];
    const list = (boxes.length ? boxes : [...root.querySelectorAll("li")]).map(
      (b, i) => {
        const num = b.querySelector(".num_option, .answer_p, .after");
        let letter = ((num && num.textContent) || "")
          .trim()
          .replace(/[^A-Za-z]/g, "")
          .toUpperCase();
        if (!letter) letter = String.fromCharCode(65 + i);
        const clickable = b.querySelector(ONCLICK_SEL) || b.closest(ONCLICK_SEL) || b;
        return { letter, box: b, clickable };
      }
    );
    return list;
  };

  const isChosen = (box) =>
    !!box.querySelector('[class*="check_answer"]') ||
    /check_answer/.test(box.className || "");

  /* 点击：正式页选项没有 onclick 属性（事件是委托绑定的），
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
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      const E = t.indexOf("pointer") === 0 ? PointerEvent : MouseEvent;
      try {
        el.dispatchEvent(new E(t, opt));
      } catch (e) {}
    }
  };
  const clickOption = async (box) => {
    const target = box.querySelector(".num_option") || box;
    target.click();
    await sleep(280);
    if (isChosen(box)) return;
    firePointer(target);
    await sleep(320);
    if (isChosen(box)) return;
    firePointer(box);
    await sleep(320);
  };

  /* probe 也输出题号/题型/选项字母，用来核对题号对得上、答案表能否套上 */
  if (MODE === "probe") {
    out.questions = roots.map((r, i) => ({
      no: qnoOf(r, i),
      type: typeOf(r),
      opts: optionsOf(r)
        .map((o) => o.letter)
        .join(""),
    }));
    out.answerKeys = Object.keys(ANSWERS);
    return JSON.stringify(out);
  }

  /* ---------- 4. 作答 ---------- */
  const wantMulti = (ans) => /^[A-Z]{2,}$/.test(ans);
  const normBool = (ans) => {
    const a = String(ans).trim().toLowerCase();
    if (["true", "对", "正确", "t", "1", "a"].includes(a)) return "true";
    if (["false", "错", "错误", "f", "0", "b"].includes(a)) return "false";
    return "";
  };

  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    const no = qnoOf(root, i);
    const ans = ANSWERS[no];
    const rec = { no, type: typeOf(root), ans: ans === undefined ? null : ans };

    if (ans === undefined || ans === "??") {
      if (MODE !== "audit") {
        out.skipped.push(no);
        out.detail.push({ ...rec, state: "no-answer" });
        continue;
      }
    }

    const opts = optionsOf(root);
    const qtype = typeOf(root);
    const clsAll = opts.map((o) => (o.box.className || "")).join(" ");
    // 判断题的 type 也可能是 0，所以答案写成 true/false 就按判断题处理
    const isJudge =
      normBool(ans) !== "" || qtype === "3" || /judgement/i.test(clsAll);
    const isObjective =
      opts.length > 0 &&
      (["0", "1", "3"].indexOf(qtype) >= 0 ||
        /singleoption|multioption|judgement|answerBg/.test(clsAll));

    if (isObjective) {
      if (MODE === "audit") {
        const chosen = opts.filter((o) => isChosen(o.box)).map((o) => o.letter);
        const jb = normBool(ans);
        const expect = jb ? (jb === "true" ? "A" : "B") : ans ? String(ans).toUpperCase() : "";
        out.detail.push({ ...rec, state: "audit", chosen: chosen.join(""), expect });
        if (chosen.join("") !== expect) out.failed.push(no);
        continue;
      }
      let targets;
      if (isJudge) {
        const b = normBool(ans);
        targets = opts.filter(
          (o) =>
            (b === "true" && /^(true|对|正确|A)$/i.test(o.letter)) ||
            (b === "false" && /^(false|错|错误|B)$/i.test(o.letter)) ||
            (b === "true" && /对|正确|true/i.test((o.box.textContent || "").slice(0, 8))) ||
            (b === "false" && /错|错误|false/i.test((o.box.textContent || "").slice(0, 8)))
        );
      } else {
        targets = opts.filter((o) => String(ans).toUpperCase().includes(o.letter));
      }
      if (!targets.length) {
        out.failed.push(no);
        out.detail.push({ ...rec, state: "no-option-match", letters: opts.map((o) => o.letter) });
        continue;
      }

      const multi = qtype === "1" || (!isJudge && wantMulti(ans));
      const clicked = [];
      for (const t of targets) {
        if (isChosen(t.box)) continue; // 幂等：已选不再点（单选再点会取消）
        await clickOption(t.box);
        clicked.push(t.letter);
        if (multi) await sleep(500); // 多选逐项之间留间隔，防限流
      }
      const chosen = opts.filter((o) => isChosen(o.box)).map((o) => o.letter);
      out.filled.push(no);
      // clicked 非空 = 这一次真的点了；空 + chosen 正确 = 刷新前就已经在里面，即已落库
      out.detail.push({
        ...rec,
        state: clicked.length ? "clicked" : "already",
        clicked: clicked.join(""),
        chosen: chosen.join(""),
      });
      continue;

    }

    /* 主观题：textarea + iframe 都写，再点 saveQuestion */
    const ta = root.querySelector("textarea");
    const ifr = root.querySelector("iframe");
    /* UEditor 的内容可能落在隐藏 textarea，也可能落在任一 iframe 里，全都读一遍取最长 */
    const readEditor = () => {
      let best = ta ? ta.value || "" : "";
      root.querySelectorAll("iframe").forEach((fr) => {
        try {
          const d = fr.contentDocument;
          if (d && d.body) {
            const t = d.body.innerText || d.body.textContent || "";
            if (t.replace(/\s/g, "").length > best.replace(/\s/g, "").length) best = t;
          }
        } catch (e) {}
      });
      return best.replace(/\s/g, "");
    };
    if (MODE === "audit") {
      const txt = readEditor();
      const need = ans ? String(ans).replace(/\s/g, "").length : 0;
      out.detail.push({
        ...rec,
        state: "audit",
        textLen: txt.length,
        head: txt.slice(0, 24),
      });
      if (!txt.length) out.failed.push(no);
      else if (need && txt.length < need * 0.8) out.failed.push(no);
      continue;
    }
    if (!ta && !ifr) {
      out.failed.push(no);
      out.detail.push({ ...rec, state: "no-editor" });
      continue;
    }
    if (ta) {
      ta.value = ans;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      ta.dispatchEvent(new Event("change", { bubbles: true }));
      ta.blur();
    }
    if (ifr && ifr.contentDocument && ifr.contentDocument.body) {
      ifr.contentDocument.body.innerHTML = String(ans)
        .split("\n")
        .map((l) => `<p>${l || "<br>"}</p>`)
        .join("");
    }
    const saveBtn =
      root.querySelector("[onclick*=saveQuestion]") ||
      document.querySelector("[onclick*=saveQuestion]");
    if (saveBtn) {
      saveBtn.click();
      await sleep(700);
    } else {
      out.needSave.push(no);
    }
    out.filled.push(no);
    out.detail.push({ ...rec, state: "wrote", saved: !!saveBtn });
  }

  const result = JSON.stringify(out);
  try {
    await navigator.clipboard.writeText(result);
  } catch (e) {}
  if (
    MODE === "fill" &&
    AUTO_NEXT &&
    out.failed.length === 0 &&
    typeof getTheNextQuestion === "function"
  ) {
    await sleep(1500);
    try {
      getTheNextQuestion(1);
    } catch (e) {}
  }
  return result;
})();

