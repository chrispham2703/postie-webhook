import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { AxiosError } from 'axios';
import api from './api';

// Every request gets a 401, without a real server.
function reject401(config) {
  const response = { status: 401, data: {}, headers: {}, config };
  return Promise.reject(new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, null, response));
}

describe('api 401 handling', () => {
  beforeEach(() => {
    api.defaults.adapter = reject401;
    localStorage.setItem('postie_token', 'stored.token.value');
  });

  afterEach(() => {
    localStorage.clear();
  });

  test('a 401 from login (wrong password) leaves the session alone', async () => {
    await expect(api.post('/api/auth/login', {})).rejects.toThrow();
    expect(localStorage.getItem('postie_token')).toBe('stored.token.value');
  });

  // jsdom can't reload, so this test prints "Not implemented: navigation". Harmless.
  test('a 401 from a dashboard call clears the expired token', async () => {
    await expect(api.get('/api/dashboard/events')).rejects.toThrow();
    expect(localStorage.getItem('postie_token')).toBeNull();
  });
});
