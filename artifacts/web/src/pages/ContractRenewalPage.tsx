// «Продовження умов» (/contract-renewal, #91): окрема сторінка кампанії (рішення власника 16.12.2026 — запускають
// Антон, графіковий, офіс-менеджери міст; кожен бачить лише фабрики свого доступу, без скоупу — усі разом).
// Сама кампанія — components/ContractRenewal.tsx.
import { PageHeader } from "../components/Layout";
import ContractRenewal from "../components/ContractRenewal";
import { useT } from "../lib/i18n";

export default function ContractRenewalPage() {
  const t = useT();
  return (
    <div>
      <PageHeader title={t("Продовження умов")}
        subtitle={t("Умови, що кінчаються до вибраної дати: аннекс до згенерованої умови, нова умова замість скана — на підпис одразу.")} />
      <ContractRenewal />
    </div>
  );
}
