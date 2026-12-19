import "./ChatMessage.css";

/** Mensaje que llegó por chat. */
export function ChatMessage({ from, text, time }: { from: string; text: string; time: string }) {
  return (
    <div className="chat-message">
      <b>{from}</b>
      <p>{text}</p>
      <small>{time}</small>
    </div>
  );
}
