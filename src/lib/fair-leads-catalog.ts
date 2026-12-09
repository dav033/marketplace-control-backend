/**
 * Leads para la feria Spielwarenmesse (Núremberg): qué países, ciudades y perfiles de negocio se
 * buscan. Las consultas van en inglés (idioma de búsqueda pedido) y cada una gasta créditos de
 * Serper, así que se quedan en dos por perfil. Ampliar la lista es añadir una entrada.
 */
export type FairCountry = {
  name: string;
  /** Código `gl` de Google: ordena resultados, no los filtra. */
  gl: string;
  /** Prefijo telefónico internacional, para reconocer el país cuando la dirección no lo dice. */
  dial: string;
  /** Cómo escribe Maps el país al final de la dirección. */
  addressWord: RegExp;
  cities: readonly string[];
};

export const FAIR_COUNTRIES: readonly FairCountry[] = [
  { name: 'Emiratos Árabes Unidos', gl: 'ae', dial: '+971', addressWord: /united arab emirates|\buae\b/i, cities: ['Dubai', 'Abu Dhabi', 'Sharjah'] },
  { name: 'Egipto', gl: 'eg', dial: '+20', addressWord: /egypt/i, cities: ['Cairo', 'Alexandria', 'Giza'] },
  { name: 'Grecia', gl: 'gr', dial: '+30', addressWord: /greece/i, cities: ['Athens', 'Thessaloniki'] },
  { name: 'Líbano', gl: 'lb', dial: '+961', addressWord: /lebanon/i, cities: ['Beirut'] },
  { name: 'Jordania', gl: 'jo', dial: '+962', addressWord: /jordan/i, cities: ['Amman', 'Zarqa'] },
  { name: 'Singapur', gl: 'sg', dial: '+65', addressWord: /singapore/i, cities: ['Singapore'] },
  { name: 'Malasia', gl: 'my', dial: '+60', addressWord: /malaysia/i, cities: ['Kuala Lumpur', 'Penang', 'Johor Bahru'] },
];

export const FAIR_PROFILES: ReadonlyArray<{ name: string; queries: readonly string[] }> = [
  { name: 'Piñaterías y party shops', queries: ['party supplies store', 'party shop pinata balloons'] },
  { name: 'Cotillón, temporada y disfraces', queries: ['costume shop', 'seasonal and festive decorations store'] },
  { name: 'Variedades, misceláneas y regalos', queries: ['variety store gifts and novelties', 'gift shop general merchandise'] },
  { name: 'Cash & carry y proveedores para comercios', queries: ['cash and carry wholesale', 'wholesale supplier for retailers'] },
  { name: 'Eventos y banquetería / catering', queries: ['event supplies and equipment supplier', 'catering and party supplies supplier'] },
  { name: 'Retail y tiendas por departamento', queries: ['department store', 'hypermarket toys home seasonal'] },
  { name: 'Decoración y ambientación de eventos', queries: ['event decoration and balloon styling', 'event decorator photobooth setup'] },
  { name: 'Juguetes y educativo', queries: ['toy store', 'educational toys and games store'] },
];
