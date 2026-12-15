// Коди країн з MRZ паспорта (ICAO 9303, 3 літери) → назва країни ПОЛЬСЬКОЮ
// (документи системи — польською) і каталог NATIONALITIES (routes/admin-api.ts,
// дзеркало web/src/lib/nationality.tsx). 11.10.2026: сирий код «UKR» зі скану
// йшов як є в анкету, бот-картку й плейсхолдер «Obywatelstwo» в умовах.
//
// OCR плутає цифри з літерами («P0L», «5RB», «8GR») — normalizeMrzCountry
// виправляє перед пошуком. Невідомий код → лишаємо як ввели (офіс поправить).

const MRZ_OCR_FIX: Record<string, string> = { "0": "O", "1": "I", "5": "S", "8": "B", "2": "Z" };
export const normalizeMrzCountry = (code: string | null): string | null =>
  code ? code.toUpperCase().replace(/[01582]/g, ch => MRZ_OCR_FIX[ch] ?? ch).replace(/</g, "") : null;

type Region = "ukraine" | "belarus" | "poland" | "moldova" | "romania" | "georgia" | "azerbaijan" | "turkey"
  | "eu_other" | "africa" | "latin_america" | "central_asia" | "south_asia" | "other";

// [назва польською, значення каталогу NATIONALITIES]
export const COUNTRIES: Record<string, [string, Region]> = {
  UKR: ["Ukraina", "ukraine"], BLR: ["Białoruś", "belarus"], POL: ["Polska", "poland"], MDA: ["Mołdawia", "moldova"],
  ROU: ["Rumunia", "romania"], ROM: ["Rumunia", "romania"], GEO: ["Gruzja", "georgia"], AZE: ["Azerbejdżan", "azerbaijan"], TUR: ["Turcja", "turkey"],
  // Центральна Азія
  KAZ: ["Kazachstan", "central_asia"], UZB: ["Uzbekistan", "central_asia"], KGZ: ["Kirgistan", "central_asia"],
  TJK: ["Tadżykistan", "central_asia"], TKM: ["Turkmenistan", "central_asia"],
  // Південна Азія
  IND: ["Indie", "south_asia"], NPL: ["Nepal", "south_asia"], BGD: ["Bangladesz", "south_asia"], PAK: ["Pakistan", "south_asia"],
  LKA: ["Sri Lanka", "south_asia"], BTN: ["Bhutan", "south_asia"],
  // ЄС / ЄЕЗ / Швейцарія (poland, romania — окремо вище)
  D: ["Niemcy", "eu_other"], DEU: ["Niemcy", "eu_other"], LTU: ["Litwa", "eu_other"], LVA: ["Łotwa", "eu_other"], EST: ["Estonia", "eu_other"],
  CZE: ["Czechy", "eu_other"], SVK: ["Słowacja", "eu_other"], HUN: ["Węgry", "eu_other"], BGR: ["Bułgaria", "eu_other"], HRV: ["Chorwacja", "eu_other"],
  SVN: ["Słowenia", "eu_other"], ITA: ["Włochy", "eu_other"], ESP: ["Hiszpania", "eu_other"], PRT: ["Portugalia", "eu_other"], FRA: ["Francja", "eu_other"],
  NLD: ["Holandia", "eu_other"], BEL: ["Belgia", "eu_other"], LUX: ["Luksemburg", "eu_other"], AUT: ["Austria", "eu_other"], IRL: ["Irlandia", "eu_other"],
  GRC: ["Grecja", "eu_other"], CYP: ["Cypr", "eu_other"], MLT: ["Malta", "eu_other"], SWE: ["Szwecja", "eu_other"], FIN: ["Finlandia", "eu_other"],
  DNK: ["Dania", "eu_other"], NOR: ["Norwegia", "eu_other"], ISL: ["Islandia", "eu_other"], LIE: ["Liechtenstein", "eu_other"], CHE: ["Szwajcaria", "eu_other"],
  // Європа поза ЄС
  GBR: ["Wielka Brytania", "other"], GBD: ["Wielka Brytania", "other"], GBN: ["Wielka Brytania", "other"], GBO: ["Wielka Brytania", "other"], GBS: ["Wielka Brytania", "other"],
  SRB: ["Serbia", "other"], BIH: ["Bośnia i Hercegowina", "other"], MKD: ["Macedonia Północna", "other"], ALB: ["Albania", "other"],
  MNE: ["Czarnogóra", "other"], RKS: ["Kosowo", "other"], XKX: ["Kosowo", "other"], RUS: ["Rosja", "other"], ARM: ["Armenia", "other"],
  // Африка
  NGA: ["Nigeria", "africa"], GHA: ["Ghana", "africa"], KEN: ["Kenia", "africa"], ZWE: ["Zimbabwe", "africa"], ZAF: ["Republika Południowej Afryki", "africa"],
  CMR: ["Kamerun", "africa"], EGY: ["Egipt", "africa"], MAR: ["Maroko", "africa"], TUN: ["Tunezja", "africa"], DZA: ["Algieria", "africa"],
  ETH: ["Etiopia", "africa"], UGA: ["Uganda", "africa"], TZA: ["Tanzania", "africa"], SEN: ["Senegal", "africa"], CIV: ["Wybrzeże Kości Słoniowej", "africa"],
  COD: ["Demokratyczna Republika Konga", "africa"], COG: ["Kongo", "africa"], AGO: ["Angola", "africa"], MOZ: ["Mozambik", "africa"], ZMB: ["Zambia", "africa"],
  RWA: ["Rwanda", "africa"], BDI: ["Burundi", "africa"], SDN: ["Sudan", "africa"], GIN: ["Gwinea", "africa"], MLI: ["Mali", "africa"], GMB: ["Gambia", "africa"],
  MWI: ["Malawi", "africa"], SSD: ["Sudan Południowy", "africa"], SOM: ["Somalia", "africa"], ERI: ["Erytrea", "africa"], DJI: ["Dżibuti", "africa"],
  LBY: ["Libia", "africa"], NAM: ["Namibia", "africa"], BWA: ["Botswana", "africa"], LSO: ["Lesotho", "africa"], SWZ: ["Eswatini", "africa"],
  NER: ["Niger", "africa"], TCD: ["Czad", "africa"], BFA: ["Burkina Faso", "africa"], TGO: ["Togo", "africa"], BEN: ["Benin", "africa"],
  SLE: ["Sierra Leone", "africa"], LBR: ["Liberia", "africa"], MDG: ["Madagaskar", "africa"], MUS: ["Mauritius", "africa"], GAB: ["Gabon", "africa"],
  GNQ: ["Gwinea Równikowa", "africa"], CAF: ["Republika Środkowoafrykańska", "africa"], MRT: ["Mauretania", "africa"], CPV: ["Republika Zielonego Przylądka", "africa"],
  // Латинська Америка
  COL: ["Kolumbia", "latin_america"], VEN: ["Wenezuela", "latin_america"], PER: ["Peru", "latin_america"], ARG: ["Argentyna", "latin_america"],
  BRA: ["Brazylia", "latin_america"], MEX: ["Meksyk", "latin_america"], CUB: ["Kuba", "latin_america"], ECU: ["Ekwador", "latin_america"],
  BOL: ["Boliwia", "latin_america"], CHL: ["Chile", "latin_america"], PRY: ["Paragwaj", "latin_america"], URY: ["Urugwaj", "latin_america"],
  DOM: ["Dominikana", "latin_america"], GTM: ["Gwatemala", "latin_america"], HND: ["Honduras", "latin_america"], SLV: ["Salwador", "latin_america"],
  NIC: ["Nikaragua", "latin_america"], CRI: ["Kostaryka", "latin_america"], PAN: ["Panama", "latin_america"],
  HTI: ["Haiti", "latin_america"], JAM: ["Jamajka", "latin_america"], TTO: ["Trynidad i Tobago", "latin_america"], GUY: ["Gujana", "latin_america"], SUR: ["Surinam", "latin_america"],
  // Решта світу
  PHL: ["Filipiny", "other"], VNM: ["Wietnam", "other"], IDN: ["Indonezja", "other"], THA: ["Tajlandia", "other"], MMR: ["Mjanma", "other"],
  MYS: ["Malezja", "other"], CHN: ["Chiny", "other"], MNG: ["Mongolia", "other"], KOR: ["Korea Południowa", "other"], JPN: ["Japonia", "other"], IRN: ["Iran", "other"],
  IRQ: ["Irak", "other"], SYR: ["Syria", "other"], AFG: ["Afganistan", "other"], ISR: ["Izrael", "other"], JOR: ["Jordania", "other"],
  LBN: ["Liban", "other"], USA: ["Stany Zjednoczone", "other"], CAN: ["Kanada", "other"], AUS: ["Australia", "other"], NZL: ["Nowa Zelandia", "other"],
  KHM: ["Kambodża", "other"], LAO: ["Laos", "other"], SGP: ["Singapur", "other"], TWN: ["Tajwan", "other"], HKG: ["Hongkong", "other"],
  SAU: ["Arabia Saudyjska", "other"], ARE: ["Zjednoczone Emiraty Arabskie", "other"], KWT: ["Kuwejt", "other"], QAT: ["Katar", "other"],
  YEM: ["Jemen", "other"], PSE: ["Palestyna", "other"], AND: ["Andora", "eu_other"], MCO: ["Monako", "other"], SMR: ["San Marino", "other"], VAT: ["Watykan", "other"],
  // Доповнення до повного списку держав (#85, 15.12.2026): громадянство в профілі — країна, не регіон
  GNB: ["Gwinea Bissau", "africa"], COM: ["Komory", "africa"], STP: ["Wyspy Świętego Tomasza i Książęca", "africa"], SYC: ["Seszele", "africa"],
  BHS: ["Bahamy", "latin_america"], BRB: ["Barbados", "latin_america"], BLZ: ["Belize", "latin_america"], ATG: ["Antigua i Barbuda", "latin_america"],
  DMA: ["Dominika", "latin_america"], GRD: ["Grenada", "latin_america"], KNA: ["Saint Kitts i Nevis", "latin_america"], LCA: ["Saint Lucia", "latin_america"],
  VCT: ["Saint Vincent i Grenadyny", "latin_america"], MDV: ["Malediwy", "south_asia"],
  PRK: ["Korea Północna", "other"], BHR: ["Bahrajn", "other"], OMN: ["Oman", "other"], BRN: ["Brunei", "other"], TLS: ["Timor Wschodni", "other"],
  FJI: ["Fidżi", "other"], PNG: ["Papua-Nowa Gwinea", "other"], WSM: ["Samoa", "other"], TON: ["Tonga", "other"], VUT: ["Vanuatu", "other"],
  SLB: ["Wyspy Salomona", "other"], KIR: ["Kiribati", "other"], FSM: ["Mikronezja", "other"], MHL: ["Wyspy Marshalla", "other"], PLW: ["Palau", "other"],
  NRU: ["Nauru", "other"], TUV: ["Tuvalu", "other"],
};

