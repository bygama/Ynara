import type { ReactNode } from "react";
import { Tag } from "@/components/journey/Tag";
import { Phone } from "@/components/ui/Phone";
import { asks, price, recall, screens, yours } from "@/content/ynara";
import { coded } from "@/lib/cipher";

const free = price.plans[0];
const said = `«${yours.band.said[0]}»`;

const asked = asks.items[5];

/** Lo que representa a cada parte. Son las mismas cosas que después se ven ahí. */
const OBJECTS: Record<string, ReactNode> = {
  producto: <Phone screen={screens.items[0].screen} sizes="24rem" load="ready" />,
  memoria: (
    <>
      <p className="nav-told">
        <b>{recall.told[0].day}</b>
        {`«${recall.told[0].text}»`}
      </p>
      <div className="nav-chat">
        <p>{recall.ask.question}</p>
        <p>{recall.ask.answer}</p>
      </div>
    </>
  ),
  "tus-datos": (
    <>
      <p>{said}</p>
      <p>{coded(said, 1)}</p>
    </>
  ),
  precio: (
    <Tag>
      <p>{free.name}</p>
      <p>
        <b>{free.amount}</b> {free.period}
      </p>
    </Tag>
  ),
  // Una pregunta con su respuesta y el campo para seguir, adonde llega el hilo.
  preguntas: (
    <div className="nav-asks">
      <p>{asked.question}</p>
      <p>{asked.answer}</p>
      <p>{asks.more.label}</p>
    </div>
  ),
};

export function NavObject({ id, shown }: { id: string | undefined; shown: boolean }) {
  return (
    <div className="nav-object" data-part={id} data-shown={shown || undefined}>
      {id && OBJECTS[id]}
    </div>
  );
}
