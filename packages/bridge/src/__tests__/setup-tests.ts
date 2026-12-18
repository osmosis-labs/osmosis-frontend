import { server } from "./msw";

beforeAll(() => server.listen({ onUnhandledFrame: "warn" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
