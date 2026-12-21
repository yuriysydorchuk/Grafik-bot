// Назва банку з номера рахунку для форм панелі (#86): перелік NBP (lib/bankCodes.ts) вантажиться окремим шматком
// лише коли вписано повний номер; змінився номер — назва підставляється заново.
import { useEffect } from "react";

// saved — номер, збережений у базі: поки в полі він (форма щойно відкрилась чи довантажилась), назву не чіпаємо
export function useBankAutofill(iban: string | null | undefined, saved: string | null | undefined, setName: (name: string) => void) {
  useEffect(() => {
    const v = iban ?? "";
    if (v === (saved ?? "") || v.replace(/\D/g, "").length < 26) return;
    let live = true;
    void import("./bankCodes").then(m => { const n = m.bankNameFromIban(v); if (live && n) setName(n); });
    return () => { live = false; };
  }, [iban]);
}
