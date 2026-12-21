// Офіційний перелік 16 воєводських відділень NFZ — джерело: nfz.gov.pl
// (Identyfikatory Oddziałów Wojewódzkich NFZ), звірено 31.08.2026.
export const NFZ_BRANCHES: string[] = [
  "Dolnośląski Oddział Narodowego Funduszu Zdrowia we Wrocławiu",
  "Kujawsko-Pomorski Oddział Narodowego Funduszu Zdrowia w Bydgoszczy",
  "Lubelski Oddział Narodowego Funduszu Zdrowia w Lublinie",
  "Lubuski Oddział Narodowego Funduszu Zdrowia w Zielonej Górze",
  "Łódzki Oddział Narodowego Funduszu Zdrowia w Łodzi",
  "Małopolski Oddział Narodowego Funduszu Zdrowia w Krakowie",
  "Mazowiecki Oddział Narodowego Funduszu Zdrowia w Warszawie",
  "Opolski Oddział Narodowego Funduszu Zdrowia w Opolu",
  "Podkarpacki Oddział Narodowego Funduszu Zdrowia w Rzeszowie",
  "Podlaski Oddział Narodowego Funduszu Zdrowia w Białymstoku",
  "Pomorski Oddział Narodowego Funduszu Zdrowia w Gdańsku",
  "Śląski Oddział Narodowego Funduszu Zdrowia w Katowicach",
  "Świętokrzyski Oddział Narodowego Funduszu Zdrowia w Kielcach",
  "Warmińsko-Mazurski Oddział Narodowego Funduszu Zdrowia w Olsztynie",
  "Wielkopolski Oddział Narodowego Funduszu Zdrowia w Poznaniu",
  "Zachodniopomorski Oddział Narodowego Funduszu Zdrowia w Szczecinie",
];

// Відділення NFZ за воєводством проживання (#86): одне відділення на воєводство. Приймає «lubelskie»,
// «Lubelskie», «woj. lubelskie», без діакритики; невідоме — null.
const nfzKey = (s: string) => s.toLocaleLowerCase("pl-PL").replace(/ł/g, "l").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/^woj(\.|ewodztwo)?\s*/, "").replace(/[^a-z]/g, "");
const NFZ_BY_VOIV: Record<string, string> = Object.fromEntries(NFZ_BRANCHES.map(b => {
  const adj = nfzKey(b.split(" Oddział")[0]!); // «Lubelski» → lubelski; «Kujawsko-Pomorski» → kujawskopomorski
  return [adj.replace(/i$/, "ie"), b];          // → lubelskie, kujawskopomorskie
}));
export function nfzForVoivodeship(v: string | null | undefined): string | null {
  return v ? NFZ_BY_VOIV[nfzKey(v)] ?? null : null;
}
