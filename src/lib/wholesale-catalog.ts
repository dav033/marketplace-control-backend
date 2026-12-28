/**
 * Qué se busca en Venezuela: quién vende globos o artículos de fiesta, para distribuir globos. Las
 * consultas usan el vocabulario con el que allí se anuncian. Decoradores, supermercados y
 * misceláneos no se buscan; lo que aun así aparezca lo filtra `wholesale-relevance.ts`.
 *
 * Ampliar la lista es añadir una entrada. Cada consulta gasta créditos de Serper, así que se quedan
 * en dos por categoría.
 */
export const WHOLESALE_CATEGORIES: ReadonlyArray<{ name: string; queries: readonly string[] }> = [
  { name: 'Globos al mayor', queries: ['globos al mayor', 'distribuidora de globos'] },
  { name: 'Fiesta, cotillón y piñatería', queries: ['mayorista de artículos para fiestas', 'distribuidora de cotillón y piñatería al mayor'] },
  { name: 'Tiendas de globos y fiesta', queries: ['tienda de globos y artículos para fiestas', 'piñatería y cotillón'] },
];

/** Sugerencias del selector; el operador puede escribir otra ciudad. */
export const VENEZUELA_CITIES: readonly string[] = [
  // Las cinco primeras son las prioritarias.
  'Maracaibo', 'Barquisimeto', 'Valencia', 'Maracay', 'Caracas',
  'Puerto Ordaz', 'Barcelona', 'Puerto La Cruz', 'Maturín', 'San Cristóbal', 'Mérida', 'Porlamar', 'Punto Fijo', 'Acarigua',
];