const NAME_TO_CODE = new Map<string, string>(Object.entries(COUNTRIES).map(([code, [name]]) => [name.toLowerCase(), code]));

/** Код з MRZ або вже назва → польська назва країни; невідоме — як ввели (trim) */
export function countryNamePl(raw: string | null | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  if (/^[A-Za-z0-9<]{1,3}$/.test(s)) {
    const code = normalizeMrzCountry(s);
    const hit = code ? COUNTRIES[code] : undefined;
    if (hit) return hit[0];
  }
  return s;
}

/** Код з MRZ або польська назва → значення каталогу NATIONALITIES; невідоме → null */
export function countryToCatalog(raw: string | null | undefined): Region | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const code = /^[A-Za-z0-9<]{1,3}$/.test(s) ? normalizeMrzCountry(s) : (NAME_TO_CODE.get(s.toLowerCase()) ?? null);
  return code && COUNTRIES[code] ? COUNTRIES[code][1] : null;
}

// Код ISO alpha-2 за кодом MRZ — для прапорця й назви країни мовою інтерфейсу (Intl.DisplayNames), #85
const A2 = "UKR:UA,BLR:BY,POL:PL,MDA:MD,ROU:RO,ROM:RO,GEO:GE,AZE:AZ,TUR:TR,KAZ:KZ,UZB:UZ,KGZ:KG,TJK:TJ,TKM:TM,IND:IN,NPL:NP,BGD:BD,PAK:PK,LKA:LK,BTN:BT,"
  + "D:DE,DEU:DE,LTU:LT,LVA:LV,EST:EE,CZE:CZ,SVK:SK,HUN:HU,BGR:BG,HRV:HR,SVN:SI,ITA:IT,ESP:ES,PRT:PT,FRA:FR,NLD:NL,BEL:BE,LUX:LU,AUT:AT,IRL:IE,GRC:GR,CYP:CY,"
  + "MLT:MT,SWE:SE,FIN:FI,DNK:DK,NOR:NO,ISL:IS,LIE:LI,CHE:CH,GBR:GB,GBD:GB,GBN:GB,GBO:GB,GBS:GB,SRB:RS,BIH:BA,MKD:MK,ALB:AL,MNE:ME,RKS:XK,XKX:XK,RUS:RU,ARM:AM,"
  + "NGA:NG,GHA:GH,KEN:KE,ZWE:ZW,ZAF:ZA,CMR:CM,EGY:EG,MAR:MA,TUN:TN,DZA:DZ,ETH:ET,UGA:UG,TZA:TZ,SEN:SN,CIV:CI,COD:CD,COG:CG,AGO:AO,MOZ:MZ,ZMB:ZM,RWA:RW,BDI:BI,"
  + "SDN:SD,GIN:GN,MLI:ML,GMB:GM,MWI:MW,SSD:SS,SOM:SO,ERI:ER,DJI:DJ,LBY:LY,NAM:NA,BWA:BW,LSO:LS,SWZ:SZ,NER:NE,TCD:TD,BFA:BF,TGO:TG,BEN:BJ,SLE:SL,LBR:LR,MDG:MG,"
  + "MUS:MU,GAB:GA,GNQ:GQ,CAF:CF,MRT:MR,CPV:CV,COL:CO,VEN:VE,PER:PE,ARG:AR,BRA:BR,MEX:MX,CUB:CU,ECU:EC,BOL:BO,CHL:CL,PRY:PY,URY:UY,DOM:DO,GTM:GT,HND:HN,SLV:SV,"
  + "NIC:NI,CRI:CR,PAN:PA,HTI:HT,JAM:JM,TTO:TT,GUY:GY,SUR:SR,PHL:PH,VNM:VN,IDN:ID,THA:TH,MMR:MM,MYS:MY,CHN:CN,MNG:MN,KOR:KR,JPN:JP,IRN:IR,IRQ:IQ,SYR:SY,AFG:AF,"
  + "ISR:IL,JOR:JO,LBN:LB,USA:US,CAN:CA,AUS:AU,NZL:NZ,KHM:KH,LAO:LA,SGP:SG,TWN:TW,HKG:HK,SAU:SA,ARE:AE,KWT:KW,QAT:QA,YEM:YE,PSE:PS,AND:AD,MCO:MC,SMR:SM,VAT:VA,"
  + "GNB:GW,COM:KM,STP:ST,SYC:SC,BHS:BS,BRB:BB,BLZ:BZ,ATG:AG,DMA:DM,GRD:GD,KNA:KN,LCA:LC,VCT:VC,MDV:MV,PRK:KP,BHR:BH,OMN:OM,BRN:BN,TLS:TL,FJI:FJ,PNG:PG,WSM:WS,"
  + "TON:TO,VUT:VU,SLB:SB,KIR:KI,FSM:FM,MHL:MH,PLW:PW,NRU:NR,TUV:TV";
