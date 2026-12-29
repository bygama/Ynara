/** El cuerpo de una pantalla mientras llega: lo usan el marco vacío y `(app)/loading.tsx`. */
export function SkeletonBody() {
  return (
    <div className="y-skel-body" aria-hidden="true">
      <i className="y-skel y-skel-line y-skel-kicker" />
      <i className="y-skel y-skel-line y-skel-title" />
      <i className="y-skel y-skel-card" />
      <i className="y-skel y-skel-card" />
      <i className="y-skel y-skel-card y-skel-card-short" />
    </div>
  );
}

/**
 * El marco del diseño nuevo vacío, solo HTML y CSS: lo que se ve mientras el layout
 * de `(app)` valida la sesión. Sale ya en el HTML del servidor (sin hooks ni datos),
 * así la primera pintada tiene la forma de la app en vez de una pantalla en blanco.
 *
 * Usa las mismas clases que `FrameShell` (`y-app`, `y-frame`, `y-rail`, `y-panel`,
 * `y-side`, `y-top`, `y-bar`): riel, panel y columna aparecen en los mismos cortes
 * y en el mismo lugar, sin salto cuando monta el marco de verdad. Sin enlaces, sin
 * la inicial de la persona y sin muesca: también lo ve quien termina en
 * `/onboarding`, y tiene que hidratar igual que el servidor.
 */
export function FrameSkeleton() {
  return (
    <div className="y-app">
      <p role="status" className="sr-only">
        Cargando…
      </p>
      <div className="y-frame" aria-hidden="true">
        <div className="y-rail">
          <span className="y-badge" />
          <span className="y-rail-nav">
            <i className="y-skel y-skel-dot" />
            <i className="y-skel y-skel-dot" />
            <i className="y-skel y-skel-dot" />
            <i className="y-skel y-skel-dot" />
            <i className="y-skel y-skel-dot y-skel-find" />
          </span>
          <span className="y-avatar y-rail-me" />
        </div>

        <div className="y-top">
          <i className="y-skel y-skel-line y-skel-brand" />
          <i className="y-avatar" />
        </div>

        <div className="y-panel">
          <div className="y-main">
            <SkeletonBody />
          </div>
        </div>

        <div className="y-side">
          <span className="y-side-find" />
        </div>
      </div>
      <div className="y-bar" aria-hidden="true" />
    </div>
  );
}
