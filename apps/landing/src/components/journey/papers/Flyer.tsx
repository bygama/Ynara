import { hero } from "@/content/ynara";
import "./Flyer.css";

/** Afiche del cumple, con la fecha agregada a mano. */
export function Flyer() {
  const { day, title, when, bring } = hero.papers.flyer;
  return (
    <div className="flyer">
      <span>{day}</span>
      <b>
        {title.map((line) => (
          <span key={line}>{line}</span>
        ))}
      </b>
      <em>{when}</em>
      <p>
        {bring.map((line) => (
          <span key={line}>{line}</span>
        ))}
      </p>
    </div>
  );
}
