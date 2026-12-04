/**
 * Primer mensaje a un negocio, firmado por Jurleydis, en dos versiones. Como en proveedores, los
 * huecos salen de los datos del negocio; quien envía solo revisa que estén bien.
 */

export const ABOUT_URL = 'https://sempertex.com/pages/nuestra-empresa';

export type IntroKind = 'tienda' | 'distribuidor';
export type IntroValues = { business: string; detail: string; city: string };

export const INTROS: Record<IntroKind, { template: string; body: string; example: [string, string] }> = {
  tienda: {
    template: 'sempertex_presentacion_tienda_ve3',
    body: 'Hola 👋 Soy Jurleydis, de Sempertex SAS de Colombia 🎈. Vi que en {{1}} trabajan {{2}}. Queremos tener presencia en Venezuela y estamos buscando distribuidores. ¿Les gustaría ser distribuidores de globos Sempertex?',
    example: ['Fiesta Express', 'artículos para fiestas'],
  },
  distribuidor: {
    template: 'sempertex_presentacion_distribuidor_ve3',
    body: 'Hola 👋 Soy Jurleydis, de Sempertex SAS de Colombia 🎈. Vi a {{1}} en {{2}}. Queremos tener presencia en Venezuela y estamos buscando distribuidores. ¿Les gustaría ser distribuidores de globos Sempertex?',
    example: ['Distribuidora La Fiesta', 'Valencia'],
  },
};

export const isIntroKind = (value: unknown): value is IntroKind => value === 'tienda' || value === 'distribuidor';

/** La plantilla tal como se registra en Meta. */
export function templateDefinition(kind: IntroKind) {
  const intro = INTROS[kind];
  return {
    name: intro.template,
    language: 'es',
    category: 'MARKETING',
    components: [
      { type: 'BODY', text: intro.body, example: { body_text: [intro.example] } },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'QUICK_REPLY', text: 'Sí, me interesa' },
          { type: 'QUICK_REPLY', text: 'No, gracias' },
          { type: 'URL', text: 'Quiénes somos', url: ABOUT_URL },
        ],
      },
    ],
  };
}

/** El mismo mensaje para escribirlo a mano desde WhatsApp, con el enlace en el texto. */
export const manualBody = (kind: IntroKind) => `${INTROS[kind].body}\n\nQuiénes somos: ${ABOUT_URL}`;

/** La tienda dice qué trabaja; el distribuidor, dónde está. */
export const introParameters = (kind: IntroKind, { business, detail, city }: IntroValues) => [business, kind === 'tienda' ? detail : city];

const DETAIL_BY_SEGMENT: Record<string, string> = {
  globos: 'globos y artículos para fiestas',
  fiesta: 'artículos para fiestas',
  miscelaneos: 'artículos variados',
  cadena: 'venta al mayor',
  decorador: 'decoración para fiestas y eventos',
};

/** Los nombres de Maps arrastran lemas ("X - Distribuidora de…"): en el saludo va solo el nombre. */
export function shortBusinessName(name: string, city = ''): string {
  let first = name.split(/\s+[-–|]\s+|\s*\|\s*/)[0].trim();
  // "X. Barquisimeto" repetiría la ciudad, que el mensaje ya dice.
  const tail = first.slice(-city.length);
  if (city && tail.toLowerCase() === city.toLowerCase() && /[.,]\s*$/.test(first.slice(0, -city.length))) {
    first = first.slice(0, -city.length).replace(/[.,]\s*$/, '').trim();
  }
  const base = first.length >= 3 ? first : name.trim();
  return base.length <= 60 ? base : base.slice(0, 60).replace(/\s+\S*$/, '');
}

/** Lo que se propone antes de enviar; quien envía lo revisa y lo corrige. */
export function suggestIntro(business: { display_name: string; segment: string | null; city?: string }): { kind: IntroKind; business: string; detail: string } {
  return {
    kind: business.segment === 'decorador' ? 'tienda' : 'distribuidor',
    business: shortBusinessName(business.display_name, business.city),
    detail: DETAIL_BY_SEGMENT[business.segment ?? ''] ?? 'artículos para fiestas',
  };
}
