/**
 * Primer mensaje a un negocio: la presentación de Sempertex, un solo texto sin huecos.
 */

export const ABOUT_URL = 'https://sempertex.com/pages/nuestra-empresa';

export const INTRO_TEMPLATE = 'sempertex_presentacion_distribuidor_ve4';

export const INTRO_BODY = `🎈 Una marca global llega a Venezuela

Hola, somos Sempertex, la única empresa fabricante de globos de látex natural en Colombia, con presencia en más de 70 países. Nos hemos consolidado como una de las marcas más reconocidas del mundo en decoración y celebración, gracias a nuestra innovación, calidad certificada y amplio portafolio de productos.

💜 Hoy queremos conectar con empresas y emprendedores venezolanos que busquen un aliado estratégico para hacer crecer su negocio y ser DISTRIBUIDORES de una marca líder a nivel nacional e internacional.

📩 Nos encantaría conocerte y contarte cómo podemos crecer juntos.

¿Nos permite continuar por este medio con la información?`;

/** La plantilla tal como se registra en Meta. */
export function templateDefinition() {
  return {
    name: INTRO_TEMPLATE,
    language: 'es',
    category: 'MARKETING',
    components: [
      { type: 'BODY', text: INTRO_BODY },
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
export const manualBody = () => `${INTRO_BODY}\n\nQuiénes somos: ${ABOUT_URL}`;

/** Los nombres de Maps arrastran lemas ("X - Distribuidora de…"): se usa solo el nombre. */
export function shortBusinessName(name: string, city = ''): string {
  let first = name.split(/\s+[-–|]\s+|\s*\|\s*/)[0].trim();
  // "X. Barquisimeto" repetiría la ciudad, que el panel ya muestra.
  const tail = first.slice(-city.length);
  if (city && tail.toLowerCase() === city.toLowerCase() && /[.,]\s*$/.test(first.slice(0, -city.length))) {
    first = first.slice(0, -city.length).replace(/[.,]\s*$/, '').trim();
  }
  const base = first.length >= 3 ? first : name.trim();
  return base.length <= 60 ? base : base.slice(0, 60).replace(/\s+\S*$/, '');
}

/** El nombre corto del negocio que se propone antes de enviar. */
export function suggestIntro(business: { display_name: string; city?: string }): { business: string } {
  return { business: shortBusinessName(business.display_name, business.city) };
}
