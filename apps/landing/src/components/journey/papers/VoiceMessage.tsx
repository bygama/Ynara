import { hero } from "@/content/ynara";
import "./VoiceMessage.css";

// Alto de cada rayita del audio; las primeras son lo que ya se escuchó.
const WAVE = [
  8, 14, 22, 30, 18, 10, 26, 38, 30, 16, 8, 12, 24, 34, 40, 28, 18, 10, 20, 32, 26, 14, 8, 16, 28,
  36, 22, 12, 18, 10, 6, 12, 20, 14, 8,
];
const PLAYED = 9;
const bars = WAVE.map((h, i) => `M${(2 + i * 7.6).toFixed(1)} ${21 - h / 2}v${h}`);

/** Audio de casi dos minutos, sin escuchar del todo. */
export function VoiceMessage() {
  const { from, length, time } = hero.papers.voice;
  return (
    <div className="voice-message">
      <b>{from.charAt(0)}</b>
      <svg className="voice-message-play" viewBox="0 0 22 26" aria-hidden="true">
        <path
          d="M2 2.6v20.8c0 1.2 1.3 2 2.4 1.3l16-10.4c1-.6 1-2 0-2.6l-16-10.4C3.3.6 2 1.4 2 2.6z"
          fill="#54656f"
        />
      </svg>
      <div>
        <svg
          viewBox="0 0 264 42"
          fill="none"
          strokeWidth="4"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d={bars.slice(0, PLAYED).join("")} stroke="#33a36b" />
          <path d={bars.slice(PLAYED).join("")} stroke="#7f9c83" />
        </svg>
        <p>
          <span>{length}</span>
          <span>{time}</span>
        </p>
      </div>
    </div>
  );
}
