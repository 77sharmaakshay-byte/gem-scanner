/* Scan by Akshay -- Stocks to watch.
   Scanner har 1D/1W row ke saath r.wt bhejta hai: aakhri BAND HO CHUKI candle
   par HA close band ke bahar gaya, pichhli candle andar thi, aur usse pehle
   squeeze tha:  [dt, s, pago, rago, lvl, hac, band, brk]
     dt    candle ki tareekh YYYYMMDD (weekly mein hafte ka Monday)
     s     1 upper band ke upar, 2 lower band ke neeche
     pago  Price BB squeeze kitni candle pehle (0 = isi candle, -1 = nahi)
     rago  RSI BB squeeze kitni candle pehle
     lvl   HA high (sell mein low) -- yahi toote to entry
     hac/band  HA close aur jo band toda
     brk   chalti candle lvl paar kar chuki
   Weekly list hafta band hone par banti hai aur poore agle hafte wahi rehti
   hai; daily har din 3:35 ke baad, agle din ke liye. */
(function (global) {
  'use strict';

  var V = global.V;
  var esc = V.esc, num = V.num, sideTag = V.sideTag;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var SQ = [
    { id: 'any', name: 'Koi bhi ek' },
    { id: 'price', name: 'Price BB' },
    { id: 'rsi', name: 'RSI BB' },
    { id: 'both', name: 'Dono' }
  ];

  function dateOf(n) {
    var s = String(n);
    return new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
  }

  function dm(d) { return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()]; }

  // Weekly mein dt hafte ka Monday hai -- dikhate waqt Mon se Fri.
  function candleTxt(tf, n) {
    var d = dateOf(n);
    if (tf !== '1W') return dm(d);
    var f = new Date(d.getTime() + 4 * 86400000);
    return dm(d) + ' – ' + dm(f);
  }

  function sqOk(w, sq) {
    var p = w[2] >= 0, r = w[3] >= 0;
    return sq === 'price' ? p : sq === 'rsi' ? r : sq === 'both' ? (p && r) : (p || r);
  }

  function agoTxt(tf, k) {
    var unit = tf === '1W' ? 'hafte' : 'din';
    return k === 0 ? 'isi ' + (tf === '1W' ? 'hafte' : 'din') : k + ' ' + unit + ' pehle';
  }

  // Ek TF ki list: sirf sabse nayi band hui candle ki ghatnaein. Kisi stock
  // ka row purana reh gaya ho to uski purani ghatna list mein na ghuse.
  function rowsOf(st, tf) {
    var all = st.universe.filter(function (r) { return r.tf === tf && Array.isArray(r.wt) && r.wt.length >= 8; });
    var last = 0;
    all.forEach(function (r) { if (r.wt[0] > last) last = r.wt[0]; });
    return { dt: last, rows: all.filter(function (r) { return r.wt[0] === last; }) };
  }

  // Abhi ka bhav: sabse taaza row (15m) se, warna isi TF ka close.
  function nowPx(st, r) {
    var u = (st.uidx || {})[r.sym + '|15m'];
    return u && u.close != null ? u.close : r.close;
  }

  function counts(rows, w) {
    var c = { any: 0, price: 0, rsi: 0, both: 0, up: 0, dn: 0 };
    rows.forEach(function (r) {
      SQ.forEach(function (x) { if (sqOk(r.wt, x.id)) c[x.id]++; });
      if (sqOk(r.wt, w.sq)) c[r.wt[1] === 1 ? 'up' : 'dn']++;
    });
    return c;
  }

  function pick(rows, w) {
    return rows.filter(function (r) {
      if (!sqOk(r.wt, w.sq)) return false;
      if (w.side === 'up' && r.wt[1] !== 1) return false;
      if (w.side === 'dn' && r.wt[1] !== 2) return false;
      return true;
    }).sort(function (a, b) {
      // Dono squeeze wale pehle, phir jo level ke sabse paas.
      var da = (a.wt[2] >= 0 && a.wt[3] >= 0) ? 0 : 1, db = (b.wt[2] >= 0 && b.wt[3] >= 0) ? 0 : 1;
      if (da !== db) return da - db;
      return gap(a) - gap(b);
    });
  }

  function gap(r) {
    var px = r._px != null ? r._px : r.close;
    return px ? Math.abs(r.wt[4] - px) / px * 100 : 999;
  }

  function list(st, tf, rows) {
    if (!rows.length) {
      return '<p class="empty">Is chhanni par koi stock nahi. Squeeze mein "Koi bhi ek" chuno.</p>';
    }
    return rows.map(function (r) {
      var w = r.wt, up = w[1] === 1;
      var px = r._px;
      var tags = (w[2] >= 0 ? ' <span class="tag sqz">PRICE SQZ</span>' : '') +
        (w[3] >= 0 ? ' <span class="tag sqz">RSI SQZ</span>' : '');
      var sq = [];
      if (w[2] >= 0) sq.push('price squeeze ' + agoTxt(tf, w[2]));
      if (w[3] >= 0) sq.push('RSI squeeze ' + agoTxt(tf, w[3]));
      var meta = 'HA close ' + num(w[5]) + (up ? ' > upper BB ' : ' < lower BB ') + num(w[6]) + ' · ' + sq.join(', ');
      var crossed = up ? px >= w[4] : px <= w[4];
      var lv = (up ? 'high ' : 'low ') + num(w[4]);
      var sub, cls;
      if (w[7] || crossed) {
        sub = lv + ' toot gaya' + (crossed ? ' · abhi ' + num(px) : '');
        cls = ' ok' + (up ? '' : ' dn');
      } else {
        sub = lv + ' toote to entry · abhi ' + num(gap(r), 2) + '% door';
        cls = ' hold';
      }
      return '<a class="row" href="#/stock/' + esc(r.sym) + '/' + esc(tf) + '">' +
        '<span class="grow">' +
          '<span class="name">' + esc(r.sym) + ' ' + sideTag(up ? 'BUY' : 'SELL') + tags + '</span>' +
          '<span class="meta">' + esc(meta) + '</span>' +
          '<span class="meta' + cls + '">' + esc(sub) + '</span>' +
        '</span>' +
        '<span class="right"><span class="big num">' + num(px) + '</span>' +
        '<span class="tfpill">' + esc(tf) + '</span></span>' +
      '</a>';
    }).join('');
  }

  // ---------- 12M (saal ki candle) ----------
  // st.y12.rows: [sym, close, cur, prev]; cur/prev =
  //   [year, s, hac, band, phac, pband, clr, wmin, kmin, lvl, sq]
  //   sq 1 = asli squeeze (chaudai 65% se kam aur apne haal ke low ke paas)
  //   s 1 pehli baar upper ke upar, 2 lower ke neeche, 3 upper ke 3% andar
  //   wmin BB chaudai % (isi + pichhle 3 saal ka sabse kam), kmin BB/Keltner
  var M12 = [
    { id: 'w', name: 'Price BB squeeze', idx: 7, fmt: function (v) { return Math.round(v) + '%'; } },
    { id: 'r', name: 'RSI BB squeeze', idx: 11, fmt: function (v) { return v.toFixed(1); } }
  ];

  // 12M aur 6M ek hi dhaanche par: st.y12 (saal) ya st.y6 (Jan-Jun / Jul-Dec).
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function lbl6(v) {
    var y = Math.floor(v / 100), m = v % 100;
    return MON[m - 1] + '–' + MON[(m + 4) % 12] + ' ' + y;
  }
  var CUR = { six: false, tf: '12M' };
  function blk(st) {
    var six = st.wt.tf === '6M';
    CUR = { six: six, tf: six ? '6M' : '12M', d: six ? st.y6 : st.y12, cap: six ? 45 : 65 };
    return CUR;
  }

  function y12Pool(st) {
    var w = st.wt, at = w.yr === 'prev' ? 3 : 2;
    var d = blk(st).d;
    return ((d && d.rows) || []).map(function (r) {
      return r[at] ? { sym: r[0], close: r[1], e: r[at] } : null;
    }).filter(Boolean);
  }

  function y12Range(pool, m) {
    var vals = pool.map(function (x) { return x.e[m.idx]; }).filter(function (v) { return v != null; });
    var step = m.id === 'w' ? 1 : 0.1;
    if (!vals.length) return { lo: 0, hi: 1, step: step };
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step: step, has: true };
  }

  function y12Pick(st) {
    var w = st.wt;
    var m = M12.filter(function (x) { return x.id === w.m; })[0] || M12[0];
    var pool = y12Pool(st);
    var rg = y12Range(pool, m);
    var cut = w.cut == null || w.cut > rg.hi ? rg.hi : Math.max(rg.lo, w.cut);
    var sqOkY = function (x) { var v = x.e[m.idx]; return v != null && v <= cut + 1e-9; };
    var fresh = [], cut5 = [], near = [];
    pool.forEach(function (x) {
      if (!sqOkY(x)) return;
      // Asli squeeze: purani feed (e[10] nahi) par shart nahi lagti.
      if (m.id === 'w' && w.aq && x.e.length > 10 && !x.e[10]) return;
      var s = x.e[1];
      if (s === 3) { if (w.side !== 'dn') near.push(x); return; }
      if (w.side === 'up' && s !== 1) return;
      if (w.side === 'dn' && s !== 2) return;
      if (w.hi && !x.e[6]) cut5.push(x); else fresh.push(x);
    });
    var by = function (a, b) { return a.e[m.idx] - b.e[m.idx]; };
    fresh.sort(by); near.sort(function (a, b) { return (b.e[2] / b.e[3]) - (a.e[2] / a.e[3]); });
    return { m: m, rg: rg, cut: cut, pool: pool, fresh: fresh, cut5: cut5, near: near };
  }

  function y12Row(x, m, kind) {
    var e = x.e, up = e[1] !== 2;
    var meta = 'HA close ' + num(e[2]) + (e[1] === 2 ? ' < lower BB ' : (e[1] === 3 ? ' · upper BB ' : ' > upper BB ')) + num(e[3]) +
      (CUR.six ? ' · pichhli candle ' : ' · pichhla saal ') + num(e[4]) + ' / ' + num(e[5]);
    var sq = 'Price BB chaudai ' + M12[0].fmt(e[7]) + ' · ' + (e[11] == null ? 'RSI BB: data kam'
      : 'RSI BB chaudai ' + M12[1].fmt(e[11]) + (e[12] === 1 ? ' · RSI upper BB ke upar' : e[12] === 2 ? ' · RSI lower BB ke neeche' : ''));
    var sub, cls;
    if (kind === 'near') {
      sub = 'upper BB se ' + num((1 - e[2] / e[3]) * 100, 2) + '% neeche · ' + (CUR.six ? 'candle band hone' : '31 Dec') + ' tak paar kare to breakout';
      cls = ' hold';
    } else if (!e[6]) {
      sub = (CUR.six ? 'candle ka HA high pichhli candle ke HA high se neeche' : 'saal ka HA high pichhle saal ke HA high se neeche') + ' -- mother candle';
      cls = ' hold';
    } else {
      sub = (up ? 'HA high ' : 'HA low ') + num(e[9]) + (CUR.six ? ' · HA high pichhli candle se upar' : ' · HA high pichhle saal se upar');
      cls = ' ok' + (up ? '' : ' dn');
    }
    return '<a class="row" href="#/stock/' + esc(x.sym) + '/' + CUR.tf + '">' +
      '<span class="grow">' +
        '<span class="name">' + esc(x.sym) + ' ' + (kind === 'near' ? '<span class="tag sqz">PAAS</span>' : sideTag(up ? 'BUY' : 'SELL')) + '</span>' +
        '<span class="meta">' + esc(meta) + '</span>' +
        '<span class="meta">' + esc(sq) + '</span>' +
        '<span class="meta' + cls + '">' + esc(sub) + '</span>' +
      '</span>' +
      '<span class="right"><span class="big num">' + num(x.close) + '</span>' +
      '<span class="tfpill">' + CUR.tf + '</span></span>' +
    '</a>';
  }

  function y12Lists(st, r) {
    var html = '<div class="label">PEHLI BAAR BAND KE BAHAR CLOSE · ' + r.fresh.length + ' STOCK</div>' +
      '<div class="group" id="wt-fresh">' + (r.fresh.length ? r.fresh.map(function (x) { return y12Row(x, r.m, 'fresh'); }).join('')
        : '<p class="empty">' + (r.m.id === 'r' && !r.rg.has ? 'RSI BB squeeze ke liye ~32 candle ka data chahiye (RSI 12 + BB 20). ' +
            (CUR.six ? 'Is candle par kisi stock ka itna data nahi.' : 'Saal ki candle par NSE data 1996 se hai, yaani ~31 candle -- isliye 12M par RSI BB kisi stock ka nahi banta (TradingView par bhi nahi dikhega).')
          : st.wt.aq && r.m.id === 'w' ? 'Asli squeeze ke baad koi nahi. Itni badi candle par asli squeeze bahut kam hota hai -- "Sab" chuno to saare dikhenge.'
          : 'Is squeeze par koi nahi. Slider daayein khisakao.') + '</p>') + '</div>';
    if (r.cut5.length) {
      html += '<div class="label">' + (CUR.six ? 'PICHHLI CANDLE' : 'PICHHLE SAAL') + ' KE HIGH WALI SHART SE HATE · ' + r.cut5.length + '</div>' +
        '<div class="group">' + r.cut5.map(function (x) { return y12Row(x, r.m, 'cut'); }).join('') + '</div>';
    }
    if (r.near.length) {
      html += '<div class="label">UPPER BB KE 3% ANDAR · ' + r.near.length + '</div>' +
        '<div class="group">' + r.near.map(function (x) { return y12Row(x, r.m, 'near'); }).join('') + '</div>';
    }
    return html;
  }

  function view12(st, seg) {
    var w = st.wt;
    var html = '';
    var B = blk(st);
    if (!B.d || !B.d.rows) {
      return html + '<p class="empty">' + B.tf + ' list agle EOD scan (3:35 ke baad) mein aayegi.</p>';
    }
    var r = y12Pick(st);
    if (B.six) {
      html += '<div class="panel">' + V.stepHead(2, 'KAUN SI CANDLE', lbl6(w.yr === 'prev' ? B.d.prev : B.d.cur)) +
        seg('wt-yr', [{ id: 'cur', name: lbl6(B.d.cur) + ' · aakhri' }, { id: 'prev', name: lbl6(B.d.prev) + ' · usse pehle' }], w.yr) + '</div>';
    } else {
      var y = B.d.year;
      html += '<div class="panel">' + V.stepHead(2, 'KAUN SA SAAL', w.yr === 'prev' ? (y - 1) + ' · band' : y + ' · chalti') +
        seg('wt-yr', [{ id: 'cur', name: y + ' · 31 Dec ko band' }, { id: 'prev', name: (y - 1) + ' · band ho chuki' }], w.yr) + '</div>';
    }
    html += '<div class="panel">' + V.stepHead(3, 'SQUEEZE KITNA TIGHT', r.m.name) +
      seg('wt-m', M12.map(function (x) { return { id: x.id, name: x.name }; }), r.m.id) +
      (r.m.id === 'w' ? '<div class="chips" style="margin-top:8px">' +
        '<button class="chip act" type="button" data-act="wt-aq" data-v="1" aria-pressed="' + (w.aq === 1) + '">Sirf asli squeeze</button>' +
        '<button class="chip" type="button" data-act="wt-aq" data-v="0" aria-pressed="' + (w.aq === 0) + '">Sab (sirf slider)</button>' +
      '</div>' : '') +
      '<div class="panel-head" style="margin-top:12px"><label class="k" for="wt-range">ISSE KAM HO</label>' +
        '<span class="v num" id="wt-val">≤ ' + esc(r.m.fmt(r.cut)) + '</span></div>' +
      '<input id="wt-range" type="range" data-act="wt-range" min="' + r.rg.lo + '" max="' + r.rg.hi + '"' +
        ' step="' + r.rg.step + '" value="' + r.cut + '">' +
      '<div class="ends"><span>bayein · sirf sabse tight</span><span>daayein · squeeze ki shart nahi</span></div>' +
      '<p class="wt-note">' + (r.m.id === 'w'
        ? 'Price BB chaudai = upper aur lower BB ka antar, beech wali line ka %. Is candle ya pichhli 3 mein sabse kam wali li gayi. ' +
          '"Asli squeeze" = chaudai ' + B.cap + '% se kam aur apne haal ke sabse patle ke paas.'
        : 'RSI BB chaudai = RSI(12) par lagi BB(20) ka upper minus lower, RSI point mein. Is candle ya pichhli 3 mein sabse kam wali li gayi. ' +
          'Slider bayein = RSI band sabse simti hui.') + '</p>' +
    '</div>';
    html += '<div class="panel">' + V.stepHead(4, 'TARAF AUR HIGH', '') +
      '<div class="chips">' +
        ['*', 'up', 'dn'].map(function (v) {
          return '<button class="chip" type="button" data-act="wt-side" data-v="' + v + '" aria-pressed="' + (w.side === v) + '">' +
            (v === '*' ? 'Dono' : v === 'up' ? 'Upper BB ke upar' : 'Lower BB ke neeche') + '</button>';
        }).join('') +
      '</div><div class="chips" style="margin-top:8px">' +
        '<button class="chip act" type="button" data-act="wt-hi" data-v="1" aria-pressed="' + (w.hi === 1) + '">High ' + (B.six ? 'pichhli candle' : 'pichhle saal') + ' se upar</button>' +
        '<button class="chip" type="button" data-act="wt-hi" data-v="0" aria-pressed="' + (w.hi === 0) + '">High ki shart nahi</button>' +
      '</div></div>';
    html += '<div id="wt-lists">' + y12Lists(st, r) + '</div>' +
      '<p class="wt-note" style="padding:10px 16px">' + B.d.seen + ' stock jaanche -- jinke paas ' + (B.six ? '10½' : '21') + ' saal ka data hai (Yahoo par NSE 1996 se). ' +
      'Candle khuli ho to band hone tak list badal sakti hai.</p><div class="spacer"></div>';
    return html;
  }

  function watchPatch(st) {
    var r = y12Pick(st);
    var v = document.getElementById('wt-val');
    if (v) v.textContent = '≤ ' + r.m.fmt(r.cut);
    var l = document.getElementById('wt-lists');
    if (l) l.innerHTML = y12Lists(st, r);
  }

  function viewWatch(st) {
    var w = st.wt;
    if (w.tf === '12M' || w.tf === '6M') return viewTop(st, w.tf);
    var tf = w.tf === '1D' ? '1D' : '1W';
    var got = rowsOf(st, tf);
    got.rows.forEach(function (r) { r._px = nowPx(st, r); });
    var c = counts(got.rows, w);
    var rows = pick(got.rows, w);
    var other = rowsOf(st, tf === '1W' ? '1D' : '1W');

    var seg = function (act, items, chosen) {
      return '<div class="seg">' + items.map(function (x) {
        return '<button type="button" data-act="' + act + '" data-v="' + x.id + '"' +
          ' aria-pressed="' + (x.id === chosen) + '">' + esc(x.name) + '</button>';
      }).join('') + '</div>';
    };
    var chip = function (act, v, on, text, n, cls) {
      return '<button class="chip' + (cls || '') + '" type="button" data-act="' + act + '" data-v="' + v + '"' +
        ' aria-pressed="' + on + '">' + esc(text) +
        (n == null ? '' : ' <span class="c num">' + n + '</span>') + '</button>';
    };

    var html = head(st, tf, tf === '1W' ? c.any : countAny(other.rows), tf === '1D' ? c.any : countAny(other.rows));

    html += '<div class="panel">' + V.stepHead(2, 'KAUN SA SQUEEZE THA', (SQ.filter(function (x) { return x.id === w.sq; })[0] || SQ[0]).name) +
      '<div class="chips scroll inpanel">' + SQ.map(function (x) {
        return chip('wt-sq', x.id, x.id === w.sq, x.name, c[x.id], x.id === 'any' ? ' go' : '');
      }).join('') + '</div></div>';

    html += '<div class="panel">' + V.stepHead(3, 'TARAF', w.side === 'up' ? 'upar' : w.side === 'dn' ? 'neeche' : 'dono') +
      '<div class="chips">' +
        chip('wt-side', '*', w.side === '*', 'Dono', null, ' go') +
        chip('wt-side', 'up', w.side === 'up', 'Upper BB ke upar', c.up, ' act') +
        chip('wt-side', 'dn', w.side === 'dn', 'Lower BB ke neeche', c.dn, ' dn') +
      '</div></div>';

    html += '<div class="label">' + (got.dt
        ? esc((tf === '1W' ? 'HAFTA ' : 'DIN ') + candleTxt(tf, got.dt).toUpperCase() + ' KI CLOSING · ' + rows.length + ' STOCK')
        : 'LIST') + '</div>';
    html += '<div class="group">' + (got.dt ? list(st, tf, rows)
      : '<p class="empty">' + (tf === '1W' ? 'Weekly' : 'Daily') + ' list agle EOD scan (3:35 ke baad) mein aayegi.</p>') +
      '</div><div class="spacer"></div>';
    return html;
  }

  function seg(act, items, chosen) {
    return '<div class="seg">' + items.map(function (x) {
      return '<button type="button" data-act="' + act + '" data-v="' + x.id + '"' +
        ' aria-pressed="' + (x.id === chosen) + '">' + esc(x.name) + '</button>';
    }).join('') + '</div>';
  }

  function y12Count(st, d) {
    d = d === undefined ? st.y12 : d;
    if (!d || !d.rows) return 0;
    return d.rows.filter(function (r) { return r[2] && (r[2][1] === 1 || r[2][1] === 2) && r[2][6]; }).length;
  }

  function head(st, tf, nW, nD) {
    var html = '<p class="lede">Squeeze ke baad jinhone <b>band ke bahar HA close</b> diya, jabki pichhli ' +
      'candle andar thi. Weekly list hafta band hone par banti hai aur poore agle hafte yahi rehti hai; ' +
      'daily har din 3:35 ke baad; 6M aur 12M ki candle bhi har shaam taaza.</p>';
    var sub = tf === '1W' ? 'agle hafte ke liye' : tf === '1D' ? 'agle din ke liye' : tf === '6M' ? '6 mahine ki candle' : 'saal ki candle';
    return html + '<div class="panel">' + V.stepHead(1, 'KAUN SI LIST', sub) +
      seg('wt-tf', [
        { id: '1W', name: 'Weekly · ' + nW },
        { id: '1D', name: 'Daily · ' + nD },
        { id: '6M', name: '6M · ' + y12Count(st, st.y6) },
        { id: '12M', name: '12M · ' + y12Count(st) }
      ], tf) + '</div>';
  }

  function viewTop(st, tf) {
    var nW = countAny(rowsOf(st, '1W').rows), nD = countAny(rowsOf(st, '1D').rows);
    return head(st, tf || '12M', nW, nD) + view12(st, seg);
  }

  function countAny(rows) {
    return rows.filter(function (r) { return sqOk(r.wt, 'any'); }).length;
  }

  // Home ka card: dono list ek nazar mein.
  function homeCard(st) {
    var wk = rowsOf(st, '1W'), dy = rowsOf(st, '1D');
    var n12 = y12Count(st);
    if (!wk.dt && !dy.dt && !n12) return '';
    var names = function (g) {
      return g.rows.slice(0, 4).map(function (r) { return r.sym; }).join(', ') + (g.rows.length > 4 ? '…' : '');
    };
    return '<a class="watchcard" href="#/watch">' +
      '<div class="wc-h"><span class="wc-k">STOCKS TO WATCH</span><span class="wc-go">dekho ›</span></div>' +
      (wk.dt ? '<div class="wc-r"><b class="num">' + wk.rows.length + '</b><span><em>Weekly · agle hafte</em>' +
        esc(names(wk)) + '</span></div>' : '') +
      (dy.dt ? '<div class="wc-r"><b class="num">' + dy.rows.length + '</b><span><em>Daily · ' +
        esc(candleTxt('1D', dy.dt)) + ' ke baad</em>' + esc(names(dy)) + '</span></div>' : '') +
      (n12 ? '<div class="wc-r"><b class="num">' + n12 + '</b><span><em>12M · saal ki candle</em>' +
        esc(st.y12.rows.filter(function (r) { return r[2] && r[2][1] !== 3 && r[2][6]; }).map(function (r) { return r[0]; }).join(', ')) +
        '</span></div>' : '') +
    '</a>';
  }

  V.watch = viewWatch;
  V.watchPatch = watchPatch;
  V.watchCard = homeCard;
})(window);
