// Сума словами польською для документів («Słownie złotych: osiemset pięćdziesiąt 00/100») — Dowód wypłaty (#87).
const UNITS = ["", "jeden", "dwa", "trzy", "cztery", "pięć", "sześć", "siedem", "osiem", "dziewięć"];
const TEENS = ["dziesięć", "jedenaście", "dwanaście", "trzynaście", "czternaście", "piętnaście", "szesnaście", "siedemnaście", "osiemnaście", "dziewiętnaście"];
const TENS = ["", "", "dwadzieścia", "trzydzieści", "czterdzieści", "pięćdziesiąt", "sześćdziesiąt", "siedemdziesiąt", "osiemdziesiąt", "dziewięćdziesiąt"];
const HUNDREDS = ["", "sto", "dwieście", "trzysta", "czterysta", "pięćset", "sześćset", "siedemset", "osiemset", "dziewięćset"];
// [1, 2–4 (крім 12–14), решта]
const GROUPS: [string, string, string][] = [["", "", ""], ["tysiąc", "tysiące", "tysięcy"], ["milion", "miliony", "milionów"], ["miliard", "miliardy", "miliardów"]];

function triple(n: number): string {
  const h = Math.floor(n / 100), t = Math.floor((n % 100) / 10), u = n % 10;
  const out = [HUNDREDS[h]];
  if (t === 1) out.push(TEENS[u]);
  else out.push(TENS[t], UNITS[u]);
  return out.filter(Boolean).join(" ");
}
function form(n: number, f: [string, string, string]): string {
  if (n === 1) return f[0];
  const t = n % 100, u = n % 10;
  return u >= 2 && u <= 4 && !(t >= 12 && t <= 14) ? f[1] : f[2];
}

/** Ціле число словами: 0 → «zero», 1000 → «tysiąc» (без «jeden», як у документах). */
export function plIntWords(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n === 0) return "zero";
  const parts: string[] = [];
  for (let g = 0; n > 0; g++, n = Math.floor(n / 1000)) {
    const chunk = n % 1000;
    if (!chunk) continue;
    const words = g > 0 && chunk === 1 ? GROUPS[g]![0] : [triple(chunk), g > 0 ? form(chunk, GROUPS[g]!) : ""].filter(Boolean).join(" ");
    parts.unshift(words);
  }
  return parts.join(" ");
}

/** «850,5» → «osiemset pięćdziesiąt 50/100» — злоті словами, гроші дробом. */
export function plAmountWords(amount: number): string {
  const grosze = Math.round(Math.abs(amount) * 100);
  return `${plIntWords(Math.floor(grosze / 100))} ${String(grosze % 100).padStart(2, "0")}/100`;
}
