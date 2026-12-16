import { test } from "node:test";
import assert from "node:assert/strict";
import { plIntWords, plAmountWords } from "./plWords.ts";

test("сума словами польською", () => {
  assert.equal(plIntWords(0), "zero");
  assert.equal(plIntWords(1), "jeden");
  assert.equal(plIntWords(12), "dwanaście");
  assert.equal(plIntWords(21), "dwadzieścia jeden");
  assert.equal(plIntWords(100), "sto");
  assert.equal(plIntWords(215), "dwieście piętnaście");
  assert.equal(plIntWords(850), "osiemset pięćdziesiąt");
  assert.equal(plIntWords(1000), "tysiąc");
  assert.equal(plIntWords(1001), "tysiąc jeden");
  assert.equal(plIntWords(2000), "dwa tysiące");
  assert.equal(plIntWords(5000), "pięć tysięcy");
  assert.equal(plIntWords(12000), "dwanaście tysięcy");
  assert.equal(plIntWords(22000), "dwadzieścia dwa tysiące");
  assert.equal(plIntWords(112500), "sto dwanaście tysięcy pięćset");
  assert.equal(plIntWords(1000000), "milion");
  assert.equal(plIntWords(2345678), "dwa miliony trzysta czterdzieści pięć tysięcy sześćset siedemdziesiąt osiem");
  assert.equal(plAmountWords(850), "osiemset pięćdziesiąt 00/100");
  assert.equal(plAmountWords(1234.5), "tysiąc dwieście trzydzieści cztery 50/100");
  assert.equal(plAmountWords(0.07), "zero 07/100");
  assert.equal(plAmountWords(19.999), "dwadzieścia 00/100");
});
