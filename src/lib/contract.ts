/**
 * Contrato entre el frontend y el backend.
 *
 * Todo lo que cruza la frontera vive aquí: las formas de las respuestas de `/api/v1/*` y las
 * constantes que ambos lados necesitan conocer. Es el único módulo que los dos importan, y no
 * depende de `pg`, de `node:crypto` ni de nada del servidor — si algo de eso se colara, el frontend
 * dejaría de poder construirse para Vercel.
 */
export type { ContactChannel, DashboardData, Provider, ProviderSource, ProviderStatus, Registration } from './types';

/** Cabecera con la que el frontend se identifica ante el backend. */
export const SERVICE_TOKEN_HEADER = 'x-service-token';

/**
 * Número de WhatsApp de Happia (sin "+", como lo pide wa.me), para abrir una conversación de
 * prueba desde el panel — no es un secreto, es el mismo número público que
 * cualquiera puede encontrar en el perfil de WhatsApp Business.
 */
export const HAPPIA_WHATSAPP_NUMBER = '573107346405';

/**
 * Mensaje con el que el botón "Simular WhatsApp" del panel arranca una simulación.
 *
 * Quien prueba lo envía desde su propio WhatsApp al número de Happia, y el backend responde como si
 * el sistema le hubiera escrito primero a ese proveedor: le manda la invitación de contacto saliente
 * y, desde ahí, quien prueba contesta en el papel del proveedor y el agente conversa con toda la
 * ficha del negocio delante. Funciona desde cualquier número salvo que el backend lo restrinja
 * con `WHATSAPP_SIMULATION_NUMBERS`.
 */
export function buildSimulationTrigger(providerId: string): string {
  return `id: ${providerId}`;
}

const SIMULATION_TRIGGER = /^\s*id\s*:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![0-9a-f-])/i;

/** El id del proveedor si el mensaje es un disparador de simulación; si no, null. */
export function parseSimulationTrigger(text: string): string | null {
  return SIMULATION_TRIGGER.exec(text)?.[1]?.toLowerCase() ?? null;
}

// Las categorías que puede marcar el proveedor son las mismas 11 de la curaduría: si aquí
// apareciera una etiqueta libre, la ficha resultante no podría cruzarse con el resto del sistema.
export const REGISTRATION_CATEGORIES = [
  'Lugar', 'Comida y Bebida', 'Música', 'Servicios Especializados', 'Entretenimiento',
  'Decoración temática', 'Fotografía y Video', 'Invitación digital', 'Menaje y mantelería', 'Carpas y mobiliario',
  'Repostería y pastelería',
];

export type RegistrationLinkState = 'valid' | 'expired' | 'submitted' | 'unknown';

export type RegistrationLink = {
  providerName: string;
  linkState: RegistrationLinkState;
  /** ISO 8601, o null. Es texto y no `Date` porque cruza HTTP. */
  submittedAt: string | null;
  categories: string[];
};

export type CampaignSummary = {
  campaign_id: string;
  name: string;
  subject: string;
  status: string;
  sender_email: string;
  created_at: string;
  recipients: number;
  sent: number;
  failed: number;
  clicked: number;
  forms: number;
  omnisend_campaign_id: string | null;
};

export type CampaignRecipient = {
  provider_id: string;
  contact_id: string | null;
  display_name: string;
  category: string;
  city: string;
  status: string;
  contact_channel: 'email' | 'whatsapp';
  phone: string | null;
  email: string | null;
  full_name: string | null;
  consent_status: 'unknown' | 'granted' | 'revoked' | null;
  email_eligible: boolean;
};

export type CampaignOverview = {
  connected: boolean;
  campaigns: CampaignSummary[];
  recipients: CampaignRecipient[];
  /** Listas ya ordenadas para los selectores: el front no deriva nada del lote. */
  cities: string[];
  statuses: string[];
  categories: string[];
  defaultSender: string;
  omnisendReady: boolean;
  qaRecipientsLabel: string;
  /** Cuántos destinatarios pueden recibir correo hoy: consentimiento concedido y sin supresión. */
  emailEligibleCount: number;
  qaRecipientsCount: number;
};

