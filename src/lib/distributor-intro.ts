/**
 * Primer mensaje a un negocio, firmado por Jurleydis, en dos versiones. Los huecos los llena quien
 * envía con datos reales: {{1}} nombre, {{2}} negocio y {{3}} lo que se vio de él.
 */

export const ABOUT_URL = 'https://sempertex.com/pages/nuestra-empresa';

export type IntroKind = 'tienda' | 'distribuidor';
export type IntroValues = { name: string; business: string; detail: string };

export const INTROS: Record<IntroKind, { template: string; body: string; example: [string, string, string] }> = {
  tienda: {
    template: 'sempertex_presentacion_tienda_ve',
    body: 'Hola, {{1}}. Soy Jurleydis, de Sempertex SAS de Colombia 🎈. Vi que en {{2}} trabajan {{3}}. ¿Te gustaría que te muestre una selección corta de globos Sempertex para surtir tu tienda?',
    example: ['María', 'Fiesta Express', 'decoración para cumpleaños'],
  },
  distribuidor: {
    template: 'sempertex_presentacion_distribuidor_ve',
    body: 'Hola, {{1}}. Soy Jurleydis, de Sempertex SAS de Colombia 🎈. Vi que {{2}} abastece a {{3}}. Estamos conversando con distribuidores de globos en Venezuela. ¿Te interesa ver qué líneas de Sempertex podrían complementar el portafolio que ya manejan?',
    example: ['Carlos', 'Distribuidora La Fiesta', 'tiendas de fiesta en Valencia'],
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

export const introParameters = ({ name, business, detail }: IntroValues) => [name, business, detail];
