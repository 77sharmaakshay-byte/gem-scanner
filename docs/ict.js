/* Scan by Akshay -- ICT tab.
   Scanner (ict_setups.py) feed.ict bhejta hai: daily (1D) candle par ICT ke
   teen BUY setup, har ek ke saath entry, stop, target aur haal.
     cols: sym, kind, sig, entry, stop, target, state, left, fdt, fpx, held,
           xdt, xpx, pnl, why, close, risk
     kind  M22 = 2022 model, FVG = fair value gap, OB = order block
     state 0 order lagana hai, 1 trade chal raha, 2 band
   List sirf BAND ho chuki daily candle se banti hai -- din mein nahi badalti. */
(function (global) {
  'use strict';

  var V = global.V;
  var esc = V.esc, num = V.num;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var KINDS = [
    { id: '*', name: 'Sab' },
    { id: 'M22', name: '2022 model', tag: '2022 MODEL', valid: 5, maxb: 10 },
    { id: 'FVG', name: 'FVG', tag: 'FVG', valid: 5, maxb: 5 },
    { id: 'OB', name: 'Order block', tag: 'ORDER BLOCK', valid: 10, maxb: 5 }
  ];
  var BY = {};
  KINDS.forEach(function (k) { BY[k.id] = k; });

  function dm(n) {
    if (!n) return '';
    var s = String(n);
    return (+s.slice(6, 8)) + ' ' + MONTHS[+s.slice(4, 6) - 1];
  }

  function rowsOf(st) {
    var f = st.ict;
    if (!f || !Array.isArray(f.rows)) return [];
    return f.rows.map(function (row) {
      var o = {};
      f.cols.forEach(function (c, i) { o[c] = row[i]; });
      var u = (st.uidx || {})[o.sym + '|15m'];
      o.px = u && u.close != null ? u.close : o.close;
      return o;
    });
  }

  function pct(a, b) { return b ? (a - b) / b * 100 : 0; }
  function sgn(x) { return (x >= 0 ? '+' : '') + num(x, 2) + '%'; }
  function din(n) { return n + ' trading din'; }

  function levels(r, entryLbl, entryVal) {
    return '<span class="lv">' +
      '<span><i>' + entryLbl + '</i><b class="num">' + num(entryVal) + '</b></span>' +
      '<span><i>STOP</i><b class="num' + (r.stop == null ? ' no' : ' dn') + '">' + (r.stop == null ? 'nahi' : num(r.stop)) + '</b></span>' +
      '<span><i>TARGET</i><b class="num up">' + num(r.target) + '</b></span>' +
    '</span>';
  }

  function card(r) {
    var k = BY[r.kind] || BY.M22;
    var tags = '<span class="tag buy">BUY</span> <span class="tag sqz">' + k.tag + '</span>';
    var body = '', right = '';
    if (r.state === 0) {
      if (r.left === k.valid) tags += ' <span class="tag act">NAYA</span>';
      var away = pct(r.px, r.entry);
      body =
        '<span class="meta hold">Limit BUY order ' + num(r.entry) + ' par · agle ' + din(r.left) + ' tak valid</span>' +
        levels(r, 'ENTRY (LIMIT)', r.entry) +
        '<span class="meta">Abhi ' + num(r.px) + (away > 0 ? ' · entry ' + num(away, 1) + '% neeche'
          : ' · aaj bhaav entry tak aa gaya; order laga tha to bhar gaya hoga, shaam ke scan mein pakka hoga') + '</span>' +
        '<span class="meta">Bharne ke baad: ' + exitTxt(r, k, k.maxb) + '</span>' +
        '<span class="meta dim">Signal ' + dm(r.sig) + ' ki candle par' + (r.stop != null ? ' · jokhim ' + num(r.risk, 1) + '%' : '') + '</span>';
      right = '<span class="small">order</span>';
    } else if (r.state === 1) {
      var live = pct(r.px, r.fpx);
      body =
        '<span class="meta ok">Bhara ' + dm(r.fdt) + ' ko ' + num(r.fpx) + ' par · din ' + r.held + '/' + k.maxb + '</span>' +
        levels(r, 'BHARA', r.fpx) +
        '<span class="meta">Exit: ' + exitTxt(r, k, r.left) + '</span>';
      right = '<span class="small ' + (live >= 0 ? 'up' : 'dn') + '">' + sgn(live) + '</span>';
    } else {
      var why = r.why === 'T' ? 'target laga' : r.why === 'S' ? 'stop laga' : 'samay poora, close par nikle';
      body =
        '<span class="meta' + (r.pnl >= 0 ? ' ok' : ' ok dn') + '">' + sgn(r.pnl) + ' · ' + why + ' (' + dm(r.xdt) + ')</span>' +
        '<span class="meta">Bhara ' + dm(r.fdt) + ' ko ' + num(r.fpx) + ' · nikle ' + num(r.xpx) + ' · ' + r.held + ' din</span>';
      right = '<span class="small">band</span>';
    }
    return '<a class="row ict" href="#/stock/' + esc(r.sym) + '/1D">' +
      '<span class="grow"><span class="name">' + esc(r.sym) + ' ' + tags + '</span>' + body + '</span>' +
      '<span class="right"><span class="big num">' + num(r.px) + '</span>' + right +
      '<span class="tfpill">1D</span></span></a>';
  }

  function exitTxt(r, k, left) {
    var t = 'target ' + num(r.target) + ' par becho';
    if (r.stop != null) t += ', ya stop ' + num(r.stop) + ' par';
    if (r.state === 1) {
      t += left > 0 ? ', warna ' + din(left) + ' baad close par' : ', warna aaj close par';
    } else {
      t += ', warna ' + k.maxb + 'vi candle ke close par';
    }
    return t;
  }

  function group(title, rows, empty) {
    return '<div class="label">' + title + ' · ' + rows.length + '</div>' +
      '<div class="group">' + (rows.length ? rows.map(card).join('') : '<p class="empty">' + empty + '</p>') + '</div>';
  }

  var RULES =
    '<details class="panel ict-how"><summary>Niyam: entry, stop, exit aur kab karna hai</summary>' +
    '<p><b>Timeframe:</b> 1D (daily candle). Sirf BUY. Sell side backtest mein fail hua, isliye yahan nahi hai.</p>' +
    '<p><b>Kab karna hai:</b> list har din 3:35 PM ke baad banti hai, band ho chuki candle se. Shaam ko dekho, ' +
      'agle din subah bazaar khulne se pehle limit order (GTT) lagao. Order jitne din valid likha hai utne din rakho, phir hata do.</p>' +
    '<p><b>2022 model:</b> 20 din ka low toot kar usi din wapas upar band hua, 2–6 din baad bhaav pichhle high ke upar band hua aur gap chhoda. ' +
      'Entry = gap ka upari kinara. Stop = sweep ka low. Target = jitna stop door, utna upar (1R). 10 candle mein kuch na ho to close par niklo. Order 5 din valid.</p>' +
    '<p><b>FVG:</b> tez hari candle ke baad gap, stock 200 SMA ke upar. Entry = gap ka beech. Stop nahi. ' +
      'Exit = +1 ATR ka target, warna 5vi candle ke close par. Order 5 din valid.</p>' +
    '<p><b>Order block:</b> 20 din ka high zor se toota, stock 200 SMA ke upar. Entry = usse pehle ki aakhri laal candle ka open. Stop nahi. ' +
      'Exit = +1 ATR ka target, warna 5vi candle ke close par. Order 10 din valid.</p>' +
    '<p><b>Dhyan:</b> jis din order bhare, us din target mat gino; target agle din se. FVG aur order block mein stop nahi hai, ' +
      'to 5 din ka niyam hi bachaav hai -- use mat todo.</p>' +
    '<p><b>Backtest (217 F&O stock, 2023–26, kharcha kaat kar):</b> 2022 model lagbhag +0.5% per trade, 54% jeet, stop median 7%; ' +
      'FVG aur order block lagbhag +0.45%, 65% jeet, sabse bura trade −20 se −25%. Kinara patla hai aur 2023 ke baad ghat raha hai. ' +
      'Ye backtest ka nateeja hai, salah ya guarantee nahi.</p>' +
    '</details>';

  function view(st) {
    var f = st.ict;
    var c = st.ic;
    var html = '<p class="lede"><b>ICT setup · 1D · sirf BUY.</b> Har card par entry, stop aur target likha hai.</p>';
    if (!f || !Array.isArray(f.rows)) {
      return html + RULES + '<div class="group"><p class="empty">Pehli list agle EOD scan (3:35 PM) ke baad aayegi.</p></div><div class="spacer"></div>';
    }
    var all = rowsOf(st);
    var cnt = { '*': all.length };
    all.forEach(function (r) { cnt[r.kind] = (cnt[r.kind] || 0) + 1; });
    html += '<div class="chips scroll">' + KINDS.map(function (k) {
      return '<button type="button" class="chip" data-act="ic-kind" data-v="' + k.id + '" aria-pressed="' + (c.kind === k.id) + '">' +
        esc(k.name) + ' <span class="c">' + (cnt[k.id] || 0) + '</span></button>';
    }).join('') + '</div>';
    html += RULES;

    var rows = all.filter(function (r) { return c.kind === '*' || r.kind === c.kind; });
    function near(a, b) { return Math.abs(pct(a.px, a.entry)) - Math.abs(pct(b.px, b.entry)); }
    var todo = rows.filter(function (r) { return r.state === 0; }).sort(near);
    var open = rows.filter(function (r) { return r.state === 1; }).sort(function (a, b) { return a.left - b.left; });
    var done = rows.filter(function (r) { return r.state === 2; }).sort(function (a, b) { return b.xdt - a.xdt; });

    html += group('ORDER LAGAO', todo, 'Abhi koi naya order nahi.');
    html += group('TRADE CHAL RAHA', open, 'Koi trade khula nahi.');
    html += group('HAAL MEIN BAND', done, 'Pichhle 5 din mein koi trade band nahi hua.');
    html += '<p class="wt-note" style="padding:12px 16px 0">' + esc(dm(String(f.day).replace(/-/g, ''))) + ' ki band candle tak · ' +
      (f.seen || 0) + ' stock dekhe. "Abhi" ka bhaav 15 minute ke scan se hai. "Order lagao" mein jo entry ke sabse paas hai wo upar.</p>' +
      '<div class="spacer"></div>';
    return html;
  }

  V.ict = view;
})(window);
