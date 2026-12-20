import type { Metadata } from "next";
import { BrokenThread } from "./BrokenThread";
import "./not-found.css";

export const metadata: Metadata = { title: "Esta página no existe" };

/** Para cuando alguien llega con un enlace viejo o mal escrito. */
export default function NotFound() {
  return (
    <section className="not-found" data-wipe-tone="stone">
      <div className="not-found-say">
        <h1>Acá no hay nada.</h1>
        <p>El enlace está mal escrito o la página ya no existe.</p>
      </div>
      <BrokenThread label="Volver al inicio" />
    </section>
  );
}
