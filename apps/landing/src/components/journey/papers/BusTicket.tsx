import "./BusTicket.css";

type Props = { from: string; to: string; day: string; time: string };

/** Pasaje de micro, con el talón para cortar. */
export function BusTicket({ from, to, day, time }: Props) {
  return (
    <div className="bus-ticket">
      <p>
        <small>Desde</small>
        <b>{from}</b>
      </p>
      <i />
      <p>
        <small>Hasta</small>
        <b>{to}</b>
      </p>
      <p>
        <small>{day}</small>
        <b>{time}</b>
      </p>
    </div>
  );
}
