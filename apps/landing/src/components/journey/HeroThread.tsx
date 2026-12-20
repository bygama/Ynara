import "./HeroThread.css";

// Contado desde el rombo del celular, que es donde termina, en píxeles del dibujo.
const DESK =
  "M-1500 -640C-1280 -640 -1180 -712 -1010 -694C-830 -674 -696 -560 -752 -452C-806 -350 -962 -386 -952 -504C-940 -644 -700 -640 -562 -522C-436 -414 -446 -256 -546 -224C-652 -190 -706 -312 -612 -374C-482 -460 -336 -304 -404 -138C-446 -36 -350 0 -220 0L0 0";
const PHONE =
  "M-790 -660C-650 -640 -550 -720 -450 -670C-346 -616 -346 -480 -436 -462C-536 -444 -566 -566 -476 -600C-366 -638 -290 -480 -376 -330C-432 -230 -576 -270 -552 -150C-530 -40 -390 0 -230 0L0 0";

/**
 * Antes de que llegue el lío: el hilo cruza la mesa dando vueltas, entra en el celular por el
 * rombo y ahí se guarda. Es el que sale después (`Screens`). Es todo CSS y la página ya está a la
 * vista y se puede usar mientras pasa.
 */
export function HeroThread() {
  return (
    <svg className="hero-thread" viewBox="0 0 100 100" aria-hidden="true">
      {[DESK, PHONE].map((d, i) => (
        <g
          key={d}
          data-on={i ? "phone" : "desk"}
          style={{ "--way": `path("${d}")` } as React.CSSProperties}
        >
          <path d={d} pathLength={1} />
          <g>
            <rect x="-9" y="-9" width="18" height="18" rx="4" transform="rotate(45)" />
          </g>
        </g>
      ))}
      <circle r="34" />
    </svg>
  );
}