/** Un proveedor preregistrado junto con la respuesta que dio. */
export type Preregistered = {
  provider_id: string;
  display_name: string;
  city: string | null;
  category: string | null;
  rating: number | null;
  review_count: number | null;
  submission_id: string | null;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  products: string[];
  services: string[];
  volume_min: number | null;
  volume_max: number | null;
  marketing_consent: boolean;
  consent_source: string | null;
  description: string | null;
  submitted_at: string | null;
};

/** `probable`: el rótulo de Google o el nombre indican venta al por mayor. No es una verificación. */
export type WholesaleSignal = 'probable' | 'unknown';
export type WholesalerStatus = 'new' | 'interested' | 'discarded';

/** Posible mayorista en Venezuela. No es un proveedor del marketplace ni se le contacta desde aquí. */
export type Wholesaler = {
  wholesaler_id: string;
  display_name: string;
  city: string;
  categories: string[];
  phone: string | null;
  website_url: string | null;
  address: string | null;
  maps_url: string;
  google_type: string | null;
  rating: number | null;
  review_count: number | null;
  signal: WholesaleSignal;
  signal_reason: string | null;
  status: WholesalerStatus;
  /** `null`: sin juzgar, o no interesa pero se lista porque hay conversación o el operador lo marcó. */
  verdict: 'interesa' | 'dudoso' | null;
  verdict_reason: string | null;
  /** Mejores primero. */
  contacts: WholesalerContact[];
  contacts_checked_at: string | null;
  /** Captación como distribuidor; `null` si todavía no se ha empezado. */
  lead: DistributorLead | null;
  /** Nombre corto del negocio; el operador lo revisa antes de enviar. */
  intro: { business: string };
};

export type WholesalerContact = {
  kind: 'correo' | 'whatsapp';
  value: string;
  level: 'A' | 'B' | 'C';
  reason: string;
  /** URL de la página. */
  source: string;
  via: string;
  person?: string;
};

export type DistributorLead = {
  status: 'invited' | 'asking' | 'to_contact' | 'declined';
  invited: boolean;
  has_storefront: string | null;
  sells_sempertex: string | null;
  has_documents: string | null;
  email: string | null;
  /** Contestó una persona. */
  human_replied: boolean;
  /** Llegó al menos una respuesta automática. */
  auto_reply_seen: boolean;
  /** `null` si no se le envió la presentación (o es una prueba). */
  email_fallback: DistributorEmailFallback | null;
};

export type DistributorEmailFallback = {
  state: 'pending' | 'sent' | 'not_possible' | 'not_needed';
  reason: 'waiting' | 'disabled' | 'unconfigured' | 'queued' | 'retrying' | 'sending' | 'no_email' | 'unconfirmed_email'
    | 'duplicate_email' | 'send_failed' | 'delivery_unknown' | 'human_replied' | 'opted_out'
    | 'before_activation' | 'not_relevant' | null;
  /** Desde cuándo puede salir; solo en `pending` sin envío en curso. */
  due_at: string | null;
  sent_at: string | null;
  to: string | null;
};

export type DistributorEmailSettings = {
  enabled: boolean;
  configured: boolean;
  after_hours: number;
  daily_limit: number;
  remaining: number;
  include_unconfirmed: boolean;
};

/** La presentación (sin huecos), si Meta ya deja enviarla y el cupo de invitaciones. */
export type DistributorOutreach = { message: string; approved: boolean; dailyLimit: number; remaining: number };

/** `follow_up` en `GET /api/v1/wholesalers`. */
export type DistributorFollowUp = { auto_reply_enabled: boolean; email_fallback: DistributorEmailSettings };

export type WholesaleCatalog = {
  cities: string[];
  categories: Array<{ name: string; credits: number }>;
};
