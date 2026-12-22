import { vi } from 'vitest';
import { checkUniqueness } from './api-queries';

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@kinvolk/headlamp-plugin/lib/ApiProxy', () => ({ request: mocks.request }));
vi.mock('../model', () => ({ customObjectLabel: 'kubescape.io/custom-object' }));

beforeEach(() => {
  mocks.request.mockReset().mockResolvedValue({
    items: [{ metadata: { uid: 'u1' }, data: { name: 'Team Baseline' } }],
  });
});

it('compares the names of custom frameworks regardless of case, as Kubescape does', async () => {
  expect(await checkUniqueness('team baseline', undefined, 'framework')).toBe(false);
  // the framework itself does not count
  expect(await checkUniqueness('team baseline', 'u1', 'framework')).toBe(true);
  expect(await checkUniqueness('Other', undefined, 'framework')).toBe(true);
});
