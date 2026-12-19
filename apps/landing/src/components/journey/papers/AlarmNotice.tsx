import { hero } from "@/content/ynara";
import "./AlarmNotice.css";

/** Aviso del celular que nadie atendió. */
export function AlarmNotice() {
  const { app, text, time } = hero.papers.alarm;
  return (
    <div className="alarm-notice">
      <svg viewBox="0 0 30 30" fill="none" stroke="#fff" strokeWidth="2.6" aria-hidden="true">
        <circle cx="15" cy="16" r="10" />
        <path d="M15 10.5V16l3.6 2.4M4.5 7.5 8 4.5M25.5 7.5 22 4.5" strokeLinecap="round" />
      </svg>
      <div>
        <b>{app}</b>
        <p>{text}</p>
      </div>
      <small>{time}</small>
    </div>
  );
}
