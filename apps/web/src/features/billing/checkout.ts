/** Va a pagar a Mercado Pago (una navegación completa: la app se va). */
export function openCheckout(url: string): void {
  window.location.assign(url);
}
