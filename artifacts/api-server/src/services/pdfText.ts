// Текст і кількість зображень PDF — для звірки «перерендер не змінив змісту» (зміна підписанта фірми,
// restampCompanySignature у services/contracts.ts). Текст — без пробільних символів: той самий HTML, зібраний
// іншою версією Chromium, ріже рядки й слова на шматки інакше, а літери лишаються ті самі.
export async function pdfTextAndImages(data: Uint8Array): Promise<{ text: string; images: number }> {
  const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const imageOps = new Set(Object.entries(OPS).filter(([k]) => /^paint.*Image/.test(k)).map(([, v]) => v as number));
  const task = getDocument({ data: new Uint8Array(data), useSystemFonts: true, disableFontFace: true });
  try {
    const doc = await task.promise;
    let text = ""; let images = 0;
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      for (const item of (await page.getTextContent()).items) if ("str" in item) text += item.str;
      images += (await page.getOperatorList()).fnArray.filter((fn: number) => imageOps.has(fn)).length;
    }
    return { text: text.normalize("NFC").replace(/\s+/g, ""), images };
  } finally {
    await task.destroy().catch(() => {});
  }
}
