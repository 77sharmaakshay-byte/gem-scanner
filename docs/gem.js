/* Scan by Akshay -- Gem tab.
   Scanner har stock x timeframe row ke saath "gm" bhejta hai (gem_scanner.py
   _gem_event): dono band (price aur RSI) bahut tight the, price band abhi
   thodi hi khuli, aur HA close band ke bahar + RSI apni BB ke paar EK SAATH
   (ek hi candle ya ek candle ke fark se), ek hi taraf.
     gm = [dt, t, b, s, lvl, adt, at, ab, rp, pp, kh, gap]
       dt/t  candle ki tareekh YYYYMMDD / waqt HHMM (feed wala, khatam hone ka)
       b     kitni candle pehle; s 1 BUY, 2 SELL; lvl entry level
       adt/at/ab  level kab toota (ACTIVE); nahi toota to ab = -1
       rp/pp todne se pehle RSI / price band ka 100-candle percentile
       kh    price band apne 20-candle low se kitne guna (1.0-1.6)
       gap   0 ek hi candle, 1 ek candle ke fark se */
(function (global) {
  'use strict';

  var V = global.V;
  var esc = V.esc, num = V.num;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var BIG = ['1D', '2D', '3D', '1W', '2W', '3W', '1M', '6M', '12M'];
  var PER_TF = 3;

  function dm(n) {
    var s = String(n || '');
    return s.length === 8 ? (+s.slice(6, 8)) + ' ' + MONTHS[+s.slice(4, 6) - 1] : '';
  }
  function isoNum(i) { return +String(i || '').replace(/-/g, ''); }

  function chip(act, v, on, text) {
    return '<button class="chip" type="button" data-act="' + act + '" data-v="' + esc(v) + '"' +
      ' aria-pressed="' + (on ? 'true' : 'false') + '">' + text + '</button>';
  }

  // Feed ke har row se ek gem, ya null.
  function gemOf(st, r) {
    var a = r.gm;
    if (!Array.isArray(a) || a.length < 12) return null;
    var big = BIG.indexOf(r.tf) >= 0;
    var run = Array.isArray(r.pc) ? r.pc[0] : 0;
    var g = {
      r: r, sym: r.sym, tf: r.tf, big: big,
      dt: a[0], t: a[1], b: a[2], buy: a[3] === 1, lvl: a[4],
      adt: a[5], at: a[6], ab: a[7], rp: a[8], pp: a[9], kh: a[10], gap: a[11],
      px: r.close
    };
    // Bade TF par b = 0 aur candle chal rahi = abhi pakka nahi.
    g.unsure = big && run && g.b === 0;
    g.active = g.ab >= 0;
    g.key = Math.max(g.rp, g.pp);
    g.door = g.px ? (g.buy ? (g.lvl - g.px) : (g.px - g.lvl)) / g.px * 100 : null;
    // "Naya": intraday par aakhri din ki candle; bade TF par aakhri band candle
    // (ya chalti candle, jo "pakka nahi" dikhegi).
    var last = isoNum(st.days && st.days[0]);
    g.fresh = big ? g.b <= (run ? 1 : 0) : g.dt === last;
    return g;
  }

  function whenTxt(g, act) {
    var d = act ? g.adt : g.dt, t = act ? g.at : g.t;
    if (g.big) {
      var b = act ? g.ab : g.b;
      return (d ? dm(d) + ' · ' : '') + (b === 0 ? 'aakhri candle' : b + ' candle pehle');
    }
    return dm(d) + (t ? ' ' + V.candleTime(g.tf, t) : '');
  }

  function card(g) {
    var side = g.buy ? '<span class="tag buy">BUY</span>' : '<span class="tag sell">SELL</span>';
    var both = g.gap === 0 ? 'HA close + RSI cross ek hi candle par' : 'HA close + RSI cross, ek candle ke fark se';
    var sub;
    if (g.active) {
      var mv = g.px ? (g.buy ? (g.px - g.lvl) : (g.lvl - g.px)) / g.lvl * 100 : 0;
      sub = '<span class="meta ok ' + (g.buy ? 'up' : 'dn') + '">' + (g.buy ? 'High ' : 'Low ') + num(g.lvl) +
        ' toota · ' + esc(whenTxt(g, true)) + ' · abhi ' + (mv >= 0 ? '+' : '') + num(mv, 1) + '%</span>';
    } else {
      sub = '<span class="meta hold">' + (g.buy ? num(g.lvl) + ' ke upar toote to BUY' : num(g.lvl) + ' ke neeche toote to SELL') +
        (g.door != null ? ' · ' + num(Math.max(0, g.door), 2) + '% door' : '') + '</span>';
    }
    return '<a class="row gem" href="#/stock/' + esc(g.sym) + '/' + esc(g.tf) + '">' +
      '<span class="grow"><span class="name">' + esc(g.sym) + ' ' + side +
        (g.unsure ? ' <span class="tag sqz">CANDLE CHAL RAHI</span>' : '') + '</span>' +
        '<span class="meta">' + esc(whenTxt(g, false)) + ' · ' + both + '</span>' +
        '<span class="meta dim">Squeeze: price band ' + g.pp + ' pctl, RSI band ' + g.rp + ' pctl · band ' + num(g.kh, 2) + 'x khuli</span>' +
        sub +
      '</span>' +
      '<span class="right"><span class="big num">' + num(g.px) + '</span>' +
      '<span class="tfpill">' + esc(g.tf) + '</span></span></a>';
  }

  function order(a, b) {
    return (a.key - b.key) || (a.b - b.b) || (a.kh - b.kh);
  }

  var RULES =
    '<details class="panel ict-how"><summary>Gem setup ka niyam</summary>' +
    '<p><b>1. Squeeze sabse zyada:</b> todne se theek pehle price BB aur RSI BB dono apne pichhle 100 candle ke sabse patle 20% mein (pctl jitna chhota, utna tight).</p>' +
    '<p><b>2. Band thodi hi khuli:</b> todne wali candle par price band apne 20 candle ke low se 1.6 guna se zyada nahi khuli.</p>' +
    '<p><b>3. Dono ek saath:</b> HA close upper BB ke upar (SELL mein lower BB ke neeche) aur RSI apni upper BB ke paar (SELL mein lower ke neeche) — ek hi candle par, ya ek candle ke fark se.</p>' +
    '<p><b>Entry:</b> us candle ka HA high (+0.05) toote to BUY, HA low (−0.05) toote to SELL. Toot gaya to card ACTIVE mein chala jaata hai.</p>' +
    '<p><b>Kram:</b> jiska squeeze sabse tight (dono pctl mein bada wala sabse chhota) wo upar. Candle ka waqt TradingView jaisa (shuru ka).</p>' +
    '<p>Ye scanner ka niyam hai; iska alag backtest abhi nahi hua. Salah ya guarantee nahi.</p>' +
    '</details>';

  function view(st) {
    var c = st.gm;
    var all = [];
    var ready = false;
    (st.universe || []).forEach(function (r) {
      if ('gm' in r) ready = true;
      var g = gemOf(st, r);
      if (g) all.push(g);
    });
    var html = '<p class="lede"><b>Gem setup.</b> Sabse tight squeeze ke baad HA close aur RSI dono ek saath band ke bahar.</p>' + RULES;
    if (!ready) {
      return html + '<div class="group"><p class="empty">Ye list agle scan ke baad aayegi (intraday 9:30 se, 1D shaam 3:35 ke baad).</p></div><div class="spacer"></div>';
    }
    var pool = all.filter(function (g) {
      return (c.when === 'all' || g.fresh) && (c.side === '*' || (c.side === 'up') === g.buy);
    });
    var tfs = V.TF_ORDER.filter(function (tf) { return pool.some(function (g) { return g.tf === tf; }); });
    if (c.tf !== 'all' && tfs.indexOf(c.tf) < 0) tfs = tfs.concat([c.tf]).sort(function (a, b) { return V.tfRank(a) - V.tfRank(b); });

    html += '<div class="chips scroll">' + chip('gm-when', 'new', c.when !== 'all', 'Naye') + chip('gm-when', 'all', c.when === 'all', 'Haal ke 20 candle') + '</div>';
    html += '<div class="chips scroll">' + chip('gm-side', '*', c.side === '*', 'BUY + SELL') + chip('gm-side', 'up', c.side === 'up', 'BUY') + chip('gm-side', 'dn', c.side === 'dn', 'SELL') + '</div>';
    html += '<div class="chips scroll">' + chip('gm-tf', 'all', c.tf === 'all', 'Har TF') + tfs.map(function (tf) {
      var n = pool.filter(function (g) { return g.tf === tf; }).length;
      return chip('gm-tf', tf, c.tf === tf, esc(tf) + ' <span class="c">' + n + '</span>');
    }).join('') + '</div>';

    if (c.tf === 'all') {
      if (!tfs.length) html += '<div class="group"><p class="empty">Abhi kisi timeframe par gem setup nahi.</p></div>';
      tfs.forEach(function (tf) {
        var mine = pool.filter(function (g) { return g.tf === tf; });
        var wait = mine.filter(function (g) { return !g.active; }).sort(order);
        var act = mine.filter(function (g) { return g.active; }).sort(order);
        var top = wait.concat(act).slice(0, PER_TF);
        html += '<div class="label">' + esc(tf) + ' · ' + wait.length + ' intezaar, ' + act.length + ' active' +
          (mine.length > PER_TF ? ' · <button class="linkish" type="button" data-act="gm-tf" data-v="' + esc(tf) + '">sab ›</button>' : '') + '</div>' +
          '<div class="group">' + top.map(card).join('') + '</div>';
      });
    } else {
      var mine2 = pool.filter(function (g) { return g.tf === c.tf; });
      var w2 = mine2.filter(function (g) { return !g.active; }).sort(order);
      var a2 = mine2.filter(function (g) { return g.active; }).sort(order);
      html += '<div class="label">ENTRY KA INTEZAAR · ' + w2.length + '</div><div class="group">' +
        (w2.length ? w2.map(card).join('') : '<p class="empty">Koi nahi.</p>') + '</div>';
      html += '<div class="label">ACTIVE HO GAYE · ' + a2.length + '</div><div class="group">' +
        (a2.length ? a2.map(card).join('') : '<p class="empty">Koi nahi.</p>') + '</div>';
    }
    html += '<p class="wt-note" style="padding:12px 16px 0">"Naye" = intraday par aakhri din ki candle, 1D aur upar aakhri band candle. ' +
      'Har TF par pehle intezaar wale, phir active; dono mein sabse tight squeeze upar.</p><div class="spacer"></div>';
    return html;
  }

  V.gem = view;
})(window);