const CODE_A2 = new Map<string, string>(A2.split(",").map(p => p.split(":") as [string, string]));
/** Польська назва країни (або код MRZ) → ISO alpha-2 («Zimbabwe» → «ZW»); невідоме → null */
export function countryA2(raw: string | null | undefined): string | null {
  const code = NAME_TO_CODE.get(canonicalCountry(raw).toLowerCase());
  return (code && CODE_A2.get(code)) ?? null;
}
/** Регіони каталогу з однією країною: громадянство-регіон однозначно дає країну (#85) */
const REGION_COUNTRY: Record<string, string> = {
  ukraine: "Ukraina", belarus: "Białoruś", poland: "Polska", moldova: "Mołdawia", romania: "Rumunia", georgia: "Gruzja", azerbaijan: "Azerbejdżan", turkey: "Turcja",
};
export const countryOfRegion = (region: string | null | undefined): string | null => (region && REGION_COUNTRY[region]) || null;

/** Унікальні польські назви, відсортовані по-польськи — для випадаючого списку в анкеті */
export const COUNTRY_NAMES: readonly string[] = [...new Set(Object.values(COUNTRIES).map(([name]) => name))].sort((a, b) => a.localeCompare(b, "pl"));
/** Найчастіші в агенції — згори списку */
export const COUNTRY_NAMES_TOP: readonly string[] = ["Ukraina", "Białoruś", "Mołdawia", "Gruzja", "Polska", "Kazachstan", "Uzbekistan", "Indie", "Nepal", "Kolumbia"];
const KNOWN = new Map(COUNTRY_NAMES.map(n => [n.toLowerCase(), n]));
export const isKnownCountry = (name: string): boolean => KNOWN.has(name.trim().toLowerCase());
/** Код MRZ або назва в будь-якому регістрі → точна назва зі списку (для select-а); невідоме → "" */
export const canonicalCountry = (raw: string | null | undefined): string => KNOWN.get(countryNamePl(raw).toLowerCase()) ?? "";

