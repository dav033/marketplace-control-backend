/**
 * Qué se busca en Venezuela. Las consultas usan el vocabulario con el que allí se anuncia la venta
 * al por mayor ("mayorista", "distribuidora", "al mayor"): sin él, Maps devuelve tiendas al detal.
 *
 * Es la lista básica; ampliarla es añadir una entrada. Cada consulta gasta créditos de Serper, así
 * que se quedan en dos por categoría.
 */
export const WHOLESALE_CATEGORIES: ReadonlyArray<{ name: string; queries: readonly string[] }> = [
  { name: 'Globos y artículos de fiesta', queries: ['mayorista de globos y artículos para fiestas', 'distribuidora de cotillón y piñatería al mayor'] },
  { name: 'Desechables y empaques', queries: ['distribuidora de desechables al mayor', 'mayorista de empaques y envases plásticos'] },
  { name: 'Insumos de repostería', queries: ['insumos de repostería al mayor', 'distribuidora de materia prima para pastelería'] },
  { name: 'Flores y follajes', queries: ['mayorista de flores', 'distribuidora de flores al mayor'] },
  { name: 'Bebidas y licores', queries: ['distribuidora de licores al mayor', 'distribuidora de bebidas y refrescos mayorista'] },
  { name: 'Alimentos y víveres', queries: ['mayorista de víveres y alimentos', 'distribuidora de alimentos al mayor'] },
  { name: 'Dulces y golosinas', queries: ['distribuidora de chucherías al mayor', 'mayorista de dulces y golosinas'] },
  { name: 'Mantelería y textiles', queries: ['distribuidora de telas al mayor', 'mayorista de lencería para hogar y mantelería'] },
  { name: 'Mobiliario y menaje', queries: ['distribuidora de menaje y cristalería al mayor', 'fábrica de sillas y mesas plásticas'] },
  { name: 'Decoración y papelería', queries: ['mayorista de artículos de decoración', 'distribuidora de papelería y manualidades al mayor'] },
];

/** Sugerencias del selector; el operador puede escribir otra ciudad. */
export const VENEZUELA_CITIES: readonly string[] = [
  'Caracas', 'Maracaibo', 'Valencia', 'Barquisimeto', 'Maracay', 'Puerto Ordaz', 'Barcelona',
  'Puerto La Cruz', 'Maturín', 'San Cristóbal', 'Mérida', 'Porlamar', 'Punto Fijo', 'Acarigua',
];
