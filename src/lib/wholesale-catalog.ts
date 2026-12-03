/** Los decoradores no venden al mayor: solo se traen cuando esta categoría está elegida. */
export const DECORATOR_CATEGORY = 'Decoradores';

/**
 * Qué se busca en Venezuela: quién puede vender globos. Salvo en decoradores, las consultas usan el
 * vocabulario con el que allí se anuncia la venta al por mayor ("mayorista", "distribuidora", "al
 * mayor"): sin él, Maps devuelve tiendas al detal.
 *
 * Ampliar la lista es añadir una entrada. Cada consulta gasta créditos de Serper, así que se quedan
 * en dos por categoría.
 */
export const WHOLESALE_CATEGORIES: ReadonlyArray<{ name: string; queries: readonly string[] }> = [
  { name: 'Globos al mayor', queries: ['globos al mayor', 'distribuidora de globos mayorista'] },
  { name: 'Fiesta, cotillón y piñatería', queries: ['mayorista de artículos para fiestas', 'distribuidora de cotillón y piñatería al mayor'] },
  { name: 'Misceláneos y variedades', queries: ['mayorista de misceláneos y quincallería', 'distribuidora de variedades y bazar al mayor'] },
  { name: 'Cadenas mayoristas', queries: ['cadena de tiendas mayoristas', 'hipermercado mayorista'] },
  { name: DECORATOR_CATEGORY, queries: ['decoración con globos para eventos', 'decoradores de fiestas y eventos'] },
];

/** Sugerencias del selector; el operador puede escribir otra ciudad. */
export const VENEZUELA_CITIES: readonly string[] = [
  // Las cinco primeras son las prioritarias.
  'Maracaibo', 'Barquisimeto', 'Valencia', 'Maracay', 'Caracas',
  'Puerto Ordaz', 'Barcelona', 'Puerto La Cruz', 'Maturín', 'San Cristóbal', 'Mérida', 'Porlamar', 'Punto Fijo', 'Acarigua',
];
