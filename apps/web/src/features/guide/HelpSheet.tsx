"use client";

import { DragSheet } from "@/components/kit/DragSheet";
import { Disclosure } from "@/components/kit/Tabs";
import { PRIVACY_CONTROLLER } from "@/features/legal/controller";
import { FAQ } from "./faq";
import "./guide.css";

/** El mail de contacto: el mismo que publica la política de privacidad. */
export function ContactMail() {
  return (
    <a className="y-guide-mail" href={`mailto:${PRIVACY_CONTROLLER.email}`}>
      {PRIVACY_CONTROLLER.email}
    </a>
  );
}

/** Las preguntas frecuentes, plegadas, y a quién escribirle si no estaba la que buscabas. */
export function HelpSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <DragSheet open={open} onClose={onClose} title="Preguntas frecuentes">
      <div className="y-rows">
        {FAQ.map((item) => (
          <Disclosure key={item.id} summary={item.question}>
            <p className="y-muted">{item.answer}</p>
          </Disclosure>
        ))}
      </div>
      <p className="y-note">
        ¿No estaba la tuya? Escribí a <ContactMail />.
      </p>
    </DragSheet>
  );
}
