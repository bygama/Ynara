import { hero } from "@/content/ynara";
import "./Appointment.css";

/** Tarjeta del consultorio, con el turno anotado en birome. */
export function Appointment() {
  const { name, specialty, label, when } = hero.papers.appointment;
  return (
    <div className="appointment">
      <div>
        <b>{name}</b>
        <span>{specialty}</span>
      </div>
      <p>{label}</p>
      <em>{when}</em>
    </div>
  );
}
