import { closing } from "@/content/ynara";
import { cn } from "@/lib/cn";
import { fontMarker } from "./hero-fonts";
import { Paper } from "./papers/Paper";
import { QrCard } from "./papers/QrCard";
import "./Closing.css";

/**
 * El final: lo que hay adentro del rombo donde termina el hilo. En compu el rombo lo abre
 * `Thread` al bajar; en celular y sin movimiento es una sección más.
 */
export function Closing() {
  return (
    <section
      className={cn("closing", fontMarker.variable)}
      aria-labelledby="closing-title"
      data-wipe-tone="blue"
    >
      <div className="closing-stage">
        <div className="closing-main">
          {/* El botón va en el mismo renglón que la última palabra. */}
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
          <div className="closing-qr" aria-hidden="true">
            <Paper>
              <QrCard caption={closing.qr} />
            </Paper>
          </div>
        </div>
        <footer className="closing-foot">
          <p>{closing.signoff}</p>
          <p>{closing.made}</p>
        </footer>
      </div>
    </section>
  );
}
