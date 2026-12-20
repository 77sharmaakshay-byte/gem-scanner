/* Scan by Akshay -- Scan tab (sada, ek screen).
   1 timeframe  2 Buy/Sell  3 HA close kahan (upper/middle BB, ya shart nahi)
   4 Price BB ya RSI BB, uska squeeze slider.
   Price BB: HA close wali shart + "RSI bhi upper BB ke upar" chhanni (rb).
   RSI BB: sada -- RSI upper BB ke upar / lower BB ke neeche cross (rb).
   Purana "Dono" hata -- uski jagah Price BB ke andar RSI wali chhanni. Slider wahi "sabse tight N" jo Squeeze tab mein hai, chaar
   paimano mein se kisi par. Ranking poore timeframe mein hoti hai, phir
   Buy/Sell aur HA wali chhanni lagti hai. */
(function (global) {
  'use strict';

  var V = global.V;
  var esc = V.esc, num = V.num, SCALES = V.SCALES;

  var SIDES = [{ id: 'buy', name: 'Buy' }, { id: 'sell', name: 'Sell' }];
  var HA = {
    buy: [{ id: 'upper', name: 'Upper BB ke upar' }, { id: 'mid', name: 'Middle BB ke upar' }, { id: 'none', name: 'Shart nahi' }],
    sell: [{ id: 'upper', name: 'Lower BB ke neeche' }, { id: 'mid', name: 'Middle BB ke neeche' }, { id: 'none', name: 'Shart nahi' }]
  };
  var SQ = [{ id: 'price', name: 'Price BB' }, { id: 'rsi', name: 'RSI BB' }];
  // Price BB ke saath RSI: sab, ya sirf jinka RSI bhi band ke bahar.
  var RX = {
    buy: [{ id: 'all', name: 'Shart nahi' }, { id: 'out', name: 'RSI bhi upper BB ke upar' }],
    sell: [{ id: 'all', name: 'Shart nahi' }, { id: 'out', name: 'RSI bhi lower BB ke neeche' }]
  };
  // RSI BB: isi candle cross kiya, ya band ke bahar hai (kabhi bhi gaya ho).
  var RC = {
    buy: [{ id: 'cross', name: 'Isi candle upper BB cross' }, { id: 'out', name: 'Upper BB ke upar hai' }],
    sell: [{ id: 'cross', name: 'Isi candle lower BB cross' }, { id: 'out', name: 'Lower BB ke neeche hai' }]
  };

  // rb = [haalat 1 upar/2 neeche/0 andar, rsi, upper, lower, pichhli haalat]
  function rsiOut(r, side) {
    return Array.isArray(r.rb) && r.rb[0] === (side === 'buy' ? 1 : 2);
  }
  function rsiCross(r, side) {
    return rsiOut(r, side) && r.rb[4] != null && r.rb[4] !== r.rb[0];
  }

  // Scanner ka m4: isi aur pichhli 3 candle mein sabse kam -- kram
  // gem_scanner.SCAN_MIN4_FIELDS jaisa. Breakout candle par band khul jaati
  // hai, isliye slider "abhi" ki jagah haal ke sabse tight par chalta hai.
  var M4 = ['rsiw', 'prw', 'rratio', 'pratio', 'rratio2', 'pratio2', 'rpctl', 'ppctl'];

  function shadow(st, tf) {
    var cache = st._scShadow;
    if (cache && cache.u === st.universe && cache.tf === tf) return cache.rows;
    var rows = st.universe.filter(function (r) { return r.tf === tf; }).map(function (r) {
      var o = {};
      for (var k in r) o[k] = r[k];
      if (Array.isArray(r.m4)) M4.forEach(function (f, i) { o[f] = r.m4[i]; });
      o._src = r;
      return o;
    });
    st._scShadow = { u: st.universe, tf: tf, rows: rows };
    return rows;
  }

  function bandsOf(sq) { return [sq === 'rsi' ? 'rsi' : 'price']; }

  function seg(act, items, chosen) {
    return '<div class="seg">' + items.map(function (x) {
      return '<button type="button" data-act="' + act + '" data-v="' + x.id + '"' +
        ' aria-pressed="' + (x.id === chosen) + '">' + esc(x.name) + '</button>';
    }).join('') + '</div>';
  }

  function chip(act, v, on, text, extra) {
    return '<button class="chip" type="button" data-act="' + act + '" data-v="' + esc(v) + '"' +
      (extra || '') + ' aria-pressed="' + on + '">' + esc(text) + '</button>';
  }

  // Ek band ki ranking: poore TF mein sabse tight se. top null = sab.
  function rank(st, band) {
    var c = st.sc, cfg = c[band];
    var fake = { universe: shadow(st, c.tf) };
    var all = V.funnelRows(fake, { tf: c.tf, band: band, view: 'tight', scale: cfg.scale, top: 1e9 });
    var max = all.rows.length;
    var top = cfg.top == null ? max : Math.max(1, Math.min(cfg.top, max));
    var rows = all.rows.slice(0, top);
    var pos = {};
    all.rows.forEach(function (r, i) { pos[r.sym] = i + 1; });
    var cut = null;
    if (rows.length && cfg.scale !== 'best') {
      var part = V.funnelRows(fake, { tf: c.tf, band: band, view: 'tight', scale: cfg.scale, top: top });
      cut = part.cut;
    }
    var set = {};
    rows.forEach(function (r) { set[r.sym] = 1; });
    return { max: max, top: top, set: set, pos: pos, cut: cut, scale: all.scale };
  }

  function haOk(r, side, ha) {
    if (ha === 'none') return true;
    if (side === 'buy') return ha === 'upper' ? r.hab === 1 : r.ham === 1;
    return ha === 'upper' ? r.hbl === 1 : r.ham === 2;
  }

  // HA close band ke bahar kitni candle pehle toda -- ev mein k bit 4/8.
  function brokeAgo(r, side) {
    var bit = side === 'buy' ? 4 : 8, best = null;
    (r.ev || []).forEach(function (e) {
      if ((e[2] & bit) && (best == null || e[1] < best)) best = e[1];
    });
    return best;
  }

  function run(st) {
    var c = st.sc;
    var ranks = {};
    bandsOf(c.sq).forEach(function (b) { ranks[b] = rank(st, b); });
    var pool = shadow(st, c.tf);
    var isRsi = c.sq === 'rsi';
    var haMissing = !isRsi && c.ha === 'mid' && pool.length && pool.every(function (r) { return r.ham == null; });
    var m4Missing = pool.length && pool.every(function (r) { return !Array.isArray(r.m4); });
    var rbMissing = pool.length && pool.every(function (r) { return !Array.isArray(r.rb); });
    var rows = pool.filter(function (r) {
      if (isRsi) {
        if (!(c.rc === 'out' ? rsiOut(r, c.side) : rsiCross(r, c.side))) return false;
      } else {
        if (!haOk(r, c.side, c.ha)) return false;
        if (c.rx === 'out' && !rsiOut(r, c.side)) return false;
      }
      return bandsOf(c.sq).every(function (b) { return ranks[b].set[r.sym]; });
    });
    var key = bandsOf(c.sq)[0];
    rows.sort(function (a, b) {
      var s = 0;
      bandsOf(c.sq).forEach(function (bd) { s += (ranks[bd].pos[a.sym] || 1e6) - (ranks[bd].pos[b.sym] || 1e6); });
      return s || ((ranks[key].pos[a.sym] || 0) - (ranks[key].pos[b.sym] || 0));
    });
    return { rows: rows, pool: pool.length, ranks: ranks, haMissing: haMissing, m4Missing: m4Missing, rbMissing: rbMissing };
  }

  function sliderTxt(band, rk) {
    var t = 'sabse tight ' + rk.top + ' / ' + rk.max;
    if (rk.cut != null) t += ' · ≤ ' + V.cutText(band, rk.cut, rk.scale);
    return t;
  }

  function measure(r, band) {
    var b = band === 'price';
    var bits = [];
    var w = b ? r.prw : r.rsiw;
    if (w != null) bits.push((b ? 'Price' : 'RSI') + ' band (4 candle mein sabse patli) ' + num(w, 2) + (b ? '%' : ' pts'));
    var rel = b ? r.pratio : r.rratio;
    if (rel != null) bits.push(num(rel, 2) + 'x low se');
    var pc = b ? r.ppctl : r.rpctl;
    if (pc != null) bits.push(num(pc, 0) + ' pctl');
    return bits.join(' · ');
  }

  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function ymd(n) {
    var t = String(n);
    return (+t.slice(6, 8)) + ' ' + MON[+t.slice(4, 6) - 1];
  }

  // Candle kab band hogi -- row ke ts (candle ki shuruaat) se.
  function closesAt(r) {
    var d = new Date(String(r.ts).slice(0, 10) + 'T00:00:00');
    if (isNaN(d)) return '';
    if (r.tf === '1M') {
      var e = new Date(d.getFullYear(), d.getMonth() + 1, 0);
      return e.getDate() + ' ' + MON[e.getMonth()];
    }
    if (r.tf === '6M' || r.tf === '12M') {
      var e6 = new Date(d.getFullYear(), d.getMonth() + (r.tf === '6M' ? 6 : 12), 0);
      return e6.getDate() + ' ' + MON[e6.getMonth()] + (r.tf === '12M' ? ' ' + e6.getFullYear() : '');
    }
    var wk = { '1W': 4, '2W': 11, '3W': 18 }[r.tf];
    if (wk != null) {
      var f = new Date(d.getTime() + wk * 86400000);
      return f.getDate() + ' ' + MON[f.getMonth()];
    }
    if (r.tf === '1D') return 'aaj 3:30';
    return '';
  }

  // [run, ph, pl, hi_toda, lo_toda] + pd [up, dn] -- chalti/band candle aur
  // pichhli candle ka high/low kab toda.
  function candleLines(r, buy) {
    var pc = Array.isArray(r.pc) ? r.pc : null;
    if (!pc) return '';
    var out = '';
    var at = closesAt(r);
    out += pc[0]
      ? '<span class="meta hold">Candle abhi chal rahi · closing ' + (at ? at + ' ko' : 'baaki') + '</span>'
      : '<span class="meta">Candle band ho chuki</span>';
    var lvl = buy ? pc[1] : pc[2];
    var hit = buy ? pc[3] : pc[4];
    var day = Array.isArray(r.pd) ? r.pd[buy ? 0 : 1] : 0;
    if (lvl != null) {
      out += hit
        ? '<span class="meta ' + (buy ? 'ok' : 'ok dn') + '">Pichhli candle ka ' + (buy ? 'high ' : 'low ') + num(lvl) + ' toda' +
            (day ? ' · ' + ymd(day) + ' ko' : '') + '</span>'
        : '<span class="meta">Pichhli candle ka ' + (buy ? 'high ' : 'low ') + num(lvl) + ' abhi nahi toda</span>';
    }
    return out;
  }

  function list(st, res) {
    var c = st.sc;
    if (res.rbMissing && (c.sq === 'rsi' || c.rx === 'out')) {
      return '<p class="empty">RSI band wali jaankari is timeframe ke agle scan ke saath aayegi.</p>';
    }
    if (res.haMissing) {
      return '<p class="empty">Middle BB wali jaankari is timeframe ke agle scan ke saath aayegi.</p>';
    }
    if (!res.rows.length) {
      return '<p class="empty">' + (res.pool ? 'Koi stock nahi. Slider daayein khisakao ya HA shart dheeli karo.'
        : c.tf + ' ka data abhi feed mein nahi.') + '</p>';
    }
    var buy = c.side === 'buy';
    return res.rows.map(function (r) {
      var out = rsiOut(r, c.side);
      var tags = (r.psq ? ' <span class="tag sqz">PRICE SQZ</span>' : '') + (r.rsq ? ' <span class="tag sqz">RSI SQZ</span>' : '') +
        (out ? ' <span class="tag ' + (buy ? 'buy' : 'sell') + '">RSI BHI ' + (buy ? 'UPAR' : 'NEECHE') + '</span>' : '');
      var rb = Array.isArray(r.rb) ? r.rb : null;
      var rsiLine = rb ? ('RSI ' + num(rb[1], 1) + ' · band ' + num(rb[3], 1) + '–' + num(rb[2], 1) +
        (out ? (rsiCross(r, c.side) ? ' · isi candle ' + (buy ? 'upper' : 'lower') + ' BB cross kiya' : ' · pehle se ' + (buy ? 'upar' : 'neeche'))
             : ' · band ke andar')) : '';
      var ha = r.hab ? 'HA close upper BB ke upar' : r.hbl ? 'HA close lower BB ke neeche'
        : r.ham === 1 ? 'HA close middle BB ke upar' : r.ham === 2 ? 'HA close middle BB ke neeche' : '';
      var ago = brokeAgo(r, c.side);
      var sub = ago == null ? '' : (ago === 0 ? 'band isi candle par toda' : 'band ' + ago + ' candle pehle toda');
      var lines = bandsOf(c.sq).map(function (b) {
        return '<span class="meta">' + esc(measure(r, b)) + '</span>';
      }).join('');
      return '<a class="row" href="#/stock/' + esc(r.sym) + '/' + esc(r.tf) + '">' +
        '<span class="grow">' +
          '<span class="name">' + esc(r.sym) + ' ' + V.sideTag(buy ? 'BUY' : 'SELL') + tags + '</span>' +
          (ha ? '<span class="meta">' + esc(ha) + '</span>' : '') +
          (rsiLine ? '<span class="meta' + (out ? ' ok' + (buy ? '' : ' dn') : '') + '">' + esc(rsiLine) + '</span>' : '') + lines +
          (sub ? '<span class="meta">' + esc(sub) + '</span>' : '') +
          candleLines(r, buy) +
        '</span>' +
        '<span class="right"><span class="big num">' + num(r.close) + '</span>' +
        '<span class="tfpill">' + esc(r.tf) + '</span></span>' +
      '</a>';
    }).join('');
  }

  function view(st) {
    var c = st.sc;
    var tfs = (st.univTfs && st.univTfs.length) ? st.univTfs : st.feedTfs;
    var res = run(st);
    var html = '';

    html += '<div class="panel">' + V.stepHead(1, 'TIMEFRAME', c.tf) +
      '<div class="chips scroll inpanel">' + tfs.map(function (tf) {
        return chip('sc-tf', tf, tf === c.tf, tf);
      }).join('') + '</div></div>';

    html += '<div class="panel">' + V.stepHead(2, 'BUY YA SELL', c.side === 'buy' ? 'Buy' : 'Sell') +
      seg('sc-side', SIDES, c.side) + '</div>';

    var isRsi = c.sq === 'rsi';
    function pick(items, id) { return (items.filter(function (x) { return x.id === id; })[0] || items[0]); }

    html += '<div class="panel">' + V.stepHead(3, 'KAUNSI BAND', pick(SQ, c.sq).name) +
      seg('sc-sq', SQ, isRsi ? 'rsi' : 'price') + '</div>';

    if (isRsi) {
      html += '<div class="panel">' + V.stepHead(4, 'RSI KI BAND', pick(RC[c.side], c.rc).name) +
        seg('sc-rc', RC[c.side], pick(RC[c.side], c.rc).id) + '</div>';
    } else {
      var haItems = HA[c.side];
      html += '<div class="panel">' + V.stepHead(4, 'HEIKIN ASHI CLOSE', pick(haItems, c.ha).name) +
        seg('sc-ha', haItems, c.ha) + '</div>';
      html += '<div class="panel">' + V.stepHead(5, 'RSI BHI?', pick(RX[c.side], c.rx).name) +
        seg('sc-rx', RX[c.side], pick(RX[c.side], c.rx).id) + '</div>';
    }

    html += '<div class="panel">' + V.stepHead(isRsi ? 5 : 6, 'SQUEEZE', isRsi ? 'RSI BB' : 'Price BB');
    bandsOf(c.sq).forEach(function (b) {
      var rk = res.ranks[b], cfg = c[b];
      html += '<div class="sc-slider">' +
        '<div class="panel-head"><span class="k">' + (b === 'price' ? 'PRICE BB' : 'RSI BB') + ' · PAIMANA</span></div>' +
        '<div class="chips scroll inpanel">' + SCALES.map(function (x) {
          return chip('sc-scale', x.id, x.id === cfg.scale, x.name, ' data-b="' + b + '"');
        }).join('') + '</div>' +
        '<div class="panel-head" style="margin-top:10px"><label class="k" for="sc-r-' + b + '">KITNA TIGHT</label>' +
          '<span class="v num" id="sc-v-' + b + '">' + esc(sliderTxt(b, rk)) + '</span></div>' +
        '<input id="sc-r-' + b + '" type="range" data-act="sc-range" data-b="' + b + '" min="1" max="' + Math.max(1, rk.max) + '"' +
          ' step="1" value="' + rk.top + '">' +
        '<div class="ends"><span>bayein · sirf sabse tight</span><span>daayein · sab ' + rk.max + '</span></div>' +
      '</div>';
    });
    html += '</div>';

    html += '<div class="label" id="sc-count">NATEEJA · ' + res.rows.length + ' STOCK</div>' +
      '<div class="group" id="sc-list">' + list(st, res) + '</div>' +
      '<p class="wt-note" style="padding:10px 16px 0">Squeeze slider isi candle aur pichhli 3 candle mein band ki sabse patli ' +
      'haalat par chalta hai -- breakout wali candle par band khul jaati hai, isliye "abhi" ka number kaam ka nahi.' +
      (res.m4Missing ? ' Is timeframe ka yeh number agle scan ke saath aayega; tab tak abhi wala number laga hai.' : '') + '</p>';

    html += '<p class="wt-note" style="padding:14px 16px 0">Purane screen: ' +
      '<a href="#/search">Khojo</a> · <a href="#/squeeze">Squeeze</a> · <a href="#/breakout">Breakout</a> · ' +
      '<a href="#/watch">Stocks to watch</a> · <a href="#/channels">Channels</a></p><div class="spacer"></div>';
    return html;
  }

  function patch(st) {
    var res = run(st);
    Object.keys(res.ranks).forEach(function (b) {
      var el = document.getElementById('sc-v-' + b);
      if (el) el.textContent = sliderTxt(b, res.ranks[b]);
    });
    var n = document.getElementById('sc-count');
    if (n) n.textContent = 'NATEEJA · ' + res.rows.length + ' STOCK';
    var l = document.getElementById('sc-list');
    if (l) l.innerHTML = list(st, res);
  }

  V.scan = view;
  V.scanPatch = patch;
})(window);
