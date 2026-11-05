// Daybook: draws the dated-page icon's paths on the 108 grid and prints them
// as JSON, for src/theme/iconMaster.ts (paste them there, then run
// node scripts/render-icons.mjs). Run: node scripts/icon-page.mjs
const f = (n) => String(Math.round(n * 100) / 100);
function page({ s, r = 6, cut = 12, top = 31, bottom = 81, left = 33, right = 75 }) {
  const ri = r - s;
  // Outer, clockwise; the bottom-right corner folded (cut).
  const outer = `M${f(left + r)} ${f(top)}H${f(right - r)}a${r} ${r} 0 0 1 ${r} ${r}V${f(bottom - cut)}L${f(right - cut)} ${f(bottom)}H${f(left + r)}a${r} ${r} 0 0 1 -${r} -${r}V${f(top + r)}a${r} ${r} 0 0 1 ${r} -${r}Z`;
  // Inner, counter-clockwise (a hole under the nonzero rule).
  const L = left + s, R = right - s, T = top + s, B = bottom - s;
  const diag = right + bottom - cut - s * Math.SQRT2; // inner x + y on the fold line
  const inner = `M${f(R - ri)} ${f(T)}H${f(L + ri)}a${f(ri)} ${f(ri)} 0 0 0 -${f(ri)} ${f(ri)}V${f(B - ri)}a${f(ri)} ${f(ri)} 0 0 0 ${f(ri)} ${f(ri)}H${f(diag - B)}L${f(R)} ${f(diag - R)}V${f(T + ri)}a${f(ri)} ${f(ri)} 0 0 0 -${f(ri)} -${f(ri)}Z`;
  return { outer, inner, L, R, T, B, ri };
}
function tabs({ w, top, bottom, xs }) {
  // Two quarter arcs, so the tab's top (27) is a point of the path, as the tests measure.
  const r = w / 2;
  return xs.map((x) => `M${f(x)} ${f(top + r)}a${f(r)} ${f(r)} 0 0 1 ${f(r)} -${f(r)}a${f(r)} ${f(r)} 0 0 1 ${f(r)} ${f(r)}V${f(bottom)}H${f(x)}Z`).join('');
}
function four({ x0, y0, w, h, t }) {
  // A geometric 4: stem on the right, crossbar low, a diagonal to the top of the stem; counter as a hole.
  const stemL = x0 + w * 0.55, stemR = stemL + t, barT = y0 + h * 0.62, barB = barT + t * 0.95, right = x0 + w;
  const outer = `M${f(stemL)} ${f(y0)}H${f(stemR)}V${f(barT)}H${f(right)}V${f(barB)}H${f(stemR)}V${f(y0 + h)}H${f(stemL)}V${f(barB)}H${f(x0)}V${f(barT)}Z`;
  const slope = (stemL - x0) / (barT - y0); // dx per dy of the outer diagonal
  const off = t / Math.sin(Math.atan2(barT - y0, stemL - x0));
  const ix = x0 + off; // inner diagonal at y = barT
  const iy = barT - (stemL - ix) / slope; // inner diagonal meets the stem
  const hole = ix < stemL && iy > y0 ? `M${f(stemL)} ${f(iy)}L${f(ix)} ${f(barT)}H${f(stemL)}Z` : '';
  return outer + hole;
}
function icon({ s, t, numBox }) {
  const p = page({ s });
  const header = `M${f(p.L)} 46V${f(p.T + p.ri)}a${f(p.ri)} ${f(p.ri)} 0 0 1 ${f(p.ri)} -${f(p.ri)}H${f(p.R - p.ri)}a${f(p.ri)} ${f(p.ri)} 0 0 1 ${f(p.ri)} ${f(p.ri)}V46Z`;
  const ink = p.outer + p.inner + tabs({ w: s + 0.5, top: 27, bottom: p.T, xs: [43, 65 - s - 0.5] }) + four({ ...numBox, t });
  return { ink, header };
}
const big = icon({ s: 3.5, t: 4.6, numBox: { x0: 44, y0: 51, w: 19, h: 24 } });
const small = icon({ s: 5, t: 6.5, numBox: { x0: 43, y0: 50.5, w: 21, h: 25 } });
console.log(JSON.stringify({ ICON_DAYS_PATH: big.ink, ICON_TODAY_PATH: big.header, ICON_SMALL_DAYS_PATH: small.ink, ICON_SMALL_TODAY_PATH: small.header }, null, 1));
