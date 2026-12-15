/* Scan by Akshay -- Squeeze funnel, Filter aur Stock detail.
   Saanjhe helper views.js se aate hain; dono milkar global.V banate hain. */
(function (global) {
  'use strict';

  var V = global.V;
  var SETUPS = V.SETUPS, BANDS = V.BANDS, SCALES = V.SCALES;
  var INTRADAY = V.INTRADAY, HIGHER = V.HIGHER;
  var esc = V.esc, num = V.num, bandOf = V.bandOf;
  var setupName = V.setupName, tfRank = V.tfRank;
  var sqzText = V.sqzText, sideTag = V.sideTag;

  /* ---------------- Squeeze funnel ---------------- */

  // Jis number par list chalti hai. Chhota = zyada tight.
  // 'Dono' relative mein dono ratios ka bada wala leta hai. Absolute mein
  // RSI points aur price % ko seedha nahi jod sakte -- alag paimane hain --
  // isliye wahan har stock ki pool ke andar RANK li jaati hai aur dono
  // ranks ka bada wala sort key banta hai. Matlab wahi: tabhi upar aao jab
  // dono bands tight hon.
  // 'rel' ab pehle rel2 dekhta hai (farsh-mukt). Jab tak naya scan nahi chala,
  // feed mein rel2 nahi hoga -- tab purane rel par gir jaata hai.
  function relField(row, b) {
    if (b.rel2 !== 'both' && row[b.rel2] != null) return b.rel2;
    return b.rel;
  }

  function ratioOf(row, band, scale) {
    var b = bandOf(band);
    var key = scale === 'abs' ? b.abs
            : scale === 'pctl' ? b.pctl
            : relField(row, b);
    if (key === 'both') {
      var x, y;
      if (scale === 'abs') { x = row.rsiw; y = row.prw; }
      else if (scale === 'pctl') { x = row.rpctl; y = row.ppctl; }
      else {
        x = row.rratio2 != null ? row.rratio2 : row.rratio;
        y = row.pratio2 != null ? row.pratio2 : row.pratio;
      }
      if (x == null || y == null) return null;
      return scale === 'abs' ? null : Math.max(x, y);
    }
    return row[key];
  }

  function bothAbsKeys(pool) {
    var rank = function (field) {
      var sorted = pool.filter(function (r) { return r[field] != null; })
        .sort(function (a, b) { return a[field] - b[field]; });
      var map = {};
      sorted.forEach(function (r, i) { map[r.sym] = sorted.length > 1 ? i / (sorted.length - 1) : 0; });
      return map;
    };
    var ra = rank('rsiw'), pa = rank('prw');
    return function (r) {
      if (ra[r.sym] == null || pa[r.sym] == null) return null;
      return Math.max(ra[r.sym], pa[r.sym]);
    };
  }

  // 'best' = dono taraf se tight. Ek taraf stock ki apni 100-candle history
  // (feed ka pctl), doosri taraf aaj ke poore pool mein uski chaudai ka rank.
  // Dono ka BADA wala liya jaata hai, yaani upar wahi aayega jo apni history
  // mein bhi tight ho aur aaj baaki sab ke muqable bhi. Naapa gaya: band 5
  // candle mein 1.438x failti hai (seedha number 1.456x) par saal mein 191
  // alag naam deta hai, seedha number sirf 155.
  function bestKeys(pool, band) {
    var b = bandOf(band);
    var wf = b.abs === 'both' ? 'rsiw' : b.abs;
    var pf = b.pctl === 'both' ? null : b.pctl;
    var sorted = pool.filter(function (r) { return r[wf] != null; })
      .sort(function (x, y) { return x[wf] - y[wf]; });
    var wrank = {};
    sorted.forEach(function (r, i) {
      wrank[r.sym] = sorted.length > 1 ? (i / (sorted.length - 1)) * 100 : 0;
    });
    return function (r) {
      var wr = wrank[r.sym];
      if (wr == null) return null;
      // 'Dono' band par pctl do field mein hai -- unka bada wala lo.
      var pc = pf ? r[pf]
             : (r.rpctl == null || r.ppctl == null) ? null : Math.max(r.rpctl, r.ppctl);
      // Purane feed mein pctl nahi hota -- tab akela width-rank hi chalega,
      // screen khaali chhodne se behtar hai.
      return pc == null ? wr : Math.max(pc, wr);
    };
  }

  // "Squeeze kitni candle pehle tha" -- har band ka apna. Price BB tab par
  // RSI ka number dikhana galat hoga, dono alag cheezein hain.
  function agoOf(row, band) {
    var r = row.sqz_ago == null ? 999 : row.sqz_ago;
    var p = row.psqz_ago == null ? 999 : row.psqz_ago;
    if (band === 'price') return p;
    if (band === 'both') return Math.max(r, p);
    return r;  // rsi aur mid -- dono RSI ki umar dekhte hain
  }

  // s0/keep Breakout screen ke liye hain: wahi chhanni, par apni settings
  // aur sirf un stocks par jo band tod chuke hain. Rank poore pool par hi
  // banta hai, taaki "tight" ka matlab dono screen par ek rahe.
  function funnelRows(st, s0, keep) {
    var s = s0 || st.sq;
    var pool = st.universe.filter(function (r) { return r.tf === s.tf; });

    if (s.band === 'mid') {
      pool = pool.filter(function (r) { return r.mbb_b || r.mbb_s; });
    }

    var rows, cut = null;
    if (s.view === 'open') {
      rows = pool.filter(function (r) {
        var ago = agoOf(r, s.band);
        return ago >= 1 && ago <= s.bars;
      }).sort(function (a, b) { return agoOf(a, s.band) - agoOf(b, s.band); });
      return { rows: rows, pool: pool.length, cut: null, max: pool.length };
    }

    // Ratio 1.00 se neeche ja hi nahi sakta -- width apne hi 20-bar low se
    // tulti hai aur low usi window mein hai. 3D par 19 stock ek saath
    // 1.000 par baith jaate hain, to ratio wala slider wahin ruk jaata
    // tha. Isliye slider ab GINTI chalata hai: sabse tight se N.
    //
    // Barabari ratio par tootti hai asli chaudai se -- dono 1.000x par
    // hon to jiski band sach much patli hai wo upar. Isi se slider 1 par
    // le jaane par sabse tight ek naam bachta hai.
    var band = bandOf(s.band);
    var scale = (s.scale === 'abs' || s.scale === 'pctl' || s.scale === 'best')
      ? s.scale : 'rel';
    var wkey = scale === 'abs' ? (band.abs === 'both' ? 'rsiw' : band.abs)
                               : (band.abs === 'both' ? 'rsiw' : band.abs);
    var bothAbs = (band.id === 'both' && scale === 'abs') ? bothAbsKeys(pool) : null;
    var best = scale === 'best' ? bestKeys(pool, s.band) : null;
    var keyOf = function (r) {
      return best ? best(r) : bothAbs ? bothAbs(r) : ratioOf(r, s.band, scale);
    };

    rows = pool.filter(function (r) {
      return keyOf(r) != null && (!keep || keep(r));
    }).sort(function (a, b) {
      var d = keyOf(a) - keyOf(b);
      if (d) return d;
      return (a[wkey] == null ? 1e9 : a[wkey]) - (b[wkey] == null ? 1e9 : b[wkey]);
    });

    var max = rows.length;
    var top = Math.max(1, Math.min(s.top || max, max));
    rows = rows.slice(0, top);
    // 'Dono' absolute ka key ek rank hai, number nahi -- uska cutoff
    // dikhana bhramit karega, isliye wahan chhod dete hain.
    cut = (rows.length && !bothAbs && !best) ? keyOf(rows[rows.length - 1]) : null;
    return { rows: rows, pool: pool.length, cut: cut, max: max, scale: scale };
  }

  function funnelList(st, res) {
    var s = st.sq;
    var band = bandOf(s.band);
    if (!res.rows.length) {
      // Percentile wala field purane feed mein nahi hota. Aisa mat kehna ki
      // "koi tight nahi" -- asli wajah ye hai ki naya scan abhi chala nahi.
      var needScan = res.scale === 'pctl' && res.pool;  // 'best' fallback kar leta hai
      return '<p class="empty">' + (needScan
        ? '100-candle percentile naye scan ke baad aayega. Tab tak "apne low se" ya "seedha number" use karo.'
        : res.pool
          ? 'Itna tight koi nahi. Slider thoda dheela karo.'
          : s.tf + ' ka data abhi feed mein nahi hai.') + '</p>';
    }
    var abs = res.scale === 'abs';
    var isPctl = res.scale === 'pctl';
    var isBest = res.scale === 'best';
    var wkey = band.abs === 'both' ? 'rsiw' : band.abs;
    var wunit = band.abs === 'prw' ? '%' : (band.id === 'price' ? '%' : '');
    return res.rows.map(function (r) {
      var rel = ratioOf(r, s.band, 'rel');
      var pc = ratioOf(r, s.band, 'pctl');
      var width = r[wkey];
      var frac = abs ? (width || 0) / (wkey === 'prw' ? 40 : 50)
               : (isPctl || isBest) ? (pc == null ? 1 : pc / 100)
               : (rel || 1) / 2;
      var pct = Math.max(4, Math.min(100, Math.round(frac * 100)));
      var ago = agoOf(r, s.band);
      var relTxt = rel != null ? num(rel, 2) + 'x apne low se' : '';
      var pcTxt = pc != null ? num(pc, 0) + ' percentile (100 candle)' : '';
      var absTxt = 'band ' + num(width, 2) + (wkey === 'prw' ? '%' : ' pts');
      var meta;
      if (s.view === 'open') {
        meta = sqzText(ago) + (rel != null ? ' · ab ' + num(rel, 2) + 'x' : '');
      } else if (s.band === 'mid') {
        meta = (r.mbb_b ? 'mid-BB ke upar close' : 'mid-BB ke neeche close') +
          ' · ' + ((abs || isBest) ? absTxt : isPctl ? pcTxt : relTxt);
      } else if (s.band === 'both') {
        meta = (abs || isBest)
          ? 'RSI ' + num(r.rsiw, 2) + ' pts · price ' + num(r.prw, 2) + '%'
          : isPctl
            ? 'RSI ' + num(r.rpctl, 0) + ' pctl · price ' + num(r.ppctl, 0) + ' pctl'
            : 'RSI ' + num(r.rratio2 != null ? r.rratio2 : r.rratio, 2) + 'x · price ' +
              num(r.pratio2 != null ? r.pratio2 : r.pratio, 2) + 'x';
      } else {
        // Dono paimane ek saath -- jo chuna hai wo pehle, doosra peeche,
        // taaki tulna karte waqt tab badalna na pade.
        meta = (abs ? absTxt + (relTxt ? ' · ' + relTxt : '')
                    : isBest ? absTxt + (pc != null ? ' · ' + num(pc, 0) + ' pctl' : '')
                    : isPctl ? pcTxt + ' · ' + absTxt
                    : relTxt + ' · ' + absTxt) +
          (ago === 0 ? ' · low par' : '');
      }
      // Asli squeeze (BB, Keltner ke andar) alag se -- width low par hona
      // aur squeeze hona do alag baatein hain.
      var real = (s.band === 'price' ? r.psq : r.rsq)
        ? ' <span class="tag sqz">SQUEEZE</span>' : '';
      return '<a class="row" href="#/stock/' + esc(r.sym) + '/' + esc(r.tf) + '">' +
        '<span class="grow">' +
          '<span class="name">' + esc(r.sym) + real + '</span>' +
          '<span class="meta">' + esc(meta) + '</span>' +
          '<span class="bar"><i class="' + (s.view === 'open' ? 'open' : '') + '" style="width:' + pct + '%"></i></span>' +
        '</span>' +
        '<span class="right"><span class="big num">' + num(width, 2) + wunit + '</span>' +
        '<span class="small">width</span></span>' +
      '</a>';
    }).join('');
  }

  // Cutoff ka matlab mode ke saath badalta hai: relative mode mein guna,
  // number mode mein seedhe points.
  function cutText(bandId, cut, scale) {
    var b = bandOf(bandId);
    if (scale === 'pctl') return num(cut, 0) + ' percentile';
    if (scale !== 'abs') return num(cut, 2) + 'x';
    return num(cut, 2) + (b.abs === 'prw' ? '%' : ' pts');
  }

  function viewSqueeze(st) {
    var s = st.sq;
    var res = funnelRows(st);
    var tfs = (st.univTfs && st.univTfs.length) ? st.univTfs : st.feedTfs;

    var html = '<div class="chips scroll">' + tfs.map(function (tf) {
      return '<button class="chip" type="button" data-act="sq-tf" data-v="' + esc(tf) + '"' +
        ' aria-pressed="' + (tf === s.tf) + '">' + esc(tf) + '</button>';
    }).join('') + '</div>';

    // Funnel ko har stock ka data chahiye, sirf alert wale ka nahi. Jis TF
    // ka scan aaj abhi tak nahi chala uska chip dikhana bekaar hai -- par
    // bina bataye lagta hai ki wo TF app mein hai hi nahi.
    var pending = (st.feedTfs || []).filter(function (tf) {
      return tfs.indexOf(tf) < 0;
    });
    if (pending.length) {
      html += '<div class="sub">' + esc(pending.join(' · ')) +
        ' -- inka scan aaj abhi baaki hai, EOD ke baad yahan aa jayenge</div>';
    }

    html += '<div class="seg">' + BANDS.map(function (b) {
      return '<button type="button" data-act="sq-band" data-v="' + b.id + '"' +
        ' aria-pressed="' + (b.id === s.band) + '">' + esc(b.name) + '</button>';
    }).join('') + '</div>';

    // Ek hi switch saare bands ko relative se absolute par le jaata hai.
    var sc = (s.scale === 'abs' || s.scale === 'pctl' || s.scale === 'best') ? s.scale : 'rel';
    html += '<div class="seg small">' + SCALES.map(function (x) {
      return '<button type="button" data-act="sq-scale" data-v="' + x.id + '"' +
        ' aria-pressed="' + (x.id === sc) + '">' + esc(x.name) + '</button>';
    }).join('') + '</div>';

    var isOpen = s.view === 'open';
    var top = Math.max(1, Math.min(s.top || res.max, res.max || 1));
    html += '<div class="panel">' +
      '<div class="panel-head">' +
        '<label class="k" for="sq-range" id="sq-label">' +
          (isOpen ? 'SQUEEZE KITNE CANDLE PEHLE' : 'SABSE TIGHT KITNE') +
        '</label>' +
        '<span class="v num" id="sq-val">' +
          (isOpen ? '≤ ' + s.bars : 'top ' + top) +
        '</span>' +
      '</div>' +
      '<input id="sq-range" type="range" data-act="sq-range"' +
        ' min="1"' +
        ' max="' + (isOpen ? 20 : Math.max(1, res.max)) + '"' +
        ' step="1"' +
        ' value="' + (isOpen ? s.bars : top) + '">' +
      '<div class="ends"><span>' + (isOpen ? 'abhi khula' : 'sirf sabse tight') + '</span>' +
        '<span>' + (isOpen ? '20 candle' : 'sab ' + (res.max || 0)) + '</span></div>' +
      '<div class="count"><b class="num" id="sq-count">' + res.rows.length + '</b>' +
        '<span id="sq-note">stock · ' + res.pool + ' mein se (' + esc(s.tf) + ')' +
        (res.cut != null ? ' · cutoff ' + cutText(s.band, res.cut, res.scale) : '') + '</span></div>' +
    '</div>';

    html += '<div class="btnrow">' +
      '<button class="chip go" type="button" data-act="sq-view" data-v="tight"' +
        ' aria-pressed="' + (!isOpen) + '" style="flex:1 1 0;justify-content:center;min-height:38px">Tight ho raha</button>' +
      '<button class="chip go" type="button" data-act="sq-view" data-v="open"' +
        ' aria-pressed="' + isOpen + '" style="flex:1 1 0;justify-content:center;min-height:38px">Squeeze khul gaya</button>' +
    '</div>';

    html += '<div class="label">RESULT · WIDTH KE HISAAB SE</div>' +
      '<div id="sq-list">' + funnelList(st, res) + '</div><div class="spacer"></div>';
    return html;
  }

  /* ---------------- Breakout ---------------- */

  // Squeeze screen batati hai band kitni tight hai; ye batati hai kaun band
  // TOD chuka hai. Scanner har row ke saath haal ke breakout ki list bhejta
  // hai (r.ev), naya pehle: [d, b, k, rp, pp, t]
  //   d  row ke aakhri candle ke din se kitne Mon-Fri din pehle (-1 = 1D se bada TF)
  //   b  kitni candle pehle
  //   k  bits: 1 RSI upar, 2 RSI neeche, 4 HA close upar, 8 HA close neeche
  //   rp/pp  todne se theek pehle RSI / price band ka 100-candle percentile
  //   t  candle ka waqt HHMM (intraday)
  // Baaki sab -- kab, kya, kis taraf, kitna tight -- yahin phone par chhanta hai.
  var TRIGS = [
    { id: 'both', name: 'RSI + Price saath' },
    { id: 'rsi', name: 'RSI cross' },
    { id: 'price', name: 'Price close' }
  ];
  var BO_SCALES = [{ id: 'pre', name: 'todne se pehle' }].concat(SCALES.map(function (x) {
    return { id: x.id, name: 'abhi · ' + x.name };
  }));
  var BO_BANDS = BANDS.filter(function (x) { return x.id !== 'mid'; });
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Mon-Fri din 'from' se 'to' tak (from shaamil, to nahi) -- scanner ka
  // np.busday_count yahi ginta hai. Chhuttiyan dono taraf ek jaisi gini
  // jaati hain, isliye tareekh aur ginti ka jod hamesha sahi rehta hai.
  var busCache = {};
  function busdays(from, to) {
    var key = from + '|' + to;
    if (busCache[key] != null) return busCache[key];
    var a = Date.parse(from + 'T00:00:00Z'), b = Date.parse(to + 'T00:00:00Z');
    var n = 0;
    for (var t = a; t < b && n < 40; t += 86400000) {
      var wd = new Date(t).getUTCDay();
      if (wd !== 0 && wd !== 6) n++;
    }
    return (busCache[key] = (isNaN(a) || isNaN(b) || a > b) ? -1 : n);
  }

  function shortDate(iso) {
    return parseInt(iso.slice(8, 10), 10) + ' ' + MONTHS[parseInt(iso.slice(5, 7), 10) - 1];
  }

  function dayName(st, day) {
    var iso = st.days && st.days[day];
    var base = day === 0 ? 'Aaj' : day === 1 ? 'Kal' : day + ' din pehle';
    if (!iso) return base;
    // "Aaj/Kal" tabhi sach hai jab feed ka sabse naya din sach much aaj ho.
    var now = new Date();
    var today = now.getFullYear() + '-' + ('0' + (now.getMonth() + 1)).slice(-2) + '-' + ('0' + now.getDate()).slice(-2);
    return st.days[0] === today ? base + ' · ' + shortDate(iso) : shortDate(iso);
  }

  // Chip aur list ke liye chhota roop: Aaj, Kal, phir seedhi tareekh.
  function dayShort(st, day) {
    var full = dayName(st, day);
    var cut = full.split(' · ');
    return (cut.length > 1 && day > 1) ? cut[1] : cut[0];
  }

  function hhmm(t) {
    return t ? Math.floor(t / 100) + ':' + ('0' + (t % 100)).slice(-2) : '';
  }

  // Ek ghatna kis taraf ginti hai: 'up', 'dn' ya ''. 'both' ka matlab ek hi
  // candle par RSI aur HA close dono, ek hi taraf.
  function evSide(k, trig, side) {
    var up = trig === 'rsi' ? (k & 1) : trig === 'price' ? (k & 4) : (k & 5) === 5;
    var dn = trig === 'rsi' ? (k & 2) : trig === 'price' ? (k & 8) : (k & 10) === 10;
    if (up && side !== 'dn') return 'up';
    if (dn && side !== 'up') return 'dn';
    return '';
  }

  // Row par chhanni se guzarne wali sabse nayi ghatna, ya null.
  function boHit(st, r, b, side) {
    var ev = r.ev;
    if (!Array.isArray(ev) || !ev.length) return null;
    var need = -1;
    if (b.when === 'day') {
      var want = st.days && st.days[b.day];
      if (!want) return null;
      need = busdays(want, String(r.ts || '').slice(0, 10));
      if (need < 0) return null;
    }
    for (var i = 0; i < ev.length; i++) {
      var e = ev[i];
      if (b.when === 'day') {
        if (e[0] < 0) return null;
        if (b.span ? e[0] > need : e[0] !== need) continue;
      } else if (e[1] > b.bars) {
        break;  // naya pehle -- iske baad sab aur purane hain
      }
      var s = evSide(e[2], b.trig, side == null ? b.side : side);
      if (s) return { e: e, side: s };
    }
    return null;
  }

  function preKey(e, band) {
    var v = band === 'price' ? e[4] : band === 'both' ? ((e[3] < 0 || e[4] < 0) ? -1 : Math.max(e[3], e[4])) : e[3];
    return v < 0 ? null : v;
  }

  function whenText(st, r, e) {
    var time = hhmm(e[5]);
    if (e[0] < 0) return e[1] === 0 ? 'isi candle' : e[1] + ' candle pehle';
    var mine = String(r.ts || '').slice(0, 10);
    // Row ke din se e[0] Mon-Fri din peeche chalo -- wahi us candle ki tareekh.
    var ms = Date.parse(mine + 'T00:00:00Z');
    for (var left = e[0]; left > 0 && !isNaN(ms);) {
      ms -= 86400000;
      var wd = new Date(ms).getUTCDay();
      if (wd !== 0 && wd !== 6) left--;
    }
    var day = isNaN(ms) ? null : new Date(ms).toISOString().slice(0, 10);
    var di = day && st.days ? st.days.indexOf(day) : -1;
    var txt = di >= 0 ? dayShort(st, di) : (day ? shortDate(day) : e[0] + ' din pehle');
    return txt + (time ? ' ' + time : '');
  }

  function kindText(k, side) {
    var rsi = side === 'up' ? (k & 1) : (k & 2);
    var ha = side === 'up' ? (k & 4) : (k & 8);
    return rsi && ha ? 'RSI + HA close' : rsi ? 'RSI cross' : 'HA close';
  }

  // Ek timeframe: us TF ke har stock par chhanni, phir tightness se kram.
  function boOne(st) {
    var b = st.bo;
    var pool = st.universe.filter(function (r) { return r.tf === b.tf; });
    var ready = pool.some(function (r) { return Array.isArray(r.ev); });
    var hits = {}, up = 0, dn = 0;
    pool.forEach(function (r) {
      var any = boHit(st, r, b, '*');
      if (!any) return;
      // Ginti dono taraf ki hamesha -- taraf ka button isi se bharta hai.
      if (boHit(st, r, b, 'up')) up++;
      if (boHit(st, r, b, 'dn')) dn++;
      var h = boHit(st, r, b);
      if (h) hits[r.sym] = h;
    });

    var items;
    if (b.scale === 'pre') {
      items = pool.filter(function (r) { return hits[r.sym]; }).map(function (r) {
        return { r: r, hit: hits[r.sym], key: preKey(hits[r.sym].e, b.band) };
      }).sort(function (x, y) {
        var d = (x.key == null ? 999 : x.key) - (y.key == null ? 999 : y.key);
        return d || (x.hit.e[1] - y.hit.e[1]);
      });
    } else {
      // "Abhi" wale paimane Squeeze screen ke hi hain -- wahi rank, wahi kram.
      var all = { tf: b.tf, band: b.band, scale: b.scale, view: 'tight', top: 9999 };
      items = funnelRows(st, all, function (r) { return !!hits[r.sym]; }).rows.map(function (r) {
        return { r: r, hit: hits[r.sym], key: null };
      });
    }
    var max = items.length;
    var top = Math.max(1, Math.min(b.top || max, max || 1));
    return { rows: items.slice(0, top), max: max, pool: pool.length, up: up, dn: dn, ready: ready };
  }

  // Sab timeframe: ek hi stock kitne TF par, ek hi taraf, toota. Ek TF ka
  // breakout aam hai (15m par roz 80% stocks); kai TF ek saath kam hota hai.
  function boAll(st) {
    var b = st.bo;
    var by = {}, ready = false;
    st.universe.forEach(function (r) {
      if (Array.isArray(r.ev)) ready = true;
      var h = boHit(st, r, b, '*');
      if (!h) return;
      var g = by[r.sym] || (by[r.sym] = { sym: r.sym, up: [], dn: [] });
      g[h.side].push({ tf: r.tf, r: r, hit: h, key: preKey(h.e, b.band) });
    });
    var up = 0, dn = 0, items = [];
    Object.keys(by).forEach(function (sym) {
      var g = by[sym];
      // Jis taraf zyada TF hain wahi is stock ki taraf; barabar ho to bada TF.
      var side = g.up.length !== g.dn.length ? (g.up.length > g.dn.length ? 'up' : 'dn')
        : (Math.max.apply(null, g.up.map(function (x) { return tfRank(x.tf); })) >
           Math.max.apply(null, g.dn.map(function (x) { return tfRank(x.tf); })) ? 'up' : 'dn');
      var list = g[side].sort(function (x, y) { return tfRank(x.tf) - tfRank(y.tf); });
      if (list.length < 2) return;
      if (side === 'up') up++; else dn++;
      if (b.side !== '*' && b.side !== side) return;
      var keys = list.map(function (x) { return x.key; }).filter(function (v) { return v != null; });
      items.push({ sym: sym, side: side, list: list, key: keys.length ? Math.min.apply(null, keys) : null });
    });
    items.sort(function (x, y) {
      return (y.list.length - x.list.length) ||
        ((x.key == null ? 999 : x.key) - (y.key == null ? 999 : y.key));
    });
    var max = items.length;
    var top = Math.max(1, Math.min(b.top || max, max || 1));
    var syms = {};
    st.universe.forEach(function (r) { syms[r.sym] = 1; });
    return { rows: items.slice(0, top), max: max, pool: Object.keys(syms).length, up: up, dn: dn, ready: ready, all: true };
  }

  function boRows(st) {
    return st.bo.tf === 'all' ? boAll(st) : boOne(st);
  }

  function boEmpty(st, res) {
    var b = st.bo;
    if (!res.pool) return '<p class="empty">' + esc(b.tf) + ' ka data abhi feed mein nahi hai.</p>';
    if (!res.ready) return '<p class="empty">Breakout ka data agle scan ke baad aayega.</p>';
    if (b.when === 'day' && !res.all && ['2D', '3D', '1W', '1M', '6M'].indexOf(b.tf) >= 0) {
      return '<p class="empty">' + esc(b.tf) + ' par din nahi chalta -- wahan ek candle hi kai din ki hai. ' +
        'Upar "Candle" chuno.</p>';
    }
    return '<p class="empty">Is chhanni par koi stock nahi. ' +
      (b.trig === 'both' ? '"RSI cross" ya "Price close" akela dekho, ' : '') +
      'ya samay badhao.</p>';
  }

  function tightText(e, band) {
    var bits = [];
    if (band !== 'price' && e[3] >= 0) bits.push('RSI band ' + e[3] + ' pctl');
    if (band !== 'rsi' && e[4] >= 0) bits.push('price band ' + e[4] + ' pctl');
    return bits.length ? 'pehle ' + bits.join(' · ') : '';
  }

  function boList(st, res) {
    var b = st.bo;
    if (!res.rows.length) return boEmpty(st, res);
    if (res.all) {
      return res.rows.map(function (it) {
        var topTf = it.list[it.list.length - 1];
        return '<a class="row" href="#/stock/' + esc(it.sym) + '/' + esc(topTf.tf) + '">' +
          '<span class="grow">' +
            '<span class="name">' + esc(it.sym) + ' ' + sideTag(it.side === 'up' ? 'BUY' : 'SELL') + '</span>' +
            '<span class="tfs">' + it.list.map(function (x) {
              return '<span class="tag' + (x.key != null && x.key <= 20 ? ' sqz' : '') + '">' + esc(x.tf) + '</span>';
            }).join('') + '</span>' +
            '<span class="meta">' + esc(topTf.tf + ': ' + kindText(topTf.hit.e[2], it.side) + ' · ' +
              whenText(st, topTf.r, topTf.hit.e)) + '</span>' +
          '</span>' +
          '<span class="right"><span class="big num">' + it.list.length + '</span>' +
          '<span class="small">timeframe</span></span>' +
        '</a>';
      }).join('');
    }
    var band = bandOf(b.band);
    var wkey = band.abs === 'both' ? 'rsiw' : band.abs;
    return res.rows.map(function (it) {
      var r = it.r, e = it.hit.e;
      var pre = preKey(e, b.band);
      var now = r[wkey] == null ? '' : 'abhi ' + num(r[wkey], 1) + (wkey === 'prw' ? '%' : ' pts');
      var meta = [kindText(e[2], it.hit.side), whenText(st, r, e)].join(' · ');
      var sub = [tightText(e, b.band), now].filter(Boolean).join(' · ');
      var isPre = b.scale === 'pre';
      var big = isPre ? (pre == null ? '--' : String(pre)) : num(r[wkey], 1) + (wkey === 'prw' ? '%' : '');
      var frac = isPre ? (pre == null ? 1 : pre / 100) : Math.min(1, (r[wkey] || 0) / (wkey === 'prw' ? 40 : 50));
      return '<a class="row" href="#/stock/' + esc(r.sym) + '/' + esc(r.tf) + '">' +
        '<span class="grow">' +
          '<span class="name">' + esc(r.sym) + ' ' + sideTag(it.hit.side === 'up' ? 'BUY' : 'SELL') +
            (pre != null && pre <= 20 ? ' <span class="tag sqz">TIGHT SE</span>' : '') + '</span>' +
          '<span class="meta">' + esc(meta) + '</span>' +
          (sub ? '<span class="meta dim">' + esc(sub) + '</span>' : '') +
          '<span class="bar"><i style="width:' + Math.max(4, Math.round(frac * 100)) + '%"></i></span>' +
        '</span>' +
        '<span class="right"><span class="big num">' + big + '</span>' +
        '<span class="small">' + (isPre ? 'pctl pehle' : 'width abhi') + '</span></span>' +
      '</a>';
    }).join('');
  }

  function boNote(st, res) {
    return res.all
      ? res.max + ' stock do ya zyada timeframe par toote · ' + res.pool + ' mein se'
      : res.max + ' stock ne band toda · ' + res.pool + ' mein se (' + st.bo.tf + ')';
  }

  function viewBreakout(st) {
    var b = st.bo;
    var res = boRows(st);
    var tfs = (st.univTfs && st.univTfs.length) ? st.univTfs : st.feedTfs;
    var seg = function (act, items, chosen, small) {
      return '<div class="seg' + (small ? ' small' : '') + '">' + items.map(function (x) {
        return '<button type="button" data-act="' + act + '" data-v="' + x.id + '"' +
          ' aria-pressed="' + (x.id === chosen) + '">' + esc(x.name) + '</button>';
      }).join('') + '</div>';
    };
    var chip = function (act, v, on, text, cls) {
      return '<button class="chip' + (cls || '') + '" type="button" data-act="' + act + '" data-v="' + v + '"' +
        ' aria-pressed="' + on + '">' + esc(text) + '</button>';
    };

    var html = '<div class="chips scroll">' +
      chip('bo-tf', 'all', b.tf === 'all', 'Sab TF', ' go') +
      tfs.map(function (tf) { return chip('bo-tf', tf, tf === b.tf, tf); }).join('') + '</div>';

    // 1) Kab
    var day = b.when === 'day';
    html += '<div class="panel"><div class="panel-head"><span class="k">KAB TOOTA</span>' +
      '<span class="v">' + esc(day ? dayName(st, b.day) + (b.span && b.day > 0 ? ' se ab tak' : '')
        : (b.bars === 0 ? 'isi candle' : b.bars + ' candle tak')) + '</span></div>' +
      seg('bo-when', [{ id: 'day', name: 'Din' }, { id: 'bars', name: 'Candle' }], b.when) +
      '<div class="chips scroll inpanel">' + (day
        ? [0, 1, 2, 3].map(function (v) { return chip('bo-day', v, b.day === v, dayShort(st, v)); }).join('') +
          chip('bo-span', b.span ? '0' : '1', !!b.span, 'tab se ab tak', ' go')
        : [0, 1, 2, 3, 5].map(function (v) {
            return chip('bo-bars', v, b.bars === v, v === 0 ? 'Isi candle' : v + ' tak');
          }).join('')) +
      '</div></div>';

    // 2) Kya aur kis taraf. Taraf ke button khud ginti dikhate hain, aur
    // neeche ki patti batati hai bazaar us din kis taraf jhuka tha.
    var tot = res.up + res.dn;
    html += '<div class="panel"><div class="panel-head"><span class="k">KYA TOOTA</span>' +
      '<span class="v">' + (tot ? (res.up >= res.dn ? 'upar bhaari' : 'neeche bhaari') : '') + '</span></div>' +
      seg('bo-trig', TRIGS, b.trig) +
      seg('bo-side', [
        { id: '*', name: 'Dono taraf' },
        { id: 'up', name: 'Upar ' + res.up },
        { id: 'dn', name: 'Neeche ' + res.dn }
      ], b.side, true) +
      (tot ? '<div class="tilt"><i style="width:' + Math.round(res.up / tot * 100) + '%"></i></div>' : '') +
      '</div>';

    // 3) Kitna tight
    var top = Math.max(1, Math.min(b.top || res.max, res.max || 1));
    html += '<div class="panel"><div class="panel-head">' +
        '<label class="k" for="bo-range">SABSE TIGHT KITNE</label>' +
        '<span class="v num" id="bo-val">top ' + (res.max ? top : 0) + '</span></div>' +
      seg('bo-band', BO_BANDS, b.band) +
      (res.all ? '' : '<div class="chips scroll inpanel">' + BO_SCALES.map(function (x) {
        return chip('bo-scale', x.id, x.id === b.scale, x.name);
      }).join('') + '</div>') +
      '<input id="bo-range" type="range" data-act="bo-range" min="1"' +
        ' max="' + Math.max(1, res.max) + '" step="1" value="' + top + '">' +
      '<div class="ends"><span id="bo-note">' + esc(boNote(st, res)) + '</span></div>' +
    '</div>';

    html += '<div class="label">' + (res.all ? 'RESULT · ZYADA TIMEFRAME PEHLE'
        : b.scale === 'pre' ? 'RESULT · TODNE SE PEHLE SABSE TIGHT' : 'RESULT · ABHI SABSE TIGHT') + '</div>' +
      '<div id="bo-list">' + boList(st, res) + '</div><div class="spacer"></div>';
    return html;
  }

  // Stock ke panne par: is TF ke haal ke breakout.
  function evLines(st, u) {
    if (!u || !Array.isArray(u.ev) || !u.ev.length) return '';
    return '<div class="label">HAAL KE BREAKOUT · ' + esc(u.tf) + '</div>' + u.ev.slice(0, 6).map(function (e) {
      var bits = [];
      if (e[2] & 1) bits.push(['BUY', 'RSI cross']);
      if (e[2] & 2) bits.push(['SELL', 'RSI cross']);
      if (e[2] & 4) bits.push(['BUY', 'HA close']);
      if (e[2] & 8) bits.push(['SELL', 'HA close']);
      var side = bits[0][0];
      var same = bits.every(function (x) { return x[0] === side; });
      var what = same ? bits.map(function (x) { return x[1]; }).join(' + ')
        : bits.map(function (x) { return x[1] + ' ' + (x[0] === 'BUY' ? 'upar' : 'neeche'); }).join(', ');
      return '<div class="row"><span class="grow">' +
        '<span class="name">' + esc(what) + ' ' + (same ? sideTag(side) : '') + '</span>' +
        '<span class="meta">' + esc([whenText(st, u, e), tightText(e, 'both')].filter(Boolean).join(' · ')) + '</span>' +
        '</span></div>';
    }).join('');
  }

  /* ---------------- Filter ---------------- */

  function chipRow(act, values, chosen) {
    return values.map(function (v) {
      var on = chosen.indexOf(v) >= 0;
      return '<button class="chip" type="button" data-act="' + act + '" data-v="' + esc(v) + '"' +
        ' aria-pressed="' + on + '">' + esc(v) + '</button>';
    }).join('');
  }

  function viewFilter(st) {
    var f = st.filter;
    var html = '<div class="label">SETUP</div><div class="chips">' +
      '<button class="chip go" type="button" data-act="f-setup" data-v="*"' +
        ' aria-pressed="' + (!f.setups.length) + '">Saare</button>' +
      SETUPS.map(function (s) {
        var on = f.setups.indexOf(s.id) >= 0;
        return '<button class="chip" type="button" data-act="f-setup" data-v="' + esc(s.id) + '"' +
          ' aria-pressed="' + on + '">' + esc(s.name) + '</button>';
      }).join('') + '</div>';

    // Sirf wahi TF dikhao jo scanner asal mein scan karta hai. 5m kabhi
    // scan nahi hota -- uska chip hamesha 0 deta tha.
    var live = st.feedTfs && st.feedTfs.length ? st.feedTfs : INTRADAY.concat(HIGHER);
    var fi = INTRADAY.filter(function (t) { return live.indexOf(t) >= 0; });
    var fh = HIGHER.filter(function (t) { return live.indexOf(t) >= 0; });
    html += '<div class="label">TIMEFRAME</div>' +
      '<div class="chips"><button class="chip go" type="button" data-act="f-tf" data-v="*"' +
        ' aria-pressed="' + (!f.tfs.length) + '">Saare</button></div>' +
      (fi.length ? '<div class="sub">Intraday</div><div class="chips">' + chipRow('f-tf', fi, f.tfs) + '</div>' : '') +
      (fh.length ? '<div class="sub">Higher TF · EOD</div><div class="chips">' + chipRow('f-tf', fh, f.tfs) + '</div>' : '');

    html += '<div class="label">DIRECTION</div><div class="chips">' +
      ['*', 'BUY', 'SELL'].map(function (v) {
        return '<button class="chip' + (v === '*' ? ' go' : '') + '" type="button" data-act="f-side" data-v="' + v + '"' +
          ' aria-pressed="' + (f.side === v || (v === '*' && !f.side)) + '">' +
          (v === '*' ? 'Dono' : v) + '</button>';
      }).join('') + '</div>';

    // Absolute chhanni: sirf wahi alerts jinke stock ki RSI band itni
    // patli hai. Ye percentage se bilkul alag kaat deta hai.
    html += '<div class="label">BAND KI CHAUDAI · RSI</div><div class="chips">' +
      [[0, 'Koi bhi'], [25, '≤ 25 pts'], [20, '≤ 20 pts'], [15, '≤ 15 pts'], [12, '≤ 12 pts']]
        .map(function (p) {
          return '<button class="chip' + (p[0] === 0 ? ' go' : '') + '" type="button"' +
            ' data-act="f-width" data-v="' + p[0] + '"' +
            ' aria-pressed="' + ((f.maxWidth || 0) === p[0]) + '">' + esc(p[1]) + '</button>';
        }).join('') + '</div>';

    html += '<div class="label">SQUEEZE KE BAAD CROSS</div><div class="chips">' +
      [0, 2, 4, 999].map(function (v) {
        var name = v === 0 ? 'Usi candle' : (v === 999 ? 'Koi bhi' : v + ' tak');
        return '<button class="chip" type="button" data-act="f-bars" data-v="' + v + '"' +
          ' aria-pressed="' + (f.maxBars === v) + '">' + name + '</button>';
      }).join('') + '</div>';

    html += '<div class="btnrow">' +
      '<button class="btn ghost" type="button" data-act="f-reset">Reset</button>' +
      '<a class="btn wide" href="#/feed">' + st.alerts.length + ' alerts dikhao</a>' +
    '</div><div class="spacer"></div>';
    return html;
  }

  // TradingView app mein kholo, website par nahi.
  //
  // Android: intent:// seedha app ke package par jaata hai, app na ho to
  // browser_fallback_url website khol deta hai. Ye bharosemand hai.
  //
  // iOS: TradingView ne koi URL scheme publish nahi kiya hai, aur saada
  // https link app ko hand off karega ya nahi ye app ke universal links
  // par nirbhar hai. Isliye teen tareeke rakhe hain aur chunav Setup
  // screen par hai -- jo aapke phone par chale wahi rakh lo.
  function tvLink(sym) {
    var web = 'https://www.tradingview.com/chart/?symbol=NSE%3A' + encodeURIComponent(sym);
    if (/Android/i.test(navigator.userAgent)) {
      var intent = 'intent://www.tradingview.com/chart/?symbol=NSE%3A' +
        encodeURIComponent(sym) +
        '#Intent;scheme=https;package=com.tradingview.tradingviewapp;' +
        'S.browser_fallback_url=' + encodeURIComponent(web) + ';end';
      return 'href="' + esc(intent) + '"';
    }
    // href website par rehta hai taaki long-press se copy/share kaam kare;
    // tap ko app.js pakad kar chune hue tareeke se kholta hai.
    return 'href="' + esc(web) + '" rel="noopener" data-act="tv" data-v="' + esc(sym) + '"';
  }

  /* ---------------- Stock detail ---------------- */

  function viewStock(st, sym, tf) {
    var u = st.universe.filter(function (r) { return r.sym === sym && r.tf === tf; })[0];
    var mine = st.allAlerts.filter(function (a) { return a.sym === sym; })
      .sort(function (a, b) { return tfRank(a.tf) - tfRank(b.tf); });
    var here = mine.filter(function (a) { return a.tf === tf; });

    if (!u && !here.length) {
      return '<p class="empty">' + esc(sym) + ' ' + esc(tf) + ' ka data feed mein nahi hai.</p>';
    }

    var side = here.length ? here[0].side : '';
    var html = '<div class="wrap" style="padding-top:16px">' +
      '<div style="display:flex;align-items:flex-end;justify-content:space-between;gap:12px">' +
        '<div><div style="font-size:24px;font-weight:700;letter-spacing:-0.6px">' + esc(sym) + '</div>' +
        '<div class="stamp" style="margin-top:3px">NSE · F&amp;O · ' + esc(tf) + '</div></div>' +
        '<div style="text-align:right"><div style="font-size:22px;font-weight:600" class="num">' +
          num(u ? u.close : (here[0] && here[0].close)) + '</div>' +
          (side ? '<div style="margin-top:5px">' + sideTag(side) + '</div>' : '') +
        '</div></div></div>';

    if (u) {
      html += '<div class="kv">' +
        '<div><div class="k">RSI</div><div class="v num">' + num(u.rsi, 1) + '</div></div>' +
        '<div><div class="k">BAND PTS</div><div class="v num">' + num(u.rsiw) +
          (u.rwlo != null ? '<span class="lo"> / ' + num(u.rwlo) + '</span>' : '') +
          '</div></div>' +
        '<div><div class="k">LOW SE</div><div class="v num">' +
          num(u.rratio2 != null ? u.rratio2 : u.rratio, 2) + 'x</div></div>' +
        '<div><div class="k">100 CANDLE</div><div class="v num">' +
          num(u.rpctl, 0) + '</div></div>' +
      '</div>';
      html += '<div class="kv">' +
        '<div><div class="k">SQ%</div><div class="v num">' + num(u.sq, 1) + '</div></div>' +
        '<div><div class="k">PRICE BB%</div><div class="v num">' + num(u.prw) +
          (u.pwlo != null ? '<span class="lo"> / ' + num(u.pwlo) + '</span>' : '') +
          '</div></div>' +
        '<div><div class="k">LOW SE</div><div class="v num">' +
          num(u.pratio2 != null ? u.pratio2 : u.pratio, 2) + 'x</div></div>' +
        '<div><div class="k">100 CANDLE</div><div class="v num">' +
          num(u.ppctl, 0) + '</div></div>' +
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
      if (u.hab) bits.push('HA close upper BB ke <b>upar</b>');
      if (u.hbl) bits.push('HA close lower BB ke <b>neeche</b>');
      if (u.mbb_b) bits.push('Mid-BB ke <b>upar</b> close');
      if (u.mbb_s) bits.push('Mid-BB ke <b>neeche</b> close');
      if (bits.length) html += '<div class="note">' + bits.join('<br>') + '</div>';
      html += '<div class="note">Candle: ' + esc(u.ts) + '</div>';
    }

    if (here.length && here[0].entry) {
      html += '<div class="panel" style="background:#121A16;border-color:#23312B">' +
        '<div class="panel-head"><span class="k" style="color:#3DDC97">ENTRY TRIGGER</span></div>' +
        '<div style="margin-top:7px;font-size:14px;font-weight:600;line-height:1.45">' +
        (side === 'SELL' ? 'Candle ka low ' : 'Candle ka high ') +
        '<span class="num">' + num(here[0].entry) + '</span> break ho to lena</div></div>';
    }

    html += evLines(st, u);

    if (mine.length) {
      html += '<div class="label">ISKE ALERTS</div>' + mine.map(function (a) {
        return '<a class="row" href="#/stock/' + esc(sym) + '/' + esc(a.tf) + '">' +
          '<span class="badge-sq">' + esc(a.tf) + '</span>' +
          '<span class="grow"><span class="name">' + esc(setupName(a.setup)) + '</span>' +
          '<span class="meta">' + esc(sqzText(a.sqz_ago) || ('SQ% ' + num(a.sq, 1))) + '</span></span>' +
          (a.side ? sideTag(a.side) : '') + '</a>';
      }).join('');
    }

    html += '<div class="btnrow"><a class="btn wide" ' + tvLink(sym) + '>' +
      'TradingView mein kholo</a></div><div class="spacer"></div>';
    return html;
  }

  V.squeeze = viewSqueeze;
  V.breakout = viewBreakout;
  V.boRows = boRows;
  V.boList = boList;
  V.boNote = boNote;
  V.filter = viewFilter;
  V.stock = viewStock;
  V.funnelRows = funnelRows;
  V.funnelList = funnelList;
  V.cutText = cutText;
})(window);
