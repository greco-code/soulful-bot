export interface DraftActor {
  organisationId: number;
  actorId: number;
  chatId: number;
  topicId: number;
  privateChat?: boolean;
}

export interface EventScope {
  organisationId: number;
  chatId: number;
  topicId: number;
}
