// Назва банку з номера рахунку для форм панелі (#86): перелік NBP (lib/bankCodes.ts) вантажиться окремим шматком
// лише коли вписано повний номер; змінився номер — назва підставляється заново.
import { useEffect, useRef } from "react";

// saved — номер, збережений у базі: поки в полі він (форма щойно відкрилась чи довантажилась), назву не чіпаємо;
// якщо ж назву вже підставили під інший номер, а людина повернула збережений — назва знову за збереженим номером
export function useBankAutofill(iban: string | null | undefined, saved: string | null | undefined, setName: (name: string) => void) {
  const filled = useRef(false);
  useEffect(() => {
    const v = iban ?? "";
    if (v === (saved ?? "") && !filled.current) return;
    if (v.replace(/\D/g, "").length < 26) return;
    let live = true;
    void import("./bankCodes").then(m => { const n = m.bankNameFromIban(v); if (live && n) { setName(n); filled.current = true; } });
    return () => { live = false; };
  }, [iban]);
}
