"use client";

import { useRef } from "react";
import { recall } from "@/content/ynara";
import { useTouch } from "@/lib/touch";
import "./stage.css";
import "./Recall.css";

/**
 * Lo que queda abajo del agua: la memoria. El hilo baja pasando por lo que fuiste contando
 * y por el rombo con el que la app avisa que usó un recuerdo, y sigue de largo. El agua y la
 * punta del hilo las mueve `Thread`.
 */
export function Recall() {
  const ref = useRef<HTMLElement>(null);
  useTouch(ref);

  return (
    <section
      ref={ref}
      id="memoria"
      className="recall"
      aria-labelledby="recall-title"
      data-wipe-tone="navy"
    >
      <div className="recall-sea" aria-hidden="true">
        <svg className="recall-water" aria-hidden="true">
          <defs>
            <linearGradient
              id="recall-deep"
              gradientUnits="userSpaceOnUse"
              x1="0"
              y1="0"
              x2="0"
              y2="100%"
            >
              <stop offset="0.2" stopColor="#2c4577" />
              <stop offset="0.5" stopColor="#202c48" />
              <stop offset="1" stopColor="#1b2233" />
            </linearGradient>
            <clipPath id="recall-shape">
              <path data-water="" />
            </clipPath>
          </defs>
          <path data-water="" fill="url(#recall-deep)" />
          {/* Los anillos que deja la punta al entrar: nunca se ven afuera del agua. */}
          <g clipPath="url(#recall-shape)" data-rings="">
            <circle />
            <circle />
            <circle />
          </g>
        </svg>
        {/* En celular la punta cae sola, y esta es la suya. */}
        <div className="recall-drop">
          <i />
        </div>
      </div>

      <div className="recall-body">
        <div className="recall-head" data-strand="">
          <h2 id="recall-title" className="recall-title">
            {recall.title.map((line) => (
              <span key={line}>{line} </span>
            ))}
          </h2>
          <p>{recall.lead}</p>
        </div>
        <ol className="recall-told">
          {recall.told.map((item) => (
            <li key={item.text} data-touch="">
              <span>{item.day}</span>
              <p>«{item.text}»</p>
            </li>
          ))}
          <li className="recall-ask" data-touch="">
            <span>{recall.ask.day}</span>
            <div className="recall-chat">
              <p className="recall-question">{recall.ask.question}</p>
              <p className="recall-answer">{recall.ask.answer}</p>
              <p className="recall-source" data-touch="">
                <i />
                {recall.ask.source}
              </p>
            </div>
          </li>
        </ol>
      </div>
    </section>
  );
}
