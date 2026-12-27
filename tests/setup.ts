// Fail closed if a test accidentally imports the real infrastructure.
jest.mock('pg', () => {
  throw new Error('Tests must mock the database boundary');
});
jest.mock(
  'dotenv',
  () => {
    throw new Error('Tests must not load environment files');
  },
  { virtual: true },
);
jest.mock('../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

export const database = { query: jest.fn(), release: jest.fn() };
jest.mock('../src/features/attendance/attendanceReviews', () => ({
  attendanceReviews: {
    get: jest.fn(),
    lookup: jest.fn(),
    events: jest.fn(),
    prepare: jest.fn(),
    message: jest.fn(),
    cancel: jest.fn(),
  },
}));
jest.mock('../src/features/player/playerEvents', () => ({
  playerEvents: {
    homeSummary: jest.fn(async () => ({
      clubTitle: 'Soulful Mafclub',
      registeredCount: 0,
      nextEvent: null,
    })),
    upcoming: jest.fn(async () => ({ items: [], hasNext: false })),
    myRegistrations: jest.fn(async () => ({ items: [], hasNext: false })),
    event: jest.fn(async () => null),
  },
}));
jest.mock('../src/features/profiles/playerProfiles', () => ({
  playerProfiles: {
    get: jest.fn(),
    save: jest.fn(),
    prompt: jest.fn(),
    submit: jest.fn(),
    prepareAiReview: jest.fn(),
    rememberAiReview: jest.fn(),
    resolveAiReview: jest.fn(),
    cancel: jest.fn(),
    affectedUpcomingPosts: jest.fn(async () => []),
  },
}));
jest.mock('../src/db/db', () => ({ getDbClient: jest.fn(async () => database) }));

export const network = jest.fn(() => {
  throw new Error('Unexpected network call');
});
jest.mock('node-fetch', () => ({ __esModule: true, default: network }));
afterEach(() => {
  expect(network).not.toHaveBeenCalled();

  // Keep in-memory AI rate limits and conversation memory isolated between unit tests.
  const { resetAiRateLimiter } = require('../src/ai/aiGuardrails') as {
    resetAiRateLimiter: () => void;
  };

  const { conversationMemory } = require('../src/ai/conversationMemory') as {
    conversationMemory: { clear: () => void };
  };

  resetAiRateLimiter();
  conversationMemory.clear();
});

jest.mock('../src/features/organisations/organisations', () => ({
  organisations: {
    resolve: jest.fn(),
    recordChatTitle: jest.fn(),
    canManage: jest.fn(),
    isAppAdmin: jest.fn(),
    setAdmin: jest.fn(),
    create: jest.fn(),
    list: jest.fn(),
    admins: jest.fn(),
    bind: jest.fn(),
    destinations: jest.fn(),
    unbind: jest.fn(),
  },
}));

jest.mock('../src/features/attendance/attendance', () => ({
  attendance: {
    change: jest.fn(),
    setCapacity: jest.fn(),
    history: jest.fn(),
    guestCount: jest.fn(async () => 0),
    eventState: jest.fn(async () => null),
    upcomingRegisteredEvents: jest.fn(async () => []),
  },
}));

jest.mock('../src/features/events/eventDrafts', () => ({
  eventDrafts: {
    prepare: jest.fn(),
    confirm: jest.fn(),
    settings: jest.fn(),
    configuration: jest.fn(),
    setDefaultVenue: jest.fn(),
    deleteVenue: jest.fn(),
    cancelEvent: jest.fn(),
    editable: jest.fn(),
  },
}));

jest.mock('../src/features/delivery/publications', () => ({
  publications: { createLegacy: jest.fn(), publish: jest.fn(), status: jest.fn() },
}));

jest.mock('../src/features/events/eventDiscovery', () => ({
  eventDiscovery: {
    attendanceSummary: jest.fn(),
    roster: jest.fn(),
    hostNames: jest.fn(async () => new Map()),
    removableAttendees: jest.fn(),
    attendeeById: jest.fn(),
    list: jest.fn(),
    event: jest.fn(),
    history: jest.fn(),
    mapping: jest.fn(),
    lookup: jest.fn(),
    saveCard: jest.fn(),
    retireCard: jest.fn(),
  },
}));

jest.mock('../src/features/administration/adminSessions', () => ({
  adminSessions: {
    load: jest.fn(),
    change: jest.fn(),
    rememberPanel: jest.fn(),
    rememberPrompt: jest.fn(),
    rememberAiMessage: jest.fn(),
    remember: jest.fn(),
    people: jest.fn(),
  },
}));

export const aiGenerate = jest.fn<
  Promise<{ text?: string }>,
  [import('@google/genai').GenerateContentParameters]
>(() => {
  throw new Error('Tests must mock AI responses');
});

jest.mock('@google/genai', () => ({
  ThinkingLevel: { LOW: 'LOW' },
  GoogleGenAI: jest.fn(() => ({ models: { generateContent: aiGenerate } })),
}));

jest.mock('../src/features/delivery/broadcasts', () => ({
  broadcasts: { prepare: jest.fn(), send: jest.fn() },
}));
