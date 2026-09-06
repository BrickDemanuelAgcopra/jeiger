import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Radix portals render outside the container React Testing Library creates, so
// an uncleaned test leaks a dialog into the next one's queries.
afterEach(() => {
  cleanup();
});
