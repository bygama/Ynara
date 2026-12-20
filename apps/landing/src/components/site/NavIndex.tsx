"use client";

import { useEffect, useRef, useState } from "react";
import { YnaraLockup } from "@/components/ui/YnaraLockup";
import { nav } from "@/content/ynara";
import { whereAmI } from "@/lib/whereAmI";
import { NavObject } from "./NavObject";
import "./NavIndex.css";

const PARTS = nav.links.map((link) => link.href.slice(1));

const release = () => {
  document.documentElement.classList.remove("nav-open");
  window.__lenis?.start();
};

/**
 * El índice: la mesa de la portada, con las partes en grande y el objeto de la que estás mirando.
 * Es un `<dialog>` de verdad: el navegador deja el resto de la página quieto y fuera del alcance
 * del teclado, cierra con Escape y devuelve el foco al botón que lo abrió.
 */
export function NavIndex({
  open,
  onClose,
  toPart,
}: {
  open: boolean;
  onClose: () => void;
  toPart: (hash: string) => string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [here, setHere] = useState<string>();
  const [seen, setSeen] = useState(PARTS[0]);
  // Los objetos se arman la primera vez que se abre: antes no los ve nadie.
  const [used, setUsed] = useState(false);

  useEffect(() => {
    if (!open) return;
    const now = whereAmI(PARTS);
    setUsed(true);
    setHere(now);
    setSeen(now ?? PARTS[0]);
    ref.current?.showModal();
    ref.current?.querySelector<HTMLElement>(`.nav-names [href$="#${now ?? PARTS[0]}"]`)?.focus();
    document.documentElement.classList.add("nav-open");
    window.__lenis?.stop();
    // Con «atrás» cambia lo que hay abajo: el menú no se queda tapándolo.
    const leave = () => ref.current?.close();
    window.addEventListener("popstate", leave);
    return () => {
      window.removeEventListener("popstate", leave);
      release();
    };
  }, [open]);

  // Se suelta la página antes de cerrar: si se tocó una parte, en el mismo clic ya se baja.
  const close = () => {
    release();
    ref.current?.close();
  };

  return (
    <dialog ref={ref} className="nav-index" aria-label="Menú" onCancel={close} onClose={onClose}>
      <div className="nav-bar">
        <a href={toPart("#top")} className="nav-logo" aria-label="Ynara — inicio" onClick={close}>
          <YnaraLockup size={22} tone="light" decorative />
        </a>
        <div className="nav-end">
          <button type="button" className="nav-menu" onClick={close}>
            <i aria-hidden="true" />
            Cerrar
          </button>
          <a href={nav.cta.href} className="nav-app">
            {nav.cta.label}
          </a>
        </div>
      </div>
      <nav aria-label="Secciones" className="nav-names">
        <ul>
          {nav.links.map((link, i) => {
            const id = PARTS[i];
            return (
              <li key={link.href} style={{ "--i": i } as React.CSSProperties}>
                <a
                  href={toPart(link.href)}
                  aria-current={id === here ? "location" : undefined}
                  data-seen={id === seen || undefined}
                  onPointerEnter={() => setSeen(id)}
                  onFocus={() => setSeen(id)}
                  onClick={close}
                >
                  {link.label}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
      {/* De adorno: cada cosa ya está contada en su parte. */}
      <div className="nav-objects" aria-hidden="true">
        {used && PARTS.map((id) => <NavObject key={id} id={id} shown={open && id === seen} />)}
      </div>
    </dialog>
  );
}
