import type { Purpose } from './organisationService';

export interface BindingTarget {
  chatId: number;
  topicId: number;
  title: string;
}

export type SetupReview = { revision: number; text: string } & (
  | { kind: 'admin'; userId: number; enabled: boolean }
  | { kind: 'bind'; target: BindingTarget; name: string; purposes: Purpose[]; isPrivate: boolean }
  | { kind: 'unbind'; destinationId: number }
);
