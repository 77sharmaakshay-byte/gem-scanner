/* Scan by Akshay -- Khojo (search), stock ka panna, aur Home ke upar ka hissa.
   Teeno ek hi cheez par chalte hain: scanner ka r.sb -- "squeeze ke baad HA
   close band ke bahar", sabse naya:  [dt, t, b, s, lvl, adt, at, ab]
     dt/t  us candle ki tareekh (YYYYMMDD) aur waqt (HHMM)
     b     kitni candle pehle
     s     1 upper band ke upar (buy), 2 lower band ke neeche (sell)
     lvl   us candle ka high (sell mein low) -- yahi tootne par ACTIVE
     adt/at/ab  ACTIVE kab hua; abhi nahi to 0, 0, -1 */
(function (global) {
  'use strict';

  var V = global.V;
  var esc = V.esc, num = V.num, tfRank = V.tfRank, sideTag = V.sideTag;
  var setupName = V.setupName, sqzText = V.sqzText;

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // In frame par ek candle kai din ki hai -- "aaj/kal" ki jagah candle ginte hain.
  var BIG = ['2D', '3D', '1W', '1M', '6M'];

  function iso(n) {
    var s = String(n);
    return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
  }

  function shortDate(i) {
    return parseInt(i.slice(8, 10), 10) + ' ' + MONTHS[parseInt(i.slice(5, 7), 10) - 1];
  }

  function hhmm(t) {
    // Candle ka waqt uske BAND hone ka hai. 4H ki aakhri candle kaagaz par
    // 17:15 par band hoti hai, par bazaar 15:30 par -- wahi dikhao.
    if (t > 1530) t = 1530;
    return t ? Math.floor(t / 100) + ':' + ('0' + (t % 100)).slice(-2) : '';
  }

  function todayIso() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  // "Aaj/Kal" tabhi sach hai jab feed ka sabse naya din sach much aaj ho;
  // warna (subah scan se pehle, chhutti par) seedhi tareekh.
  function relDay(st, i) {
    var days = st.days || [];
    if (days[0] !== todayIso()) return 'date';
    var di = days.indexOf(i);
    return di === 0 ? 'aaj' : di === 1 ? 'kal' : 'date';
  }

  function sbOf(st, r) {
    var a = r && r.sb;
    if (!Array.isArray(a) || a.length < 8) return null;
    var big = BIG.indexOf(r.tf) >= 0;
    var rel = function (b, i) {
      return big ? (b === 0 ? 'aaj' : b === 1 ? 'kal' : 'date') : relDay(st, i);
    };
    var o = {
      tf: r.tf, big: big,
      iso: iso(a[0]), t: a[1], b: a[2],
      side: a[3] === 1 ? 'up' : 'dn', lvl: a[4],
      active: a[7] >= 0, aiso: a[5] ? iso(a[5]) : '', at: a[6], ab: a[7]
    };
    o.rel = rel(o.b, o.iso);
    o.arel = o.active ? rel(o.ab, o.aiso) : '';
    return o;
  }

  // Chhota "kab": Aaj 10:15 · Kal 14:15 · 10 Dec · 2 candle pehle
  function whenTxt(o, act) {
    var rel = act ? o.arel : o.rel, i = act ? o.aiso : o.iso;
    var t = act ? o.at : o.t, b = act ? o.ab : o.b;
    if (o.big) return b === 0 ? 'isi candle' : b === 1 ? 'pichhli candle' : b + ' candle pehle';
    return (rel === 'aaj' ? 'Aaj' : rel === 'kal' ? 'Kal' : shortDate(i)) + (t ? ' ' + hhmm(t) : '');
  }

  function headline(o) {
    if (o.big) {
      return o.b === 0 ? 'Isi candle par ho gaya'
        : o.b === 1 ? 'Pichhli candle par ho gaya tha'
        : o.b + ' candle pehle hua tha';
    }
    return o.rel === 'aaj' ? 'Aaj ho gaya'
      : o.rel === 'kal' ? 'Kal ho gaya tha'
      : shortDate(o.iso) + ' ko hua tha';
  }

  function bandTxt(o) {
    return o.side === 'up' ? 'upper BB ke upar close' : 'lower BB ke neeche close';
  }

  function lvlName(o) { return o.side === 'up' ? 'high' : 'low'; }

  function sbSide(o) { return sideTag(o.side === 'up' ? 'BUY' : 'SELL'); }

  // Kisi bhi list mein stock ke naam ke saath lagne wala nishaan.
  function activeTag(r) {
    var a = r && r.sb;
    if (!Array.isArray(a) || a[7] == null || a[7] < 0) return '';
    return '<span class="tag act ' + (a[3] === 1 ? 'up' : 'dn') + '">ACTIVE</span>';
  }

  function tfReady(st, tf) {
    return st.universe.some(function (r) { return r.tf === tf && Array.isArray(r.sb); });
  }

  /* ---------------- Home ka upar ka hissa ---------------- */

  function sbCard(r, o) {
    return '<a class="card ' + o.side + '" href="#/stock/' + esc(r.sym) + '/' + esc(r.tf) + '">' +
      '<div class="card-top"><span class="tag">' + esc(r.tf) + '</span>' +
        (o.active ? activeTag(r) : sbSide(o)) + '</div>' +
      '<div class="card-sym">' + esc(r.sym) + '</div>' +
      '<div class="card-price num">' + num(r.close) + '</div>' +
      '<div class="card-note lead num">' + lvlName(o) + ' ' + num(o.lvl) +
        (o.active ? ' toota' : ' par nazar') + '</div>' +
      '<div class="card-note">' + esc(o.active ? whenTxt(o, true) : 'close ' + whenTxt(o)) + '</div>' +
    '</a>';
  }

  function homeTop(st) {
    var html = '<a class="searchbox" href="#/search">' + SEARCH_SVG +
      '<span>Stock khojo -- LT, RELIANCE…</span></a>';
    var day0 = (st.days || [])[0];
    if (!day0) return html;

    var act = [], wait = [];
    st.universe.forEach(function (r) {
      var o = sbOf(st, r);
      if (!o || o.big) return;
      if (o.active && o.aiso === day0) act.push({ r: r, o: o });
      else if (!o.active && o.iso === day0) wait.push({ r: r, o: o });
    });
    var order = function (x, y) {
      return (tfRank(y.r.tf) - tfRank(x.r.tf)) ||
        ((x.o.active ? x.o.ab : x.o.b) - (y.o.active ? y.o.ab : y.o.b));
    };
    var live = day0 === todayIso();
    var dayTxt = live ? 'aaj' : shortDate(day0);
    var rail = function (title, items, state) {
      if (!items.length) return '';
      return '<div class="rowhead"><h2>' + esc(title) + '</h2>' +
        '<a class="n" href="#/search?state=' + state + '">sab ' + items.length + ' ›</a></div>' +
        '<div class="rail">' + items.sort(order).slice(0, 18).map(function (x) {
          return sbCard(x.r, x.o);
        }).join('') + '</div>';
    };
    html += rail('ACTIVE · ' + dayTxt + ' high/low toota', act, 'act');
    html += rail('Squeeze se nikle · ' + dayTxt + ' · intezaar', wait, 'wait');
    return html;
  }

  var SEARCH_SVG = '<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">' +
    '<circle cx="9" cy="9" r="5.6" fill="none" stroke="currentColor" stroke-width="1.7"/>' +
    '<path d="m13.2 13.2 3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';

  /* ---------------- Khojo ---------------- */

  function searchRows(st) {
    var x = st.sx;
    var q = (x.q || '').trim().toUpperCase();
    var pool = st.universe.filter(function (r) { return r.tf === x.tf; });
    var items = pool.map(function (r) { return { r: r, o: sbOf(st, r) }; });
    var counts = { all: items.length, aaj: 0, kal: 0, date: 0, act: 0, wait: 0 };
    items.forEach(function (it) {
      if (!it.o) return;
      counts[it.o.rel]++;
      counts[it.o.active ? 'act' : 'wait']++;
    });
    items = items.filter(function (it) {
      if (q && it.r.sym.toUpperCase().indexOf(q) < 0) return false;
      if (x.when !== '*' && (!it.o || it.o.rel !== x.when)) return false;
      if (x.state === 'act' && !(it.o && it.o.active)) return false;
      if (x.state === 'wait' && !(it.o && !it.o.active)) return false;
      return true;
    });
    items.sort(function (a, b) {
      if (q) {
        var pa = a.r.sym.toUpperCase().indexOf(q) === 0 ? 0 : 1;
        var pb = b.r.sym.toUpperCase().indexOf(q) === 0 ? 0 : 1;
        if (pa !== pb) return pa - pb;
        if (a.r.sym.length !== b.r.sym.length && pa === 0) return a.r.sym.length - b.r.sym.length;
      } else if (!!a.o !== !!b.o) {
        return a.o ? -1 : 1;
      } else if (a.o && a.o.b !== b.o.b) {
        return a.o.b - b.o.b;
      }
      return a.r.sym < b.r.sym ? -1 : 1;
    });
    return { rows: items, counts: counts, pool: pool.length };
  }

  function searchList(st, res) {
    var x = st.sx;
    res = res || searchRows(st);
    if (!res.pool) return '<p class="empty">' + esc(x.tf) + ' ka data abhi feed mein nahi hai.</p>';
    if (!res.rows.length) {
      return '<p class="empty">' + (x.q ? '"' + esc(x.q.toUpperCase()) + '" naam ka koi stock ' : 'Koi stock ') +
        (x.when !== '*' || x.state !== '*' ? 'is chhanni par nahi. Upar "Sab" chuno.' : 'nahi mila.') + '</p>';
    }
    var ready = tfReady(st, x.tf);
    return res.rows.slice(0, 120).map(function (it) {
      var r = it.r, o = it.o;
      var meta, sub = '', cls = '';
      if (o) {
        meta = headline(o) + ' · ' + bandTxt(o) + (o.t && !o.big ? ' · ' + hhmm(o.t) : '');
        if (o.active) { sub = lvlName(o) + ' ' + num(o.lvl) + ' toota · ' + whenTxt(o, true); cls = ' ok ' + o.side; }
        else { sub = lvlName(o) + ' ' + num(o.lvl) + ' toote to active'; cls = ' hold'; }
      } else {
        meta = !ready ? 'Ye data agle scan ke baad aayega'
          : (r.rsq || r.psq) ? 'Squeeze chal raha hai -- close ka intezaar'
          : 'Squeeze ke baad band ke bahar close nahi';
      }
      return '<a class="row" href="#/stock/' + esc(r.sym) + '/' + esc(r.tf) + '">' +
        '<span class="grow">' +
          '<span class="name">' + esc(r.sym) + (o ? ' ' + sbSide(o) : '') + ' ' + activeTag(r) + '</span>' +
          '<span class="meta">' + esc(meta) + '</span>' +
          (sub ? '<span class="meta' + cls + '">' + esc(sub) + '</span>' : '') +
        '</span>' +
        '<span class="right"><span class="big num">' + num(r.close) + '</span>' +
        '<span class="small">' + esc(r.tf) + '</span></span>' +
      '</a>';
    }).join('');
  }

  function searchNote(st, res) {
    var n = res.rows.length;
    return n + ' stock · ' + st.sx.tf + (n > 120 ? ' · pehle 120 dikh rahe hain' : '');
  }

  function viewSearch(st) {
    var x = st.sx;
    var res = searchRows(st);
    var c = res.counts;
    var tfs = (st.univTfs && st.univTfs.length) ? st.univTfs : st.feedTfs;
    var big = BIG.indexOf(x.tf) >= 0;
    var chip = function (act, v, on, text, n, cls) {
      return '<button class="chip' + (cls || '') + '" type="button" data-act="' + act + '" data-v="' + v + '"' +
        ' aria-pressed="' + on + '">' + esc(text) +
        (n == null ? '' : ' <span class="c num">' + n + '</span>') + '</button>';
    };

    var html = '<div class="searchbox">' + SEARCH_SVG +
      '<input id="q" type="search" data-act="q" value="' + esc(x.q || '') + '"' +
        ' placeholder="Stock ka naam -- jaise LT" autocomplete="off" autocorrect="off"' +
        ' autocapitalize="characters" spellcheck="false" enterkeyhint="search">' +
      '<button type="button" data-act="q-clear" aria-label="Saaf karo">&times;</button></div>';

    html += '<div class="chips scroll">' + tfs.map(function (tf) {
      return chip('sx-tf', tf, tf === x.tf, tf);
    }).join('') + '</div>';

    html += '<div class="panel"><div class="panel-head">' +
        '<span class="k">SQUEEZE KE BAAD BAND KE BAHAR CLOSE</span></div>' +
      '<div class="chips scroll inpanel">' +
        chip('sx-when', '*', x.when === '*', 'Sab', c.all, ' go') +
        chip('sx-when', 'aaj', x.when === 'aaj', big ? 'Isi candle' : 'Aaj hua', c.aaj) +
        chip('sx-when', 'kal', x.when === 'kal', big ? 'Pichhli candle' : 'Kal hua', c.kal) +
        chip('sx-when', 'date', x.when === 'date', 'Usse pehle', c.date) +
      '</div>' +
      '<div class="chips scroll inpanel">' +
        chip('sx-state', '*', x.state === '*', 'Koi bhi haal', null, ' go') +
        chip('sx-state', 'act', x.state === 'act', 'ACTIVE', c.act, ' act') +
        chip('sx-state', 'wait', x.state === 'wait', 'Intezaar', c.wait, ' wait') +
      '</div></div>';

    var plain = !x.q && x.when === '*' && x.state === '*';
    if (plain && x.recent && x.recent.length) {
      html += '<div class="label">HAAL MEIN DEKHE</div><div class="chips">' + x.recent.map(function (s) {
        return '<a class="chip" href="#/stock/' + esc(s) + '">' + esc(s) + '</a>';
      }).join('') + '</div>';
    }

    html += '<div class="label" id="q-note">' + esc(searchNote(st, res)) + '</div>' +
      '<div id="q-list">' + searchList(st, res) + '</div><div class="spacer"></div>';
    return html;
  }

  /* ---------------- Stock ka panna ---------------- */

  function statusCard(st, u) {
    var o = sbOf(st, u);
    var kick = '<div class="status-k">SQUEEZE KE BAAD BAND KE BAHAR CLOSE · ' + esc(u.tf) + '</div>';
    if (!o) {
      var why = !tfReady(st, u.tf) ? 'Ye data agle scan ke baad aayega.'
        : (u.rsq || u.psq) ? 'Squeeze abhi chal raha hai -- band ke bahar close ka intezaar hai.'
        : (u.hab || u.hbl) ? 'HA close band ke ' + (u.hab ? 'upar' : 'neeche') + ' hai, par usse pehle squeeze nahi tha.'
        : 'Pichhli 20 candle mein squeeze ke baad band ke bahar koi close nahi.';
      return '<div class="status none">' + kick +
        '<div class="status-h">Abhi nahi hua</div>' +
        '<div class="status-s">' + esc(why) + '</div></div>';
    }
    var state;
    if (o.active) {
      state = '<div class="state active ' + o.side + '"><b>ACTIVE</b><span>' +
        (o.side === 'up' ? 'High ' : 'Low ') + '<em class="num">' + num(o.lvl) + '</em> toot gaya · ' +
        esc(whenTxt(o, true)) + '</span></div>';
    } else {
      var gap = u.close ? Math.abs(o.lvl - u.close) / u.close * 100 : null;
      state = '<div class="state"><b>INTEZAAR</b><span>' +
        (o.side === 'up' ? 'High ' : 'Low ') + '<em class="num">' + num(o.lvl) + '</em> toote to active' +
        (gap != null ? ' · abhi <em class="num">' + num(gap, 2) + '%</em> door' : '') + '</span></div>';
    }
    return '<div class="status ' + o.side + '">' + kick +
      '<div class="status-h">' + esc(headline(o)) + '</div>' +
      '<div class="status-s">HA ' + esc(bandTxt(o)) + ' · ' + esc(whenTxt(o)) + ' ' + sbSide(o) + '</div>' +
      state + '</div>';
  }

  function tfTable(st, rows, tf) {
    return '<div class="label">SAB TIMEFRAME PAR</div>' + rows.map(function (r) {
      var o = sbOf(st, r);
      var name, meta, pill;
      if (o) {
        name = esc(whenTxt(o)) + ' ' + sbSide(o);
        meta = bandTxt(o) + ' · ' + lvlName(o) + ' ' + num(o.lvl);
        pill = o.active ? '<span class="pill act ' + o.side + '">ACTIVE</span>'
          : '<span class="pill wait">intezaar</span>';
      } else {
        name = (r.rsq || r.psq) ? 'Squeeze chal raha hai' : 'Abhi nahi hua';
        meta = 'RSI band ' + num(r.rsiw, 1) + ' pts · price ' + num(r.prw, 1) + '%';
        pill = '<span class="pill quiet">--</span>';
      }
      return '<button class="row" type="button" data-act="stock-tf" data-v="' + esc(r.tf) + '"' +
        ' aria-pressed="' + (r.tf === tf) + '">' +
        '<span class="badge-sq' + (r.tf === tf ? '' : ' plain') + '">' + esc(r.tf) + '</span>' +
        '<span class="grow"><span class="name">' + name + '</span>' +
        '<span class="meta">' + esc(meta) + '</span></span>' + pill + '</button>';
    }).join('');
  }

  function viewStock(st, sym, tf) {
    var rows = st.universe.filter(function (r) { return r.sym === sym; })
      .sort(function (a, b) { return tfRank(a.tf) - tfRank(b.tf); });
    var mine = st.allAlerts.filter(function (a) { return a.sym === sym; })
      .sort(function (a, b) { return tfRank(a.tf) - tfRank(b.tf); });
    if (!rows.length && !mine.length) {
      return '<p class="empty">' + esc(sym) + ' ka data feed mein nahi hai.</p>';
    }
    var has = function (t) { return rows.some(function (r) { return r.tf === t; }); };
    if (!tf) {
      tf = has(st.sx.tf) ? st.sx.tf : has('1D') ? '1D'
        : rows.length ? rows[rows.length - 1].tf : mine[0].tf;
    }
    var u = rows.filter(function (r) { return r.tf === tf; })[0];
    var here = mine.filter(function (a) { return a.tf === tf; });
    var px = u ? u.close : (here[0] ? here[0].close : (rows[0] && rows[0].close));

    var html = '<div class="shead"><div><div class="sym">' + esc(sym) + '</div>' +
      '<div class="ex">NSE · F&amp;O</div></div>' +
      '<div><div class="px num">' + num(px) + '</div>' +
      (u ? '<div class="pxs">' + esc(tf) + ' · ' + esc(String(u.ts || '').replace('T', ' ')) + '</div>' : '') +
      '</div></div>';

    html += '<div class="chips scroll">' + rows.map(function (r) {
      return '<button class="chip" type="button" data-act="stock-tf" data-v="' + esc(r.tf) + '"' +
        ' aria-pressed="' + (r.tf === tf) + '">' + esc(r.tf) +
        (activeTag(r) ? ' <span class="c">●</span>' : '') + '</button>';
    }).join('') + '</div>';

    if (!u) {
      html += '<p class="empty">' + esc(tf) + ' ka poora data abhi feed mein nahi hai.</p>';
    } else {
      html += statusCard(st, u);
    }

    if (here.length && here[0].entry) {
      html += '<div class="panel good"><div class="panel-head">' +
        '<span class="k" style="color:var(--buy)">ENTRY TRIGGER · ' + esc(setupName(here[0].setup)) + '</span></div>' +
        '<div style="margin-top:7px;font-size:14px;font-weight:600;line-height:1.45">' +
        (here[0].side === 'SELL' ? 'Candle ka low ' : 'Candle ka high ') +
        '<span class="num">' + num(here[0].entry) + '</span> break ho to lena</div></div>';
    }

    if (rows.length > 1) html += tfTable(st, rows, tf);

    if (u) {
      html += '<div class="label">RSI BAND · ' + esc(tf) + '</div><div class="kv">' +
        '<div><div class="k">RSI</div><div class="v num">' + num(u.rsi, 1) + '</div></div>' +
        '<div><div class="k">BAND PTS</div><div class="v num">' + num(u.rsiw, 1) +
          (u.rwlo != null ? '<span class="lo"> / ' + num(u.rwlo, 1) + '</span>' : '') + '</div></div>' +
        '<div><div class="k">LOW SE</div><div class="v num">' +
          num(u.rratio2 != null ? u.rratio2 : u.rratio, 2) + 'x</div></div>' +
        '<div><div class="k">100 CANDLE</div><div class="v num">' + num(u.rpctl, 0) + '</div></div>' +
      '</div>';
      html += '<div class="label">PRICE BAND · ' + esc(tf) + '</div><div class="kv">' +
        '<div><div class="k">SQ%</div><div class="v num">' + num(u.sq, 1) + '</div></div>' +
        '<div><div class="k">BAND %</div><div class="v num">' + num(u.prw, 1) +
          (u.pwlo != null ? '<span class="lo"> / ' + num(u.pwlo, 1) + '</span>' : '') + '</div></div>' +
        '<div><div class="k">LOW SE</div><div class="v num">' +
          num(u.pratio2 != null ? u.pratio2 : u.pratio, 2) + 'x</div></div>' +
        '<div><div class="k">100 CANDLE</div><div class="v num">' + num(u.ppctl, 0) + '</div></div>' +
      '</div>';

      var bits = [];
      // "Kitni aur tight ho sakti hai" -- 7.99% apne aap mein tight lagta hai,
      // par is stock ki apni 100-candle low 4.53% ho to baat badal jaati hai.
      if (u.prw != null && u.pwlo != null && u.pwlo > 0) {
        var room = u.prw / u.pwlo;
        bits.push(room <= 1.05
          ? 'Price band <b>100 candle ki sabse patli</b> ke aas-paas (' + num(u.prw, 2) + '%)'
          : 'Price band <b>' + num(u.prw, 2) + '%</b> -- is stock ki 100-candle sabse patli <b>' +
            num(u.pwlo, 2) + '%</b> hai, yaani abhi <b>' + num(room, 1) + 'x</b> chaudi');
      }
      if (u.sqz_ago === 0) bits.push('RSI band ki chaudai <b>apne 20-bar low par</b>');
      else if (u.sqz_ago < 999) bits.push('RSI band chaudai low se <b>' + u.sqz_ago + ' candle</b> door');
      if (u.rsq) bits.push('RSI par <b>asli squeeze</b> (BB, Keltner ke andar)');
      if (u.psq) bits.push('Price par <b>asli squeeze</b> (BB, Keltner ke andar)');
      if (u.hab) bits.push('HA close abhi upper BB ke <b>upar</b>');
      if (u.hbl) bits.push('HA close abhi lower BB ke <b>neeche</b>');
      if (u.mbb_b) bits.push('Mid-BB ke <b>upar</b> close');
      if (u.mbb_s) bits.push('Mid-BB ke <b>neeche</b> close');
      if (bits.length) html += '<div class="note">' + bits.join('<br>') + '</div>';
    }

    html += V.evLines(st, u);

    if (mine.length) {
      html += '<div class="label">ISKE ALERTS</div>' + mine.map(function (a) {
        return '<button class="row" type="button" data-act="stock-tf" data-v="' + esc(a.tf) + '">' +
          '<span class="badge-sq plain">' + esc(a.tf) + '</span>' +
          '<span class="grow"><span class="name">' + esc(setupName(a.setup)) + '</span>' +
          '<span class="meta">' + esc(sqzText(a.sqz_ago) || ('SQ% ' + num(a.sq, 1))) + '</span></span>' +
          (a.side ? sideTag(a.side) : '') + '</button>';
      }).join('');
    }

    html += '<div class="btnrow"><a class="btn wide" ' + V.tvLink(sym) + '>' +
      'TradingView mein kholo</a></div><div class="spacer"></div>';
    return html;
  }

  V.sbOf = sbOf;
  V.activeTag = activeTag;
  V.homeTop = homeTop;
  V.search = viewSearch;
  V.searchRows = searchRows;
  V.searchList = searchList;
  V.searchNote = searchNote;
  V.stock = viewStock;
})(window);
