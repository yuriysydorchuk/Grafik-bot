import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlaceholder, extractPlaceholderKeys, substitutePlaceholders, missingFields } from "./contracts.ts";

// Чисті юніти рушія підстановки {%Плейсхолдер%} (формат реального архіву
// HrAppka, план worker-docs-signing Додаток A) — без БД.

test("parsePlaceholder: розділяє ключ і модифікатор (останній «токен» data:/format:/język:)", () => {
  assert.deepEqual(parsePlaceholder("Data urodzenia"), { key: "Data urodzenia", modifier: null });
  assert.deepEqual(parsePlaceholder("Data urodzenia data:(d.m.Y)"), { key: "Data urodzenia", modifier: "data:(d.m.Y)" });
  assert.deepEqual(parsePlaceholder("Ankieta student format:tak_nie"), { key: "Ankieta student", modifier: "format:tak_nie" });
  assert.deepEqual(parsePlaceholder("Czynności język:en"), { key: "Czynności", modifier: "język:en" });
  assert.deepEqual(parsePlaceholder("Rachunek pracownika format:iban"), { key: "Rachunek pracownika", modifier: "format:iban" });
});

test("extractPlaceholderKeys: витягує унікальні базові ключі з HTML", () => {
  const html = "<p>{%Imię%} {%Nazwisko%}, {%Data urodzenia data:(d.m.Y)%}. {%Imię%} ще раз.</p>";
  assert.deepEqual(extractPlaceholderKeys(html).sort(), ["Data urodzenia", "Imię", "Nazwisko"]);
});

test("substitutePlaceholders: підставляє дані, форматує data:/format:tak_nie, HTML-екранує значення", () => {
  const html = "<p>{%Imię%} {%Data urodzenia data:(d.m.Y)%} {%Ankieta student format:tak_nie%}</p>";
  const out = substitutePlaceholders(html, { "Imię": "Jan <script>", "Data urodzenia": "2000-05-14", "Ankieta student": "Tak" });
  assert.match(out, /Jan &lt;script&gt;/);
  assert.match(out, /14\.05\.2000/);
  assert.match(out, /Tak(?!.*Nie)/s);
});

test("substitutePlaceholders: підпис-плейсхолдери підставляють <img>, не екранують і не позначаються бракуючими", () => {
  const html = "<div>{%Podpis odręczny pracownika%}</div><div>{%Podpis odręczny pracodawcy%}</div>";
  const unsigned = substitutePlaceholders(html, {});
  assert.doesNotMatch(unsigned, /<img/);

  const signed = substitutePlaceholders(html, {}, {
    workerSignatureDataUrl: "data:image/png;base64,AAA", companyStampDataUrl: "data:image/png;base64,BBB",
  });
  assert.match(signed, /<img src="data:image\/png;base64,AAA"/);
  assert.match(signed, /<img src="data:image\/png;base64,BBB"/);
});

test("підпис керівника в BHP (#30): окремий плейсхолдер — не печатка фірми й не підпис працівника; у старих пакетах не «бракує даних»", () => {
  const box = '<div style="width: 260px; border: 1px dashed #ccc; background-color: #fafafa;">{%Podpis kierownika BHP%}</div>';
  const html = `${box}<div>{%Podpis odręczny pracownika%}</div>`;
  // до фінального підпису — порожній бокс, навіть коли працівник і фірма вже підписали
  const before = substitutePlaceholders(html, {}, { workerSignatureDataUrl: "data:image/png;base64,AAA", companyStampDataUrl: "data:image/png;base64,BBB" });
  assert.doesNotMatch(before, /BBB/);
  assert.match(before, /dashed/);
  const after = substitutePlaceholders(html, {}, { workerSignatureDataUrl: "data:image/png;base64,AAA", supervisorSignatureDataUrl: "data:image/png;base64,CCC" });
  assert.match(after, /<img src="data:image\/png;base64,CCC"/);
  assert.doesNotMatch(after, /dashed/, "рамка боксу знімається разом з підставленням підпису");
  // снапшот даних пакета, згенерованого до появи плейсхолдера, ключа не має — генерація/підпис не падають
  assert.deepEqual(missingFields({ "Imię": "Jan" }, ["Imię", "Podpis kierownika BHP", "Podpis odręczny pracodawcy", "Podpis odręczny pracownika", "Stanowisko"]), ["Stanowisko"]);
});

test("missingFields: лише ключі, ВІДСУТНІ у словнику (undefined) — не порожні рядки", () => {
  const data = { "Imię": "Jan", "Nazwisko": "", "Wynagrodzenie słownie": undefined as unknown as string };
  delete (data as Record<string, string>)["Wynagrodzenie słownie"];
  assert.deepEqual(missingFields(data, ["Imię", "Nazwisko", "Wynagrodzenie słownie"]), ["Wynagrodzenie słownie"]);
});

test("substitutePlaceholders: język:xx бере перекладене значення з data за повним плейсхолдером, фолбек — польське", () => {
  const html = "<p>{%Czynności%} / {%Czynności język:uk%} / {%Stanowisko język:ru%}</p>";
  const out = substitutePlaceholders(html, { "Czynności": "sortowanie owoców", "Czynności język:uk": "сортування фруктів", "Stanowisko": "Wózkowy" });
  assert.match(out, /sortowanie owoców \/ сортування фруктів \/ Wózkowy/);
});
