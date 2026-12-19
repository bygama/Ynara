import "./Receipt.css";

type Props = {
  title: string;
  period: string;
  rows: readonly (readonly [label: string, amount: string])[];
  total: string;
  due: string;
};

/** Factura o resumen, de los que salen de una impresora de tickets. */
export function Receipt({ title, period, rows, total, due }: Props) {
  return (
    <div className="receipt">
      <b>{title}</b>
      <span>{period}</span>
      <hr />
      {rows.map(([label, amount]) => (
        <p key={label}>
          <span>{label}</span>
          <span>{amount}</span>
        </p>
      ))}
      <hr />
      <p className="receipt-total">
        <span>TOTAL</span>
        <span>{total}</span>
      </p>
      <em>{due}</em>
      {/* el código de barras es una sola línea gorda cortada en pedacitos */}
      <svg viewBox="0 0 137 54" aria-hidden="true">
        <path
          d="M0 27H137"
          stroke="currentColor"
          strokeWidth="54"
          strokeDasharray="2 2 4 2 2 3 1 2 3 2 5 3 2 2 1 3 4 2 2 2 3 4 1 2 2 2 5 2 2 3 3 2 1 2 4 3 2 2 2 2 3 3 1 2 5 2 2 2 3 2 1 3 4 2 2 2"
        />
      </svg>
    </div>
  );
}
