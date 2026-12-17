import { normalizeCurrency } from "./currency";

export function exportCSV(payments) {
  const rows = [["Service", "Amount", "Currency"]];

  payments.forEach((p) => {
    rows.push([p.service_name, p.amount, normalizeCurrency(p.currency)]);
  });

  const csv = rows
    .map((r) => r.join(","))

    .join("\n");

  const blob = new Blob([csv]);

  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");

  a.href = url;

  a.download = "payments.csv";

  a.click();
}
