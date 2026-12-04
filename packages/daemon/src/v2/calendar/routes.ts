// REST routes for calendar sync. Only GET /v2/calendars is also served to phones.
import type { Handler, RouteOpts } from '../../api.ts';
import type { DataRepo } from '../repo.ts';
import { calendarHub, type CalendarHub } from './index.ts';

type Add = (method: string, path: string, handler: Handler, opts?: RouteOpts) => void;
const err = (status: number, message: string) => Object.assign(new Error(message), { status });

export function registerCalendarRoutes(add: Add, repo: DataRepo, hub: CalendarHub = calendarHub(repo)) {
  add('GET', '/v2/calendars', () => hub.calendars(), { remote: true });
  add('GET', '/v2/calendars/status', () => hub.status());
  add('POST', '/v2/calendars/sync', () => hub.sync());
  add('POST', '/v2/calendars/apple/request-access', () => hub.requestAppleAccess());
  add('POST', '/v2/calendars/google/config', async ({ body }) => { await hub.auth.setClient({ clientId: body?.clientId, clientSecret: body?.clientSecret }); return { ok: true }; });
  add('POST', '/v2/calendars/google/connect', ({ body }) => hub.connectGoogle({ loginHint: body?.loginHint }));
  add('DELETE', '/v2/calendars/google/:account', async ({ params }) => {
    if (!hub.state.accounts('google').some((a) => a.account === params.account)) throw err(404, 'Conta Google não conectada');
    await hub.disconnectGoogle(params.account);
    return { ok: true };
  });
  add('PUT', '/v2/calendars/:id', ({ params, body }) => {
    const cal = repo.get('calendars', params.id);
    if (!cal) throw err(404, 'Calendário não encontrado');
    const patch: Record<string, any> = {};
    if (typeof body?.enabled === 'boolean' || typeof body?.enabled === 'number') patch.enabled = body.enabled ? 1 : 0;
    if (typeof body?.color === 'string' || body?.color === null) patch.color = body.color;
    if (cal.source === 'local' && typeof body?.name === 'string' && body.name.trim()) patch.name = body.name.trim();
    if (!Object.keys(patch).length) return cal;
    const row = repo.upsert('calendars', params.id, patch);
    if (patch.enabled === 1 && !cal.enabled && cal.source !== 'local') hub.kick();
    return row;
  });
}
