/* 纯工具与 DOM 小工具（无业务状态） */
export function el(i) {
    return document.getElementById(i);
}

export function qs(s) {
    return document.querySelectorAll(s);
}

export function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
}

export function fmt(v) {
    return v == null ? '—' : (v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
}

export function sgn(v) {
    return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
}

export function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function rgba(h, a) {
    const n = parseInt(h.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
}

export function chShort(f) {
    return (f / 1e6).toFixed(2);
}

export function chBand(f) {
    return (f / 1e6) < 191 ? 'L' : 'C';
}

export function hsl(h, s, l) {
    s = clamp(s, 0, 100) / 100;
    l = clamp(l, 0, 100) / 100;
    var c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2, r, g, b;
    if (h < 60) {
        r = c;
        g = x;
        b = 0;
    } else if (h < 120) {
        r = x;
        g = c;
        b = 0;
    } else if (h < 180) {
        r = 0;
        g = c;
        b = x;
    } else if (h < 240) {
        r = 0;
        g = x;
        b = c;
    } else if (h < 300) {
        r = x;
        g = 0;
        b = c;
    } else {
        r = c;
        g = 0;
        b = x;
    }

    function q(v) {
        var n = Math.round((v + m) * 255).toString(16);
        return n.length < 2 ? '0' + n : n;
    }

    return '#' + q(r) + q(g) + q(b);
}

export function h2h(hex) {
    var n = parseInt(hex.slice(1), 16), r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), h = 0, s = 0, l = (mx + mn) / 2;
    if (mx !== mn) {
        var d = mx - mn;
        s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
        if (mx === r) h = (g - b) / d + (g < b ? 6 : 0); else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
        h *= 60;
    }
    return [h, s * 100, l * 100];
}

export function pv(str) {
    var o = [], p = String(str).split(','), i, s, star, v, n, j;
    for (i = 0; i < p.length; i++) {
        s = p[i].replace(/\s/g, '');
        if (s === '') {
            o.push(null);
            continue;
        }
        star = s.indexOf('*');
        if (star > 0) {
            v = parseFloat(s.substring(0, star));
            n = parseInt(s.substring(star + 1), 10);
            if (!isFinite(n) || n < 1) n = 1;
            for (j = 0; j < n; j++) o.push(v);
        } else {
            v = parseFloat(s);
            o.push(isFinite(v) ? v : null);
        }
    }
    while (o.length < 9) o.push(null);
    return o.slice(0, 9);
}

export function ab(n) {
    n = String(n);
    if (n.indexOf('PORT-') === 0) return n.slice(5);
    if (n.indexOf('AMPLIFIER-') === 0) return n.slice(10);
    return n;
}

export const raf = window.requestAnimationFrame
    ? function (f) {
        return requestAnimationFrame(f);
    }
    : function (f) {
        return setTimeout(f, 16);
    };
export const caf = window.cancelAnimationFrame
    ? function (id) {
        cancelAnimationFrame(id);
    }
    : function (id) {
        clearTimeout(id);
    };

let TT = 0;

export function toast(m, ul, uf) {
    const e = el('toast');
    if (!e) return;
    e.innerHTML = '<span>' + esc(m) + '</span>';
    if (ul) {
        const b = document.createElement('button');
        b.textContent = ul;
        b.onclick = function () {
            e.className = 'toast';
            uf();
        };
        e.appendChild(b);
    }
    e.className = 'toast show';
    clearTimeout(TT);
    TT = setTimeout(function () {
        e.className = 'toast';
    }, ul ? 6000 : 2300);
}

/* 释放 toast 定时器与按钮闭包（卸载 / dispose 时调用） */
export function clearToast() {
    clearTimeout(TT);
    TT = 0;
    const e = el('toast');
    if (e) {
        e.className = 'toast';
        e.innerHTML = '';
    }
}
