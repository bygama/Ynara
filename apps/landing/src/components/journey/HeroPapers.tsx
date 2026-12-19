import type { ReactNode } from "react";
import { hero } from "@/content/ynara";
import { cn } from "@/lib/cn";
import { fontMarker, fontPen, fontPoster, fontPrinted } from "./hero-fonts";
import { AlarmNotice } from "./papers/AlarmNotice";
import { Appointment } from "./papers/Appointment";
import { BusTicket } from "./papers/BusTicket";
import { ChatMessage } from "./papers/ChatMessage";
import { Flyer } from "./papers/Flyer";
import { NotebookSheet } from "./papers/NotebookSheet";
import { Paper } from "./papers/Paper";
import { Receipt } from "./papers/Receipt";
import { StickyNote } from "./papers/StickyNote";
import { VoiceMessage } from "./papers/VoiceMessage";
import "./HeroPapers.css";

const { papers } = hero;

/**
 * El lío de la portada: papeles y mensajes sueltos que entran por la izquierda y quedan
 * medio abajo del celular. Cómo es cada uno está en `papers/`; acá, quiénes son.
 */
export function HeroPapers() {
  return (
    <div
      className={cn(
        "hero-papers",
        fontMarker.variable,
        fontPen.variable,
        fontPoster.variable,
        fontPrinted.variable,
      )}
      role="img"
      aria-label={papers.alt}
    >
      {/* Los cuatro que arman el día. */}
      <Item item="bill" when="first">
        <Receipt {...papers.bill} />
      </Item>
      <Item item="exam" when="first">
        <NotebookSheet name="exam" {...papers.exam} />
      </Item>
      <Item item="mom" when="first">
        <StickyNote lines={papers.mom} />
      </Item>
      <Item item="appointment" when="first">
        <Appointment />
      </Item>

      {/* Los que se quedan en la mesa. */}
      <Item item="flyer">
        <Flyer />
      </Item>
      <Item item="alarm">
        <AlarmNotice />
      </Item>
      <Item item="voice">
        <VoiceMessage />
      </Item>
      <Item item="chat">
        <ChatMessage {...papers.chat} />
      </Item>

      {/* Los que llegan a ocupar los lugares vacíos: solo se ven si la portada se mueve. */}
      <Item item="card" when="later">
        <Receipt {...papers.card} />
      </Item>
      <Item item="gifts" when="later">
        <NotebookSheet name="gifts" {...papers.gifts} />
      </Item>
      <Item item="lunch" when="later">
        <ChatMessage {...papers.lunch} />
      </Item>
      <Item item="groceries" when="later">
        <StickyNote color="pink" {...papers.groceries} />
      </Item>
      <Item item="sube" when="later">
        <StickyNote color="green" lines={papers.sube} />
      </Item>
      <Item item="ticket" when="later">
        <BusTicket {...papers.ticket} />
      </Item>
    </div>
  );
}

type ItemProps = { item: string; when?: "first" | "later"; children: ReactNode };

/** Dónde está cada uno y cómo se mueve: lo dicen HeroPapers.css y HeroMotion.css. */
function Item({ item, when, children }: ItemProps) {
  return (
    <div className="paper" data-item={item} data-when={when}>
      <Paper>{children}</Paper>
    </div>
  );
}
