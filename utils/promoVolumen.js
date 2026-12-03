/**
 * Precio por volumen (ropa de temporada): las piezas de productos con
 * `promoVolumen` se suman entre sí, sin importar cuál sea, y se cobran según la
 * tabla. De la 5ª en adelante cada pieza suma PRECIO_EXTRA.
 *
 *   1 pza $250 · 2 $430 · 3 $550 · 4 $700 · 5 $875 · 6 $1,050 ...
 *
 * Lógica pura. La tienda y el panel leen la tabla de GET /api/products/promo-volumen
 * para no tenerla repetida.
 */

const PRECIOS = [250, 430, 550, 700];
const PRECIO_EXTRA = 175;

/** Total por n piezas. */
function precioVolumen(n, { precios = PRECIOS, extra = PRECIO_EXTRA } = {}) {
    const k = Math.max(0, Math.floor(Number(n) || 0));
    if (!k) return 0;
    if (k <= precios.length) return precios[k - 1];
    return precios[precios.length - 1] + (k - precios.length) * extra;
}

/**
 * Reparte un total entre n piezas en pesos enteros (el ticket muestra cada
 * pieza con su precio y la suma debe dar el total). Lo que sobra del redondeo
 * va en las primeras.
 */
function repartir(total, n) {
    const k = Math.max(0, Math.floor(Number(n) || 0));
    if (!k) return [];
    const base = Math.floor(total / k);
    let resto = total - base * k;
    return Array.from({ length: k }, () => base + (resto-- > 0 ? 1 : 0));
}

module.exports = { PRECIOS, PRECIO_EXTRA, precioVolumen, repartir };
