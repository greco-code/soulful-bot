import { AiError, type EventIntent } from '../../ai/eventIntent';

type ActionData = Omit<EventIntent, 'action'>;

export type AdminAction = ActionData &
  (
    | { family: 'event'; action: 'create_event' | 'edit_event' | 'cancel_event' }
    | {
        family: 'configuration';
        action: 'save_venue' | 'delete_venue' | 'update_defaults' | 'show_venues' | 'show_defaults';
      }
    | { family: 'attendance'; action: 'attendance' }
    | { family: 'question'; action: 'attendance_query' }
    | { family: 'profile'; action: 'show_profile' | 'set_nickname' | 'clear_nickname' }
    | { family: 'greeting'; action: 'greeting' }
    | { family: 'clarification'; action: 'clarify' }
    | { family: 'unsupported'; action: 'unsupported' }
    | {
        family: 'setup';
        action:
          | 'list_organisations'
          | 'select_organisation'
          | 'create_organisation'
          | 'list_admins'
          | 'add_org_admin'
          | 'remove_org_admin'
          | 'list_destinations'
          | 'bind_destination'
          | 'unbind_destination';
      }
    | {
        family: 'delivery';
        action:
          | 'notify_attendees'
          | 'list_events'
          | 'show_event'
          | 'publication_status'
          | 'publish_event'
          | 'show_notifications'
          | 'set_notifications'
          | 'show_pins'
          | 'set_pins';
      }
  );

// Local ownership metadata is added only after the provider's strict wire validation.
export function toAdminAction(intent: EventIntent): AdminAction {
  switch (intent.action) {
    case 'create_event':
    case 'edit_event':
    case 'cancel_event':
      return { ...intent, action: intent.action, family: 'event' };
    case 'save_venue':
    case 'delete_venue':
    case 'update_defaults':
    case 'show_venues':
    case 'show_defaults':
      return { ...intent, action: intent.action, family: 'configuration' };
    case 'attendance':
      return { ...intent, action: intent.action, family: 'attendance' };
    case 'attendance_query':
      return { ...intent, action: intent.action, family: 'question' };
    case 'show_profile':
    case 'set_nickname':
    case 'clear_nickname':
      return { ...intent, action: intent.action, family: 'profile' };
    case 'greeting':
      return { ...intent, action: intent.action, family: 'greeting' };
    case 'clarify':
      return { ...intent, action: intent.action, family: 'clarification' };
    case 'unsupported':
      return { ...intent, action: intent.action, family: 'unsupported' };
    case 'list_organisations':
    case 'select_organisation':
    case 'create_organisation':
    case 'list_admins':
    case 'add_org_admin':
    case 'remove_org_admin':
    case 'list_destinations':
    case 'bind_destination':
    case 'unbind_destination':
      return { ...intent, action: intent.action, family: 'setup' };
    case 'notify_attendees':
    case 'list_events':
    case 'show_event':
    case 'publication_status':
    case 'publish_event':
    case 'show_notifications':
    case 'set_notifications':
    case 'show_pins':
    case 'set_pins':
      return { ...intent, action: intent.action, family: 'delivery' };
    default:
      return invalidAction(intent.action);
  }
}

function invalidAction(_action: never): never {
  throw new AiError('ai_invalid_response');
}
