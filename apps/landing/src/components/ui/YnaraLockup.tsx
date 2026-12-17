import type { CSSProperties } from "react";
import { useId } from "react";
import { YnaraSymbol } from "./YnaraMark";

type Tone = "dark" | "light";

/*
 * Geometría del lockup horizontal oficial, la de
 * `docs/brand/logos/ynara-logo-horizontal-*.svg` (igual que `YnaraWordmark` de
 * `apps/web`): la línea de base de «Ynara» es el pie de la «Y» del isotipo y entre
 * los dos hay un tronco de aire. Nadie arma el lockup a mano con texto.
 */
export const LOCKUP_VIEWBOX = { x: 118.33, y: 106.65, w: 2418.28, h: 815.16 };

/** «Ynara» en Space Grotesk 600 pasado a trazos, con la base en el pie de la «Y». */
export const WORDMARK_D =
  "M1187.8 914.01V776.46L1053.59 524.18H1128.77L1216.76 696.26H1226.23L1314.22 524.18H1388.84L1254.63 776.46V914.01Z M1393.85 914.01V638.9H1456.78V677.33H1466.25Q1473.49 661.74 1492.42 647.81Q1511.36 633.89 1549.79 633.89Q1581.53 633.89 1606.03 648.37Q1630.54 662.85 1644.18 688.47Q1657.82 714.08 1657.82 749.17V914.01H1593.78V754.18Q1593.78 720.77 1577.35 704.34Q1560.92 687.91 1530.85 687.91Q1496.88 687.91 1477.39 710.46Q1457.9 733.02 1457.9 774.79V914.01Z M1821.55 921.81Q1792.59 921.81 1769.2 911.5Q1745.81 901.2 1732.17 881.71Q1718.53 862.22 1718.53 833.82Q1718.53 805.97 1732.17 787.04Q1745.81 768.1 1769.76 758.36Q1793.71 748.61 1824.34 748.61H1903.97V731.9Q1903.97 710.19 1890.61 696.54Q1877.24 682.9 1848.84 682.9Q1820.99 682.9 1806.79 695.98Q1792.59 709.07 1788.14 729.68L1729.11 710.19Q1735.79 688.47 1750.55 670.65Q1765.3 652.83 1789.81 641.97Q1814.31 631.11 1849.95 631.11Q1903.97 631.11 1934.88 658.12Q1965.79 685.13 1965.79 736.36V844.4Q1965.79 861.1 1981.38 861.1H2004.77V914.01H1959.66Q1939.61 914.01 1926.8 903.99Q1914 893.96 1914 876.7V875.58H1904.53Q1901.19 883.38 1892.83 894.52Q1884.48 905.66 1867.49 913.73Q1850.51 921.81 1821.55 921.81ZM1832.13 869.46Q1863.88 869.46 1883.92 851.36Q1903.97 833.26 1903.97 802.63V797.06H1828.23Q1807.63 797.06 1794.82 805.97Q1782.01 814.88 1782.01 832.15Q1782.01 848.85 1795.38 859.16Q1808.74 869.46 1832.13 869.46Z M2057.68 914.01V638.9H2120.6V670.65H2130.07Q2136.2 653.38 2150.68 645.59Q2165.16 637.79 2185.2 637.79H2218.62V694.59H2184.09Q2156.25 694.59 2138.98 709.35Q2121.72 724.11 2121.72 754.74V914.01Z M2353.39 921.81Q2324.43 921.81 2301.04 911.5Q2277.65 901.2 2264.01 881.71Q2250.36 862.22 2250.36 833.82Q2250.36 805.97 2264.01 787.04Q2277.65 768.1 2301.6 758.36Q2325.54 748.61 2356.17 748.61H2435.81V731.9Q2435.81 710.19 2422.44 696.54Q2409.08 682.9 2380.68 682.9Q2352.83 682.9 2338.63 695.98Q2324.43 709.07 2319.97 729.68L2260.94 710.19Q2267.63 688.47 2282.38 670.65Q2297.14 652.83 2321.64 641.97Q2346.15 631.11 2381.79 631.11Q2435.81 631.11 2466.72 658.12Q2497.62 685.13 2497.62 736.36V844.4Q2497.62 861.1 2513.22 861.1H2536.61V914.01H2491.5Q2471.45 914.01 2458.64 903.99Q2445.83 893.96 2445.83 876.7V875.58H2436.37Q2433.02 883.38 2424.67 894.52Q2416.32 905.66 2399.33 913.73Q2382.35 921.81 2353.39 921.81ZM2363.97 869.46Q2395.71 869.46 2415.76 851.36Q2435.81 833.26 2435.81 802.63V797.06H2360.07Q2339.47 797.06 2326.66 805.97Q2313.85 814.88 2313.85 832.15Q2313.85 848.85 2327.21 859.16Q2340.58 869.46 2363.97 869.46Z";

/** Cuerpo del nombre en el lockup, en unidades del viewBox. */
export const NAME_BODY = 556.9;

const MARFIL = "#f3f0ea";
const NOCHE = "#242c3f";

/**
 * Lockup de marca: isotipo + «Ynara» en un solo SVG, la versión oficial de
 * `docs/brand/logos/`. Es el único que se usa, chico (nav, chrome del deck) o
 * grande (héroe, portadas del deck).
 *
 * `size` = cuerpo del nombre en px (base de la landing = 16); el alto del lockup
 * es `size × 1.464`. Con `fluid` no fija tamaño: el CSS le da `width: 4.342em`
 * y el lockup se calza al font-size del contenedor.
 *
 * `tone`: `dark` → mundo oscuro, versión marfil · `light` → mundo marfil,
 * versión a color con el nombre en Noche (DESIGN.md §11.1).
 *
 * `.ynara-lockup__mark` y `.ynara-lockup__name` son los ganchos para animar las
 * dos piezas por separado. Con `decorative` se oculta a los lectores de pantalla
 * (cuando el nombre ya está en un texto al lado, como en el `<h1>` del héroe).
 * El cambio de tono es de golpe: una sola cosa cambia, nada funde a otra velocidad.
 */
export function YnaraLockup({
  size = 16,
  tone = "dark",
  fluid = false,
  decorative = false,
  className,
  style,
}: {
  size?: number;
  tone?: Tone;
  fluid?: boolean;
  decorative?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const uid = useId().replace(/[:]/g, "");
  const onLight = tone === "light";
  const height = Math.round(((size * LOCKUP_VIEWBOX.h) / NAME_BODY) * 10) / 10;
  const width = Math.round(((size * LOCKUP_VIEWBOX.w) / NAME_BODY) * 10) / 10;
  return (
    <svg
      viewBox={`${LOCKUP_VIEWBOX.x} ${LOCKUP_VIEWBOX.y} ${LOCKUP_VIEWBOX.w} ${LOCKUP_VIEWBOX.h}`}
      width={fluid ? undefined : width}
      height={fluid ? undefined : height}
      fill="none"
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "Ynara"}
      aria-hidden={decorative || undefined}
      className={className}
      style={{ display: "block", ...style }}
    >
      <g className="ynara-lockup__mark">
        <YnaraSymbol variant={onLight ? "gradient" : "ivory"} uid={uid} />
      </g>
      <path className="ynara-lockup__name" fill={onLight ? NOCHE : MARFIL} d={WORDMARK_D} />
    </svg>
  );
}
