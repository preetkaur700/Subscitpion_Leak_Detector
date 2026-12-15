import jsPDF from "jspdf";

import autoTable from "jspdf-autotable";
import { normalizeCurrency } from "./currency";

export function exportPDF(payments) {
  const doc = new jsPDF();

  autoTable(doc, {
    head: [["Service", "Amount", "Currency"]],

    body: payments.map((p) => [p.service_name, p.amount, normalizeCurrency(p.currency)]),
  });

  doc.save("payments.pdf");
}
