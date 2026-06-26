/*
 * app.js — 交互逻辑
 * 把 Float16 编解码器接到页面的 5 个演示模块上。
 */
(function () {
  'use strict';
  const F = window.Float16;

  /* ------------------------------------------------------------------ */
  /* 工具函数                                                            */
  /* ------------------------------------------------------------------ */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function fmtNum(x) {
    if (!isFinite(x)) return x > 0 ? '∞' : (x < 0 ? '-∞' : 'NaN');
    if (x === 0) return '0';
    const abs = Math.abs(x);
    if (abs >= 1e-4 && abs < 1e7) {
      // 普通十进制, 去掉多余尾零
      return parseFloat(x.toPrecision(10)).toString();
    }
    return x.toExponential(5);
  }

  function fmtErr(x) {
    if (x === 0) return '0（精确）';
    if (!isFinite(x)) return '∞';
    return x.toExponential(3);
  }

  /* ------------------------------------------------------------------ */
  /* 模块 2: 实时编码器                                                  */
  /* ------------------------------------------------------------------ */
  const valInput = $('#valInput');
  const valSlider = $('#valSlider');

  function renderBits(container, decomp) {
    container.innerHTML = '';
    const make = (arr, cls) => {
      arr.forEach((b) => {
        const el = document.createElement('div');
        el.className = 'bit ' + cls + (b === '0' ? ' zero' : '');
        el.textContent = b;
        el.title = cls === 'b-sign' ? '符号位' : (cls === 'b-exp' ? '指数位' : '尾数位');
        container.appendChild(el);
      });
    };
    make(decomp.signBits, 'b-sign');
    make(decomp.exponentBits, 'b-exp');
    make(decomp.mantissaBits, 'b-mant');
  }

  function statusFor(decomp) {
    if (decomp.isNaN) return { cls: 'warn', text: '⚠ NaN（非数）' };
    if (decomp.isInf) return { cls: 'warn', text: '⚠ 上溢 → ±Inf（数值超出可表示范围）' };
    if (decomp.isZero) return { cls: '', text: '值为 0' };
    if (decomp.isSubnormal) return { cls: 'ok', text: '次正规数（精度降低，仍可表示）' };
    return { cls: 'ok', text: '正规数' };
  }

  function fillEncCard(cardId, decomp, input) {
    const card = $('#' + cardId);
    renderBits($('.bits-row', card), decomp);
    const stored = decomp.stored;
    const absErr = Math.abs(stored - input);
    const relErr = input !== 0 ? absErr / Math.abs(input) : (stored === 0 ? 0 : Infinity);

    $('.stored', card).textContent = fmtNum(stored);
    $('.abserr', card).textContent = isFinite(absErr) ? fmtErr(absErr) : '∞';
    $('.relerr', card).textContent = isFinite(relErr)
      ? (relErr === 0 ? '0（精确）' : (relErr * 100).toExponential(3) + ' %')
      : '∞';
    $('.hex', card).textContent = '0x' + decomp.bits.toString(16).padStart(4, '0').toUpperCase();

    const st = statusFor(decomp);
    const note = $('.status-note', card);
    note.className = 'status-note ' + st.cls;
    note.textContent = st.text;
    return { absErr, relErr, stored };
  }

  function updateEncoder(value) {
    const input = Number(value);
    if (Number.isNaN(input)) return;

    const fp16 = F.decomposeFloat16(input);
    const bf16 = F.decomposeBFloat16(input);
    const rFp16 = fillEncCard('encFp16', fp16, input);
    const rBf16 = fillEncCard('encBf16', bf16, input);

    // 裁决
    const verdict = $('#encoderVerdict');
    let msg = '';
    const fp16Bad = !isFinite(rFp16.stored) || (rFp16.stored === 0 && input !== 0);
    const bf16Bad = !isFinite(rBf16.stored) || (rBf16.stored === 0 && input !== 0);

    if (fp16Bad && !bf16Bad) {
      msg = `输入 <b>${fmtNum(input)}</b> 超出了 FP16 的能力范围（<span class="win-fp16">溢出/下溢</span>），而 <span class="win-bf16">BF16 仍能表示</span>。这就是范围的胜利。`;
    } else if (bf16Bad && !fp16Bad) {
      msg = `输入 <b>${fmtNum(input)}</b> 让 BF16 失效，FP16 反而能处理 —— 不过这种情况很罕见。`;
    } else if (fp16Bad && bf16Bad) {
      msg = `输入 <b>${fmtNum(input)}</b> 对两者都超纲了。`;
    } else {
      // 比相对误差
      if (rFp16.relErr < rBf16.relErr) {
        const ratio = rBf16.relErr / (rFp16.relErr || 1e-300);
        msg = `两者都能表示。<span class="win-fp16">FP16 更精确</span> —— 它的相对误差约是 BF16 的 <b>1/${ratio.toFixed(0)}</b>（多出的 3 个尾数位起了作用）。`;
      } else if (rBf16.relErr < rFp16.relErr) {
        msg = `两者都能表示，且 <span class="win-bf16">BF16 这次更接近</span>（舍入方向恰好有利）。`;
      } else {
        msg = `这个值两种格式都能精确表示，没有误差。`;
      }
    }
    verdict.innerHTML = msg;
    updateRange(input);
  }

  function syncFromInput() {
    const v = valInput.value;
    if (Math.abs(Number(v)) <= 100 && !Number.isNaN(Number(v))) valSlider.value = v;
    updateEncoder(v);
  }
  valInput.addEventListener('input', syncFromInput);
  valSlider.addEventListener('input', () => {
    valInput.value = valSlider.value;
    updateEncoder(valSlider.value);
  });
  $$('#encoderPresets button').forEach((b) => {
    b.addEventListener('click', () => {
      valInput.value = b.dataset.val;
      syncFromInput();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 模块 3: 取值范围 (对数刻度数轴)                                     */
  /* ------------------------------------------------------------------ */
  // 指数范围: 10^-45 到 10^40
  const RANGE_LOG_MIN = -45;
  const RANGE_LOG_MAX = 40;
  const C = F.CONST;

  function logToPct(absVal) {
    if (absVal <= 0) return 0;
    const l = Math.log10(absVal);
    const clamped = Math.max(RANGE_LOG_MIN, Math.min(RANGE_LOG_MAX, l));
    return ((clamped - RANGE_LOG_MIN) / (RANGE_LOG_MAX - RANGE_LOG_MIN)) * 100;
  }

  function buildRangeAxis() {
    const axis = $('#rangeAxis');
    axis.innerHTML = '';
    for (let e = RANGE_LOG_MIN + 5; e <= RANGE_LOG_MAX; e += 10) {
      const tick = document.createElement('div');
      tick.className = 'tick';
      tick.style.left = logToPct(Math.pow(10, e)) + '%';
      const span = document.createElement('span');
      span.textContent = '10' + toSuperscript(e);
      tick.appendChild(span);
      axis.appendChild(tick);
    }
  }
  function toSuperscript(n) {
    const map = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
    return String(n).split('').map((c) => map[c] || c).join('');
  }

  function placeBands() {
    const fp16Lo = logToPct(C.FP16_MIN_SUBNORMAL);
    const fp16Hi = logToPct(C.FP16_MAX);
    const bf16Lo = logToPct(C.BF16_MIN_SUBNORMAL);
    const bf16Hi = logToPct(C.BF16_MAX);
    const bf = $('#bandFp16');
    bf.style.left = fp16Lo + '%';
    bf.style.width = (fp16Hi - fp16Lo) + '%';
    const bb = $('#bandBf16');
    bb.style.left = bf16Lo + '%';
    bb.style.width = (bf16Hi - bf16Lo) + '%';
  }

  function rangeStateLabel(absVal, format) {
    const max = format === 'fp16' ? C.FP16_MAX : C.BF16_MAX;
    const minSub = format === 'fp16' ? C.FP16_MIN_SUBNORMAL : C.BF16_MIN_SUBNORMAL;
    const minNorm = format === 'fp16' ? C.FP16_MIN_NORMAL : C.BF16_MIN_NORMAL;
    if (absVal === 0) return '<span class="tag-ok">0</span>';
    if (absVal > max) return '<span class="tag-of">上溢 → Inf</span>';
    if (absVal < minSub) return '<span class="tag-uf">下溢 → 0</span>';
    if (absVal < minNorm) return '<span class="tag-uf">次正规（精度降低）</span>';
    return '<span class="tag-ok">正常表示</span>';
  }

  function updateRange(value) {
    const v = Number(value);
    const absV = Math.abs(v);
    const marker = $('#rangeMarker');
    marker.style.left = logToPct(absV) + '%';
    $('.marker-label', marker).textContent = '|x| = ' + fmtNum(absV);

    const fp16Stored = F.roundToFloat16(v);
    const bf16Stored = F.roundToBFloat16(v);
    $('#rangeReadout').innerHTML = `
      <div class="rr fp16">
        <div class="rr-title">FP16</div>
        <div class="rr-state">${rangeStateLabel(absV, 'fp16')} → 存储为 <b>${fmtNum(fp16Stored)}</b></div>
      </div>
      <div class="rr bf16">
        <div class="rr-title">BF16</div>
        <div class="rr-state">${rangeStateLabel(absV, 'bf16')} → 存储为 <b>${fmtNum(bf16Stored)}</b></div>
      </div>`;
  }

  /* ------------------------------------------------------------------ */
  /* 模块 4: ULP / 精度                                                  */
  /* ------------------------------------------------------------------ */
  const ulpInput = $('#ulpInput');

  function updateUlp(value) {
    const v = Math.abs(Number(value));
    if (!isFinite(v) || Number.isNaN(v)) return;
    const ulpFp16 = F.ulpFloat16(v);
    const ulpBf16 = F.ulpBFloat16(v);
    const storedFp16 = F.roundToFloat16(v);
    const storedBf16 = F.roundToBFloat16(v);

    const cell = (fmt, ulp, stored) => {
      const cls = fmt === 'fp16' ? 'fp16' : 'bf16';
      const name = fmt === 'fp16' ? 'FP16' : 'BF16';
      const nextVal = stored + ulp;
      return `
        <div class="ulp-cell ${cls}">
          <h4>${name}</h4>
          <div class="big-ulp">${isFinite(ulp) ? fmtNum(ulp) : '∞'}</div>
          <div class="ulp-sub">相邻两个可表示数之间的间隔 (ULP)</div>
          <div class="ulp-detail">…${fmtNum(stored)} → ${fmtNum(nextVal)} …<br/>中间任何值都会被舍入到这两端之一</div>
        </div>`;
    };
    $('#ulpGrid').innerHTML = cell('fp16', ulpFp16, storedFp16) + cell('bf16', ulpBf16, storedBf16);

    drawNumberLine($('#nlFp16 canvas'), v, 'fp16');
    drawNumberLine($('#nlBf16 canvas'), v, 'bf16');
  }

  function drawNumberLine(canvas, center, format) {
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || canvas.parentElement.clientWidth - 16;
    const cssH = 70;
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const round = format === 'fp16' ? F.roundToFloat16 : F.roundToBFloat16;
    const ulpFn = format === 'fp16' ? F.ulpFloat16 : F.ulpBFloat16;
    const color = format === 'fp16' ? '#38bdf8' : '#fbbf24';

    const stored = round(center);
    const ulp = ulpFn(center);
    if (!isFinite(ulp) || ulp === 0) {
      ctx.fillStyle = '#64708c';
      ctx.font = '13px monospace';
      ctx.fillText('该范围不可表示有限间隔', 16, 40);
      return;
    }

    // 在中心两侧各画约 6 个 ULP 刻度
    const span = 6;
    const viewMin = stored - span * ulp;
    const viewMax = stored + span * ulp;
    const toX = (val) => 20 + ((val - viewMin) / (viewMax - viewMin)) * (cssW - 40);
    const baseY = 44;

    // 基线
    ctx.strokeStyle = '#283251';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(10, baseY); ctx.lineTo(cssW - 10, baseY); ctx.stroke();

    // 刻度
    for (let i = -span; i <= span; i++) {
      const val = stored + i * ulp;
      const x = toX(val);
      const isCenter = i === 0;
      ctx.strokeStyle = color;
      ctx.globalAlpha = isCenter ? 1 : 0.55;
      ctx.lineWidth = isCenter ? 3 : 2;
      ctx.beginPath(); ctx.moveTo(x, baseY - 12); ctx.lineTo(x, baseY + 12); ctx.stroke();
      ctx.globalAlpha = 1;
      // 端点圆点
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(x, baseY - 12, isCenter ? 4 : 2.5, 0, Math.PI * 2); ctx.fill();
    }

    // 标注请求值的真实位置 (虚线白)
    const reqX = toX(center);
    if (reqX >= 10 && reqX <= cssW - 10) {
      ctx.strokeStyle = '#ffffff';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(reqX, 8); ctx.lineTo(reqX, baseY + 18); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#fff';
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('输入', reqX, 6 + 6);
      ctx.textAlign = 'left';
    }

    // 间隔标签
    ctx.fillStyle = '#9aa6c0';
    ctx.font = '11px monospace';
    ctx.fillText('每格 = ' + fmtNum(ulp), 20, cssH - 6);
  }

  /* ------------------------------------------------------------------ */
  /* 模块 5: 误差累积模拟                                                */
  /* ------------------------------------------------------------------ */
  const accChart = $('#accChart');

  function runAccum() {
    const step = Number($('#accStep').value);
    let count = Math.floor(Number($('#accCount').value));
    if (!isFinite(step) || Number.isNaN(step)) return;
    if (!count || count < 1) count = 1;
    count = Math.min(count, 200000); // 上限防卡死

    // 采样点数 (用于画图)
    const samples = Math.min(count, 600);
    const sampleEvery = Math.max(1, Math.floor(count / samples));

    let sumFp32 = 0;        // 参考: 普通双精度累加 (近似真值)
    let sumFp16 = 0;        // 每步都量化回 fp16
    let sumBf16 = 0;        // 每步都量化回 bf16

    const fp32Series = [];
    const fp16ErrSeries = [];
    const bf16ErrSeries = [];

    const stepFp16 = F.roundToFloat16(step);
    const stepBf16 = F.roundToBFloat16(step);

    for (let i = 1; i <= count; i++) {
      sumFp32 += step;
      // fp16 累加: (sum + step) 再舍入到 fp16
      sumFp16 = F.roundToFloat16(sumFp16 + stepFp16);
      sumBf16 = F.roundToBFloat16(sumBf16 + stepBf16);

      if (i % sampleEvery === 0 || i === count) {
        fp32Series.push({ x: i, y: sumFp32 });
        fp16ErrSeries.push({ x: i, y: isFinite(sumFp16) ? sumFp16 - sumFp32 : NaN, raw: sumFp16 });
        bf16ErrSeries.push({ x: i, y: isFinite(sumBf16) ? sumBf16 - sumFp32 : NaN, raw: sumBf16 });
      }
    }

    // 结果卡
    const trueVal = sumFp32;
    const errFp16 = sumFp16 - trueVal;
    const errBf16 = sumBf16 - trueVal;
    const relFp16 = trueVal !== 0 ? Math.abs(errFp16 / trueVal) : 0;
    const relBf16 = trueVal !== 0 ? Math.abs(errBf16 / trueVal) : 0;

    $('#accResults').innerHTML = `
      <div class="ar fp32">
        <div class="ar-label">FP32 参考真值（${count} × ${fmtNum(step)}）</div>
        <div class="ar-val">${fmtNum(trueVal)}</div>
        <div class="ar-err">理论值 ${fmtNum(step * count)}</div>
      </div>
      <div class="ar bf16">
        <div class="ar-label">BF16 累加结果</div>
        <div class="ar-val">${fmtNum(sumBf16)}</div>
        <div class="ar-err">误差 ${fmtErr(errBf16)}　(${(relBf16 * 100).toFixed(2)}%)</div>
      </div>
      <div class="ar fp16">
        <div class="ar-label">FP16 累加结果</div>
        <div class="ar-val">${fmtNum(sumFp16)}</div>
        <div class="ar-err">误差 ${fmtErr(errFp16)}　(${(relFp16 * 100).toFixed(2)}%)</div>
      </div>`;

    drawAccumChart(fp32Series, fp16ErrSeries, bf16ErrSeries, count);
  }

  function drawAccumChart(fp32S, fp16E, bf16E, count) {
    const dpr = window.devicePixelRatio || 1;
    const cssW = accChart.clientWidth || 900;
    const cssH = 340;
    accChart.width = cssW * dpr;
    accChart.height = cssH * dpr;
    const ctx = accChart.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const padL = 64, padR = 20, padT = 20, padB = 36;
    const plotW = cssW - padL - padR;
    const plotH = cssH - padT - padB;

    // 该图画的是 "累加和" 曲线 (fp32 真值 vs fp16 vs bf16 实际值)
    const fp16Vals = fp16E.map((p) => ({ x: p.x, y: p.raw }));
    const bf16Vals = bf16E.map((p) => ({ x: p.x, y: p.raw }));

    const allY = [];
    fp32S.forEach((p) => allY.push(p.y));
    fp16Vals.forEach((p) => { if (isFinite(p.y)) allY.push(p.y); });
    bf16Vals.forEach((p) => { if (isFinite(p.y)) allY.push(p.y); });
    let yMin = Math.min(...allY, 0);
    let yMax = Math.max(...allY);
    if (yMax === yMin) yMax = yMin + 1;
    const pad = (yMax - yMin) * 0.08;
    yMin -= pad; yMax += pad;

    const toX = (x) => padL + (x / count) * plotW;
    const toY = (y) => padT + plotH - ((y - yMin) / (yMax - yMin)) * plotH;

    // 网格 + Y 轴标签
    ctx.strokeStyle = '#283251';
    ctx.fillStyle = '#64708c';
    ctx.font = '11px monospace';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const yv = yMin + (yMax - yMin) * (i / 4);
      const y = toY(yv);
      ctx.globalAlpha = 0.5;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(cssW - padR, y); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.textAlign = 'right';
      ctx.fillText(fmtNum(yv), padL - 8, y + 4);
    }
    // X 轴标签
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      const xv = Math.round((count * i) / 4);
      ctx.fillText(xv.toLocaleString(), toX(xv), cssH - 12);
    }
    ctx.fillText('累加步数', padL + plotW / 2, cssH - 12 - 0); // 居中下方覆盖? keep simple

    const drawLine = (series, color, width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      let started = false;
      series.forEach((p) => {
        if (!isFinite(p.y)) { started = false; return; }
        const x = toX(p.x), y = Math.max(padT, Math.min(padT + plotH, toY(p.y)));
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };

    drawLine(fp32S, '#a78bfa', 2.5);     // 参考
    drawLine(bf16Vals, '#fbbf24', 2);    // bf16
    drawLine(fp16Vals, '#38bdf8', 2);    // fp16

    // FP16 若卡死(吞加), 标注
    const lastFp16 = fp16Vals[fp16Vals.length - 1];
    const lastFp32 = fp32S[fp32S.length - 1];
    if (lastFp16 && lastFp32 && isFinite(lastFp16.y)) {
      const stuckRatio = Math.abs(lastFp16.y - lastFp32.y) / (Math.abs(lastFp32.y) || 1);
      if (stuckRatio > 0.02) {
        ctx.fillStyle = '#38bdf8';
        ctx.font = 'bold 11px monospace';
        ctx.textAlign = 'right';
        const y = Math.max(padT + 10, Math.min(padT + plotH, toY(lastFp16.y)));
        ctx.fillText('FP16 提前停止增长（吞加）', cssW - padR - 4, y - 6);
      }
    }
  }

  $('#accRun').addEventListener('click', runAccum);
  $$('#sec-ulp .presets button').forEach((b) => {
    b.addEventListener('click', () => { ulpInput.value = b.dataset.ulp; updateUlp(b.dataset.ulp); });
  });
  ulpInput.addEventListener('input', () => updateUlp(ulpInput.value));

  /* ------------------------------------------------------------------ */
  /* 初始化                                                              */
  /* ------------------------------------------------------------------ */
  function init() {
    buildRangeAxis();
    placeBands();
    syncFromInput();   // 触发 encoder + range
    updateUlp(ulpInput.value);
    runAccum();

    // 窗口缩放时重绘画布
    let rt;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => { updateUlp(ulpInput.value); runAccum(); }, 200);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