// Громадянство у формі ZUS (прикметник: «ukraińskie», не «Ukraina») — довідник
// Obywatelstwa_ZUS.csv (26.10.2026, 152 позиції), ключ — польська назва країни
// з COUNTRIES. Країни поза довідником ZUS (Bhutan, Tajwan, Hongkong…) — назва як є.
export const CITIZENSHIP_ZUS: Record<string, string> = {
  "Afganistan": "afgańskie", "Albania": "albańskie", "Algieria": "algierskie", "Andora": "andorskie", "Angola": "angolskie",
  "Antigua i Barbuda": "antiguaskie i barbudzkie", "Arabia Saudyjska": "saudyjskie", "Argentyna": "argentyńskie", "Armenia": "armeńskie",
  "Australia": "australijskie", "Austria": "austriackie", "Azerbejdżan": "azerbejdżańskie", "Bahamy": "bahamskie", "Bahrajn": "bahrajskie",
  "Bangladesz": "banglijskie", "Barbados": "barbadoskie", "Belgia": "belgijskie", "Belize": "belizeskie", "Benin": "benińskie",
  "Białoruś": "białoruskie", "Boliwia": "boliwijskie", "Bośnia i Hercegowina": "bośniackie", "Botswana": "botswańskie", "Brazylia": "brazylijskie",
  "Brunei": "brunejskie", "Bułgaria": "bułgarskie", "Burkina Faso": "burkińskie", "Burundi": "burundyjskie", "Chile": "chilijskie",
  "Chiny": "chińskie", "Chorwacja": "chorwackie", "Cypr": "cypryjskie", "Czad": "czadyjskie", "Czarnogóra": "czarnogórskie", "Czechy": "czeskie",
  "Dania": "duńskie", "Egipt": "egipskie", "Ekwador": "ekwadorskie", "Erytrea": "erytrejskie", "Estonia": "estońskie", "Etiopia": "etiopskie",
  "Fidżi": "fidżyjskie", "Filipiny": "filipińskie", "Finlandia": "fińskie", "Francja": "francuskie", "Gambia": "gambijskie", "Ghana": "ghańskie",
  "Grecja": "greckie", "Gruzja": "gruzińskie", "Gwatemala": "gwatemalskie", "Gwinea": "gwinejskie", "Haiti": "haitańskie", "Hiszpania": "hiszpańskie",
  "Holandia": "holenderskie", "Honduras": "honduraskie", "Indie": "indyjskie", "Indonezja": "indonezyjskie", "Irak": "irackie", "Iran": "irańskie",
  "Irlandia": "irlandzkie", "Islandia": "islandzkie", "Izrael": "izraelskie", "Jamajka": "jamajskie", "Japonia": "japońskie", "Jemen": "jemeńskie",
  "Jordania": "jordańskie", "Kambodża": "kambodżańskie", "Kamerun": "kameruńskie", "Kanada": "kanadyjskie", "Katar": "katarskie",
  "Kazachstan": "kazachskie", "Kenia": "kenijskie", "Kirgistan": "kirgiskie", "Kolumbia": "kolumbijskie", "Kongo": "kongijskie",
  "Korea Południowa": "południowokoreańskie", "Kosowo": "kosowskie", "Kostaryka": "kostarykańskie", "Kuba": "kubańskie", "Kuwejt": "kuwejckie",
  "Laos": "laotańskie", "Liban": "libańskie", "Libia": "libijskie", "Litwa": "litewskie", "Luksemburg": "luksemburskie", "Łotwa": "łotewskie",
  "Macedonia": "macedońskie", "Madagaskar": "madagaskarskie", "Malezja": "malezyjskie", "Malta": "maltańskie", "Maroko": "marokańskie",
  "Mauretania": "mauretańskie", "Meksyk": "meksykańskie", "Mołdawia": "mołdawskie", "Monako": "monakijskie", "Mongolia": "mongolskie",
  "Mozambik": "mozambickie", "Nepal": "nepalskie", "Niemcy": "niemieckie", "Niger": "nigerskie", "Nigeria": "nigeryjskie",
  "Nikaragua": "nikaraguańskie", "Norwegia": "norweskie", "Nowa Zelandia": "nowozelandzkie", "Oman": "omańskie", "Pakistan": "pakistańskie",
  "Panama": "panamskie", "Papua-Nowa Gwinea": "papuaskie", "Paragwaj": "paragwajskie", "Peru": "peruwiańskie", "Polska": "polskie",
  "Portugalia": "portugalskie", "Republika Środkowoafrykańska": "środkowoafrykańskie", "Rosja": "rosyjskie", "Rumunia": "rumuńskie",
  "Rwanda": "rwandyjskie", "Salwador": "salwadorskie", "San Marino": "sanmaryńskie", "Senegal": "senegalskie", "Serbia": "serbskie",
  "Seszele": "seszelskie", "Słowacja": "słowackie", "Słowenia": "słoweńskie", "Somalia": "somalijskie", "Sri Lanka": "lankijskie",
  "Stany Zjednoczone": "amerykańskie", "Sudan": "sudańskie", "Syria": "syryjskie", "Szwajcaria": "szwajcarskie", "Szwecja": "szwedzkie",
  "Tadżykistan": "tadżyckie", "Tajlandia": "tajlandzkie", "Tanzania": "tanzańskie", "Togo": "togijskie", "Tunezja": "tunezyjskie",
  "Turcja": "tureckie", "Turkmenistan": "turkmeńskie", "Uganda": "ugandyjskie", "Ukraina": "ukraińskie", "Urugwaj": "urugwajskie",
  "Uzbekistan": "uzbeckie", "Watykan": "watykańskie", "Wenezuela": "wenezuelskie", "Węgry": "węgierskie", "Wielka Brytania": "brytyjskie",
  "Wietnam": "wietnamskie", "Włochy": "włoskie", "Wybrzeże Kości Słoniowej": "iworyjskie", "Zambia": "zambijskie", "Zimbabwe": "zimbabwe",
  "Zjednoczone Emiraty Arabskie": "emirackie", "Macedonia Północna": "macedońskie",
  "Bezpaństwowiec": "bezpaństwowiec",
};

/** Код MRZ або назва країни → громадянство у формі ZUS («UKR»/«Ukraina» → «ukraińskie»); невідоме — назва країни */
export function citizenshipZus(raw: string | null | undefined): string {
  const name = countryNamePl(raw);
  return CITIZENSHIP_ZUS[name] ?? CITIZENSHIP_ZUS[canonicalCountry(name)] ?? name;
}
