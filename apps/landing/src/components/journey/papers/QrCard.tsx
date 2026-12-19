import "./QrCard.css";

/**
 * El papelito con el código para abrir la app en el celular. El dibujo tiene adentro la
 * dirección de la app (`site.app`): si cambia, hay que volver a hacer public/app/qr.svg.
 */
export function QrCard({ caption }: { caption: string }) {
  return (
    <div className="qr-card">
      {/* biome-ignore lint/performance/noImgElement: es un dibujo chico y fijo */}
      <img src="/app/qr.svg" alt="" width={29} height={29} loading="lazy" />
      <p>{caption}</p>
    </div>
  );
}
