/**
 * Trabajo en segundo plano de los mayoristas: juzga (gratis) los guardados sin veredicto y busca los
 * contactos de los que interesan. Uno a la vez por proceso; guarda negocio por negocio, así que lo
 * que quede pendiente (reinicio, cupo o búsqueda caída) lo recoge la siguiente corrida.
 */
import { findContacts, groupBusinesses, newContactRun, type ContactDeps, type ContactRun } from './wholesale-contacts';
import { assessRelevance, inBatches, type Relevance, type RelevanceInput } from './wholesale-relevance';
import { SERPER_WEB_CREDITS } from './serper-web';
import { logCurationEvent } from './curation-log';
import {
  listContactCandidates, listUnjudgedWholesalers, markWholesalersPaid, unmarkWholesalersPaid, saveWholesalerContacts, saveWholesalerVerdict,
} from './wholesale-store';

const PARALLEL_SITES = 8;
const DEFAULT_MAX_CREDITS = 50;

export type ContactJobDeps = ContactDeps & { assess?: (business: RelevanceInput) => Promise<Relevance> };

let running: Promise<void> | null = null;
let again = false;

export const isContactJobRunning = () => running !== null;

/** Un valor ilegible cierra el gasto: con dinero, ante la duda no se paga. */
function maxCredits(): number {
  const raw = String(import.meta.env?.WHOLESALE_CONTACT_MAX_CREDITS ?? process.env.WHOLESALE_CONTACT_MAX_CREDITS ?? '').trim();
  if (!raw) return DEFAULT_MAX_CREDITS;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

/**
 * Arranca sin esperar. Si ya hay uno, se le pide otra pasada para que no se pierdan las filas
 * nuevas. La promesa devuelta termina con el trabajo.
 */
export function startContactJob(deps: ContactJobDeps = {}): Promise<void> {
  again = true;
  running ??= runJob(deps)
    .catch(error => console.error('wholesale contact job failed', error instanceof Error ? error.message : error))
    .finally(() => {
      running = null;
      // Pedido entre la última pasada y este cierre.
      if (again) void startContactJob(deps);
    });
  return running;
}

async function runJob(deps: ContactJobDeps): Promise<void> {
  const run = newContactRun(deps);
  const cap = maxCredits();
  /** Negocios ya intentados en esta corrida: una pasada más no los repite ni los paga dos veces. */
  const attempted = new Set<string>();
  const totals = { judged: 0, businesses: 0, pending: 0, credits: 0 };
  while (again) {
    again = false;
    await judge(deps, totals);
    await lookUp(run, cap, attempted, totals);
  }
  logCurationEvent('wholesale_contacts', totals);
}

type Totals = { judged: number; businesses: number; pending: number; credits: number };

async function judge(deps: ContactJobDeps, totals: Totals): Promise<void> {
  const assess = deps.assess ?? ((business: RelevanceInput) => assessRelevance(business, deps.fetchPage));
  await inBatches(await listUnjudgedWholesalers(), PARALLEL_SITES, async row => {
    try {
      const { verdict, reason } = await assess({ name: row.display_name, types: row.google_type ? [row.google_type] : [], websiteUrl: row.website_url });
      await saveWholesalerVerdict(row.wholesaler_id, verdict, reason);
      totals.judged += 1;
    } catch (error) {
      console.error('wholesale verdict failed', row.wholesaler_id, error instanceof Error ? error.message : error);
    }
  });
}

async function lookUp(run: ContactRun, cap: number, attempted: Set<string>, totals: Totals): Promise<void> {
  for (const group of groupBusinesses(await listContactCandidates())) {
    const pending = group.branches.filter(branch => !branch.checked);
    if (!pending.length) continue;
    const ids = pending.map(branch => branch.wholesaler_id);
    try {
      // Una sucursal nueva de un negocio ya consultado hereda sus contactos, sin volver a buscar.
      const known = group.branches.find(branch => branch.checked);
      if (known) {
        const inherited = known.contacts.filter(contact => contact.kind !== 'whatsapp' || !group.phones.includes(contact.value.slice(-10)));
        await saveWholesalerContacts(ids, inherited, true);
        continue;
      }
      if (attempted.has(group.key)) continue;
      attempted.add(group.key);
      // Lo que ya se pagó no se vuelve a pagar; si Serper no atendió ningún intento, no se pagó.
      const paidBefore = group.branches.some(branch => branch.paid);
      let paidNow = false;
      const { contacts, complete, rejected } = await findContacts(group, run, async () => {
        if (paidBefore || totals.credits + SERPER_WEB_CREDITS > cap) return false;
        // Se anota antes de pagar.
        await markWholesalersPaid(group.branches.map(branch => branch.wholesaler_id));
        totals.credits += SERPER_WEB_CREDITS;
        paidNow = true;
        return true;
      });
      if (paidNow && rejected) await unmarkWholesalersPaid(group.branches.map(branch => branch.wholesaler_id));
      await saveWholesalerContacts(ids, contacts, complete);
      totals.businesses += 1;
      if (!complete) totals.pending += 1;
    } catch (error) {
      console.error('wholesale contact lookup failed', group.name, error instanceof Error ? error.message : error);
    }
  }
}
