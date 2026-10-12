import type { BotContext } from '../../types';
import type { AdminSession } from '../../services/adminSessionService';
import { adminSessions } from '../../services/adminSessions';
import { DraftInputError } from '../../utils/input';
import { useSession } from './context';
import { formLabels } from '../adminFormValues';
import { showForm } from './forms';
import { showPins } from './screens';
import { formNotifications } from './deliveryMenu';
import { eventFormField, previewEventForm } from './eventMenu';
import { previewOrganisationForm } from './organisationMenu';

export async function field(ctx: BotContext, session: AdminSession, name: string): Promise<void> {
  const form = session.form;

  if (
    !form ||
    form.deliveryReview ||
    form.setupReview ||
    form.ai?.connectTarget ||
    !Object.prototype.hasOwnProperty.call(formLabels(form), name)
  ) {
    throw new DraftInputError('Форма недоступна. Откройте /menu.');
  }

  if (name === 'notifications') {
    await formNotifications(ctx, session);

    return;
  }

  if (name === 'pins') {
    await showPins(ctx, session, 'draft');

    return;
  }

  if (await eventFormField(ctx, session, form, name)) {
    return;
  }

  const next = await adminSessions.change(session, {
    form: { ...form, field: name, draftId: undefined },
  });

  useSession(ctx, next);
  await showForm(ctx, next);
}

export async function preview(ctx: BotContext, session: AdminSession): Promise<void> {
  const form = session.form;

  if (!form) {
    throw new DraftInputError('Нет активной формы.');
  }

  if (form.deliveryReview || form.setupReview || form.ai?.connectTarget) {
    await showForm(ctx, session);

    return;
  }

  if (form.kind === 'admin_add' || form.kind === 'org_create') {
    await previewOrganisationForm(ctx, session, form);

    return;
  }

  await previewEventForm(ctx, session, form, form.kind);
}
