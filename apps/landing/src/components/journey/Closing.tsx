import { YnaraLockup } from "@/components/ui/YnaraLockup";
import { BODY_D } from "@/components/ui/YnaraMark";
import { closing } from "@/content/ynara";
import { Tag } from "./Tag";
import "./stage.css";
import "./Closing.css";

/**
 * El final. El rombo donde termina el hilo sube y resulta ser la cabeza del logo, el hilo dibuja
 * la figura de abajo, se hace de día y queda la invitación a usarla. Lo mueve `createEnding`; sin
 * movimiento es una sección más, ya de día.
 */
export function Closing() {
  return (
    <section className="closing" aria-labelledby="closing-title" data-wipe-tone="paper">
      <div className="closing-view">
        {/* Lo que dibuja el hilo, todavía de noche. */}
        <svg className="closing-draw" aria-hidden="true">
          <defs>
            <radialGradient id="closing-halo">
              <stop offset="0.35" stopOpacity="0.42" />
              <stop offset="1" stopOpacity="0" />
            </radialGradient>
          </defs>
          <path data-fall="" />
          <path data-body="" d={BODY_D} pathLength={1} />
          <g data-gem="">
            <circle fill="url(#closing-halo)" />
            <rect transform="rotate(45)" />
          </g>
        </svg>
        <div className="closing-stage">
          <i className="closing-lamp" aria-hidden="true" />
          <i className="closing-waves" aria-hidden="true" />
          <div className="closing-main">
            <YnaraLockup fluid decorative tone="light" className="closing-logo" />
            <div className="closing-say">
              <h2 id="closing-title">
                {closing.title.map((line) => (
                  <span key={line}>{line} </span>
                ))}
              </h2>
              <a className="closing-open" href={closing.cta.href}>
                {closing.cta.label}
              </a>
            </div>
            <p className="closing-lead">{closing.lead}</p>
            {/* El hilo sigue de largo desde el nombre hasta el borde, y de él cuelga el código.
                El dibujo tiene adentro la dirección de la app (`site.app`): si cambia, hay que
                volver a hacer public/app/qr.svg. */}
            <div className="closing-hang" aria-hidden="true">
              {["name", "edge"].map((to) => (
                <svg
                  key={to}
                  data-to={to}
                  viewBox="0 0 1 1"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path d={to === "name" ? "M0 0L1 1" : "M0 1L1 0"} />
                </svg>
              ))}
              <div className="closing-hook">
                <Tag className="closing-qr">
                  {/* biome-ignore lint/performance/noImgElement: es un dibujo chico y fijo */}
                  <img src="/app/qr.svg" alt="" width={29} height={29} loading="lazy" />
                  <p>{closing.qr}</p>
                </Tag>
              </div>
            </div>
          </div>
          <footer className="closing-foot">
            <p>{closing.signoff}</p>
            <p>{closing.made}</p>
          </footer>
        </div>
      </div>
    </section>
  );
}
