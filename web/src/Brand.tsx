// The mark: three roofs of a town, one window lit. Lit amber is what the dashboard uses for "your turn".
export function Brand() {
  return (
    <h1 className="brand">
      <svg viewBox="0 0 40 28" aria-hidden="true">
        <path d="M1 27V15l7-6 7 6v12zM25 27V15l7-6 7 6v12z" />
        <path d="M12 27V10l8-8 8 8v17z" className="hall" />
        <path d="M17.5 14h5v6h-5z" className="lamp" />
      </svg>
      AGENTOWN
    </h1>
  );
}
