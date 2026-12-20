"use client";

import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { useSlideActive } from "@/components/deck/deck-context";
import { DeckLivingField } from "@/components/deck/living-field/DeckLivingField";
import { Slide } from "@/components/deck/Slide";
import { d11 } from "@/content/deck";
import "./Slide11.css";

/**
 * L11 · Monetización — viabilidad. Mundo marfil, registro calma. Estática.
 * A la izquierda el statement y las tres cifras; a la derecha el PUNTO DE
 * EQUILIBRIO dibujado: el costo mensual es una línea plana, los ingresos suben
 * con cada suscriptor, y se cruzan en ~15 (un diamante marca el cruce). Desde
 * ahí, la zona de ganancia. El gráfico es ilustrativo: usa solo las cifras de
 * la lámina (US$70 de costo, equilibrio en ~15).
 */
// Área de trazado en el viewBox 600×400: suscriptores 0..30 en x, US$ 0..140 en y.
const X0 = 48;
const X1 = 576;
const Y0 = 340;
const Y1 = 36;
const x = (subs: number) => X0 + (subs / 30) * (X1 - X0);
const y = (usd: number) => Y0 - (usd / 140) * (Y0 - Y1);
const COST = 70;
const EVEN = 15;

export function Slide11({ index }: { index: number }) {
  const active = useSlideActive(index);
  return (
    <Slide index={index} contentClassName="s11" backdrop={<DeckLivingField active={active} />}>
      <div className="s11__text">
        <DeckEyebrow>{d11.eyebrow}</DeckEyebrow>
        <h2 className="deck-title s11__statement">{d11.statement}</h2>
        <dl className="s11__figures">
          {d11.ledger.map((row) => (
            <div className="s11__figure" key={row.title}>
              <dt className="s11__num">{row.num}</dt>
              <dd className="s11__detail">
                <span className="s11__title">{row.title}</span>
                <span className="s11__body">{row.body}</span>
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <figure className="s11__chart">
        <svg
          viewBox="0 0 600 400"
          role="img"
          aria-label="Punto de equilibrio: los ingresos superan el costo mensual desde unos quince suscriptores"
        >
          {/* zona de ganancia: entre ingresos y costo, después del cruce */}
          <polygon
            className="s11__gain"
            points={`${x(EVEN)},${y(COST)} ${x(30)},${y(140)} ${x(30)},${y(COST)}`}
          />
          {/* ejes */}
          <line className="s11__axis" x1={X0} y1={Y0} x2={X1} y2={Y0} />
          <line className="s11__axis" x1={X0} y1={Y0} x2={X0} y2={Y1} />
          {/* guía vertical del cruce */}
          <line className="s11__guide" x1={x(EVEN)} y1={y(COST)} x2={x(EVEN)} y2={Y0} />
          {/* costo mensual: plano */}
          <line className="s11__cost" x1={X0} y1={y(COST)} x2={X1} y2={y(COST)} />
          {/* ingresos: suben con cada suscriptor */}
          <line className="s11__revenue" x1={X0} y1={Y0} x2={x(30)} y2={y(140)} />
          {/* el cruce */}
          <rect
            className="s11__even"
            x={x(EVEN) - 9}
            y={y(COST) - 9}
            width="18"
            height="18"
            rx="2.5"
            transform={`rotate(45 ${x(EVEN)} ${y(COST)})`}
          />

          <text className="s11__label s11__label--cost" x={X1} y={y(COST) + 26} textAnchor="end">
            Costo · US$70/mes
          </text>
          <text className="s11__label s11__label--rev" x={x(25)} y={y(128)} textAnchor="end">
            Ingresos
          </text>
          <text
            className="s11__label s11__label--gain"
            x={x(25)}
            y={y(COST) - 22}
            textAnchor="middle"
          >
            Ganancia
          </text>
          <text className="s11__tick" x={X0} y={Y0 + 28} textAnchor="middle">
            0
          </text>
          <text className="s11__tick s11__tick--even" x={x(EVEN)} y={Y0 + 28} textAnchor="middle">
            ~15
          </text>
          <text className="s11__tick" x={X1} y={Y0 + 28} textAnchor="end">
            suscriptores
          </text>
        </svg>
      </figure>
    </Slide>
  );
}
